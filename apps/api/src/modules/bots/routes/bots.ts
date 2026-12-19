// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache material is preserved; Ork changes consolidate database error matching.

import { randomBytes } from "node:crypto";
import { routineWakeupJob, runContinueJob } from "@orkbot/adapter-kit";
import {
  archiveBot,
  checkpointAndStopComputer,
  defaultVaultItemTitle,
  forgetBotSecret,
  forgetPageShareSecrets,
  formatChatLanguageInstruction,
  hasActiveComputerControl,
  isOrganizationVaultAdmin,
  isSecretAlreadySaved,
  listVaultItems,
  newVaultItemName,
  normalizeSecretDestination,
  organizationVaultPolicy,
  pageUrlOrigin,
  relabelVaultItem,
  revealBotSecret,
  SPACE_VAULT_NOT_IN_USE,
  stopCancelledGroupRuns,
  storeBotSecret,
  toComputerRef,
  validateBotModelChange,
} from "@orkbot/adapters";
import type {
  Actor,
  Bot,
  BotSecretMetadata,
  SettingsScope,
  VaultPutInput,
} from "@orkbot/contracts";
import { BotSecretAuth, DEFAULT_BOT_REPLY_MODE, resolveBotAvatarSet } from "@orkbot/contracts";
import { ACTIVE_RUN_STATUSES, displayName } from "@orkbot/core";
import type { Prisma } from "@orkbot/db";
import {
  BotSectionNameConflictError,
  botProfileLabelsChanged,
  ComputerLimitError,
  commitBotUpdate,
  expireComputerExecutionLeases,
  InstructionConflictError,
  IsolationError,
  isRecordNotFound,
  recordComputerRunEnd,
  recordSecurityEvent,
  restoreBotWithRoutines,
  SpaceDeletionInProgressError,
  settingsTarget,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  workspaceOwnerWhere,
} from "@orkbot/db";
import { getLogger } from "@orkbot/logging";
import { ORPCError } from "@orpc/server";
import { requireIdentityConfirmation } from "#modules/accounts/identity-confirmation";
import type { AgentImportServices } from "#modules/agents/agent-import";
import {
  agentImportSetupState,
  createImportedBot,
  previewAgentImport,
} from "#modules/agents/agent-import";
import { deleteAgentSecret, listAgentSecrets, putAgentSecret } from "#modules/agents/agent-secrets";
import { canCopyModelPin } from "#modules/models/model-pins";
import type { RouterDeps } from "#modules/platform/router";
import type { RouterContext } from "#modules/platform/routes/context";
import {
  computerContext,
  modelSetup,
  requireWorkspaceAdmin,
  THREAD_MESSAGE_PAGE_SIZE,
} from "#modules/platform/routes/shared";
import { loadMessagePage } from "#modules/threads/thread-message-pages";
import { changedBotSettings } from "../bot-setting-analytics.js";

/** Surface a Space deletion race as a retryable conflict instead of a generic failure. */
function mapSpaceLifecycleError(error: unknown): unknown {
  if (error instanceof SpaceDeletionInProgressError) {
    return new ORPCError("CONFLICT", { message: error.message });
  }
  if (error instanceof ComputerLimitError) {
    return new ORPCError("BAD_REQUEST", { message: error.message });
  }
  return error;
}

async function enqueueRestoredRoutines(
  jobs: RouterDeps["jobs"],
  routines: Array<{ id: string; nextRunAt: Date | null }>,
) {
  await Promise.all(
    routines.map(async (routine) => {
      if (routine.nextRunAt) {
        await jobs
          .enqueue(routineWakeupJob(routine.id, routine.nextRunAt))
          .catch((error) =>
            getLogger().error("routine.restore_wakeup_failed", error, { "routine.id": routine.id }),
          );
      }
    }),
  );
}

const BOT_SECRET_INPUT_ERRORS = [
  "Invalid credential destination",
  "Invalid credential length",
  "Credential cannot be used with this authentication method",
  "Remove the existing credential before changing its destination",
  "Credential limit reached",
  "Invalid card",
  "Invalid contact",
  SPACE_VAULT_NOT_IN_USE,
];

/** A credential the user typed that cannot be stored, as a bad request. Never echoes the value. */
export function mapBotSecretInputError(error: unknown): unknown {
  if (
    error instanceof Error &&
    (error.message === "Only organization administrators can manage the organization vault" ||
      error.message === "Organization vault access denied" ||
      error.message === "Workspace access denied")
  ) {
    return new ORPCError("FORBIDDEN", {
      message: error.message,
    });
  }
  if (
    error instanceof Error &&
    (isSecretAlreadySaved(error) ||
      error.message.includes("already exists") ||
      error.message === "Credential changed while saving; retry")
  ) {
    return new ORPCError("CONFLICT", { message: error.message });
  }
  if (
    error instanceof Error &&
    BOT_SECRET_INPUT_ERRORS.some((prefix) => error.message.startsWith(prefix))
  ) {
    return new ORPCError("BAD_REQUEST", { message: error.message });
  }
  return error;
}

/** Map credential validation failures to a bad request without echoing the submitted value. */
export function mapBotSecretStoreError(error: unknown): unknown {
  if (error instanceof ORPCError) return error;
  const mapped = mapBotSecretInputError(error);
  if (mapped !== error) return mapped;
  // Login decoding failures: a JSON parse message can quote the submitted value, so never forward it.
  if (error instanceof SyntaxError || (error instanceof Error && error.name === "ZodError")) {
    return new ORPCError("BAD_REQUEST", {
      message: "A website login needs a label and a value for every field",
    });
  }
  return error;
}

function vaultScope(actor: Actor, vault?: SettingsScope) {
  return { userId: actor.userId, spaceId: actor.spaceId, vault };
}

/**
 * Save a vault item. One without a name is new and gets a free name from its title. One already
 * saved under the name keeps its value when none is given, so its title or note can change alone.
 */
async function saveVaultCredential(
  deps: RouterDeps,
  scope: ReturnType<typeof vaultScope>,
  input: Pick<VaultPutInput, "destination" | "value" | "title" | "note">,
) {
  const { name } = input.destination;
  if (input.value === undefined) {
    if (!name) throw new ORPCError("BAD_REQUEST", { message: "A new item needs its value" });
    try {
      const labels = { title: input.title, note: input.note };
      if (!(await relabelVaultItem(deps.prisma, scope, name, labels))) {
        throw new ORPCError("NOT_FOUND", { message: "Credential not found" });
      }
    } catch (error) {
      throw mapBotSecretStoreError(error);
    }
    return vaultItemDto(deps, scope, name);
  }
  const { value } = input;
  // A pasted page URL is saved under its site. One with a username or password is left
  // as typed, so the origin rule turns it down and the person can fix it.
  const site = pageUrlOrigin(input.destination.origin, { allowUserinfo: false, maxLength: 2048 });
  const store = (itemName: string, createOnly: boolean) =>
    storeBotSecret({
      prisma: deps.prisma,
      secretStore: deps.secrets,
      scope,
      destination: { ...input.destination, name: itemName, ...(site ? { origin: site } : {}) },
      plaintext: value,
      title: input.title,
      note: input.note,
      createOnly,
    });
  try {
    if (name) {
      await store(name, false);
      return vaultItemDto(deps, scope, name);
    }
    // A new item is named from its title. It is only ever created, so another save that took
    // the same name a moment earlier is never replaced; this one takes the next free name.
    const base = input.title || defaultVaultItemTitle(input.destination, value);
    for (let attempt = 0; ; attempt++) {
      const fresh = await newVaultItemName(deps.prisma, scope, base, input.destination.auth.type);
      try {
        await store(fresh, true);
        return vaultItemDto(deps, scope, fresh);
      } catch (error) {
        if (attempt >= 2 || !isSecretAlreadySaved(error)) throw error;
      }
    }
  } catch (error) {
    throw mapBotSecretStoreError(error);
  }
}

async function vaultItemDto(
  deps: RouterDeps,
  scope: ReturnType<typeof vaultScope>,
  name: string,
): Promise<BotSecretMetadata> {
  const [row] = await listVaultItems(deps.prisma, deps.secrets, scope, name);
  if (!row) throw new ORPCError("CONFLICT", { message: "Credential was not saved" });
  return botSecretMetadataDto(row);
}

function botSecretMetadataDto(
  row: Awaited<ReturnType<typeof listVaultItems>>[number],
): BotSecretMetadata {
  // Unreadable or no-longer-storable destinations become auth:null so the owner UI stays remove-only.
  const parsed = BotSecretAuth.safeParse(row.auth);
  let auth: BotSecretMetadata["auth"] = null;
  if (parsed.success) {
    try {
      normalizeSecretDestination({ name: row.name, origin: row.origin, auth: parsed.data });
      auth = parsed.data;
    } catch {
      auth = null;
    }
  }
  return {
    name: row.name,
    origin: row.origin,
    auth,
    title: row.title,
    note: row.note,
    ...(row.preview ? { preview: row.preview } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The creation intro's hidden prompt. It names only the tools this bot still has. */
export function botIntroPrompt(input: {
  userName: string;
  spaceName: string | null;
  disabledBuiltinTools: readonly string[];
  locale?: string | null;
  organizationDefaultLanguage?: string | null;
}): string {
  const canAsk = !input.disabledBuiltinTools.includes("ask_user");
  const canUpdate = !input.disabledBuiltinTools.includes("update_bot");
  const languageLine = formatChatLanguageInstruction({
    organizationDefaultLanguage: input.organizationDefaultLanguage,
    userLocale: input.locale,
  });
  const options =
    "two to four short options that fit your name, anything your description or instructions already say, and what you know about them, never a stock list";
  return [
    [
      "You were just created.",
      input.userName ? `${input.userName} made you.` : undefined,
      input.spaceName ? `Their team space is called "${input.spaceName}".` : undefined,
    ]
      .filter(Boolean)
      .join(" "),
    // The greeting goes in the question itself, so the card stands on its own.
    canAsk
      ? `Call ask_user right away, with no text before it. Its question greets them by first name in a few words and asks what they want you for, with ${options}. They can also type their own answer.`
      : `Greet them by first name in a few words and ask in one sentence what they want you for, suggesting ${options}.`,
    "If your profile already makes that clear, say in one line what you will do instead of asking.",
    canUpdate
      ? 'Once you know what you are for, use update_bot to set what is already clear: a one-line description of what you do, your instructions on how you do it, and a short name if yours is still a placeholder like "New Bot". Leave anything vague unset to fill in later as the work becomes clearer, and otherwise keep your name and look.'
      : undefined,
    "Then get started, asking one follow-up only if you cannot start without it.",
    languageLine,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Creating a bot asks only for a name and a look, so one hidden-prompt turn greets the user and
 * asks what the bot is for. The executor limits the "created" trigger to that question and the
 * bot's own profile, and answering resumes the run as the user's turn.
 */
export async function enqueueBotIntroRun(deps: RouterDeps, actor: Actor, bot: Bot): Promise<void> {
  const threadId = bot.threadId;
  if (!threadId) return;
  // In the scripted test/eval runtime an automatic run would compete with the harness's next
  // queued response.
  if (deps.env.agentRuntime === "scripted") return;
  if ((await modelSetup(deps, actor)).needsModel) return;
  const [user, space] = await Promise.all([
    deps.prisma.user.findUnique({
      where: { id: actor.userId },
      select: { name: true, locale: true },
    }),
    deps.prisma.space.findUnique({
      where: { id: actor.spaceId },
      select: {
        name: true,
        isDefault: true,
        organization: { select: { defaultChatLanguage: true } },
      },
    }),
  ]);
  const prompt = botIntroPrompt({
    userName: displayName(user?.name, ""),
    spaceName: space && !space.isDefault ? space.name.trim() || null : null,
    disabledBuiltinTools: bot.disabledBuiltinTools ?? [],
    ...(user?.locale ? { locale: user.locale } : {}),
    ...(space?.organization?.defaultChatLanguage
      ? { organizationDefaultLanguage: space.organization.defaultChatLanguage }
      : {}),
  });
  const run = await deps.prisma.$transaction(async (tx) => {
    // An idempotent create (spawnKey) returns the bot it already made; it gets one intro.
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR UPDATE`;
    if (await tx.run.findFirst({ where: { botId: bot.id }, select: { id: true } })) return null;
    const task = await tx.task.create({
      data: {
        spaceId: actor.spaceId,
        botId: bot.id,
        threadId,
        userId: actor.userId,
        prompt,
        status: "queued",
      },
    });
    return tx.run.create({
      data: {
        spaceId: actor.spaceId,
        botId: bot.id,
        threadId,
        taskId: task.id,
        userId: actor.userId,
        status: "queued",
        trigger: "created",
      },
      select: { id: true },
    });
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  if (run) await deps.jobs.enqueue(runContinueJob(run.id));
}

export function botsRoutes(ctx: RouterContext) {
  const { deps, repos, botModelValidation, removeBot, agentImportServices, groupRepos, authed } =
    ctx;
  return {
    bots: {
      list: authed.bots.list.handler(async ({ context }) => repos.listBots(context.actor)),
      listArchived: authed.bots.listArchived.handler(async ({ context }) =>
        repos.listBots(context.actor, { archived: true }),
      ),
      get: authed.bots.get.handler(async ({ context, input }) => {
        const found = (await repos.listBots(context.actor)).find((bot) => bot.id === input.botId);
        if (!found) throw new IsolationError();
        return found;
      }),
      create: authed.bots.create.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        let bot: Bot;
        try {
          // Older apps always send Original, which would pin every new bot to it.
          const { avatarSet: _ignored, ...request } = input;
          bot = await repos.createBot(context.actor, request);
        } catch (error) {
          throw mapSpaceLifecycleError(error);
        }
        await enqueueBotIntroRun(deps, context.actor, bot).catch((error) => {
          getLogger().error("bot intro run enqueue", error);
        });
        return bot;
      }),
      importPreview: authed.bots.importPreview.handler(async ({ context, input }) =>
        previewAgentImport(agentImportServices as AgentImportServices, context.actor, input),
      ),
      importCreate: authed.bots.importCreate.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        let bot: Bot;
        try {
          bot = await createImportedBot(agentImportServices, context.actor, input, context.signal);
        } catch (error) {
          throw mapSpaceLifecycleError(error);
        }
        // An imported bot starts inert: no intro run, paused routines, unapproved servers.
        return bot;
      }),
      importSetupState: authed.bots.importSetupState.handler(async ({ context, input }) =>
        agentImportSetupState(agentImportServices as AgentImportServices, context.actor, input),
      ),
      duplicate: authed.bots.duplicate.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        const source = await repos.getBot(context.actor, input.botId);
        const keepModel = await canCopyModelPin(deps, context.actor, source);
        const duplicate = await repos
          .createBot(context.actor, {
            name: duplicateBotName(source.name),
            description: source.description,
            instructions: source.instructions,
            notifyOnFinish: source.notifyOnFinish,
            replyMode: source.replyMode === "chat" ? "chat" : DEFAULT_BOT_REPLY_MODE,
            dailyCheckIns: source.dailyCheckIns,
            color: source.color,
            avatarSet: resolveBotAvatarSet(source.avatarSet),
            avatarSetPinned: source.avatarSetPinned,
            computerMode: source.computer?.scope === "dedicated" ? "dedicated" : "team",
            ...(keepModel
              ? {
                  modelProvider: source.modelProvider,
                  modelId: source.modelId,
                  modelConnectionId: source.modelConnectionId,
                  thinkingLevel: source.thinkingLevel,
                }
              : {}),
            disabledBuiltinTools: source.disabledBuiltinTools,
          })
          .catch((error: unknown) => {
            throw mapSpaceLifecycleError(error);
          });
        const assignments = await deps.prisma.botMcpServer.findMany({
          where: {
            botId: source.id,
            ...workspaceOwnerWhere(context.actor),
          },
        });
        if (assignments.length) {
          await deps.prisma.botMcpServer.createMany({
            data: assignments.map((assignment) => ({
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              botId: duplicate.id,
              serverId: assignment.serverId,
              allowAllTools: assignment.allowAllTools,
              allowedTools: assignment.allowedTools as Prisma.InputJsonValue,
            })),
          });
        }
        return duplicate;
      }),
      reorder: authed.bots.reorder.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        await repos.reorderBots(context.actor, input.botIds);
        return { ok: true as const };
      }),
      update: authed.bots.update.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        const existing = await repos.getBot(context.actor, input.botId);
        if (input.sectionId) {
          const section = await deps.prisma.botSection.findFirst({
            where: {
              id: input.sectionId,
              ...workspaceOwnerWhere(context.actor),
            },
            select: { id: true },
          });
          if (!section) throw new IsolationError();
        }
        const modelChange = await validateBotModelChange(botModelValidation(context.actor), {
          userId: context.actor.userId,
          spaceId: context.actor.spaceId,
          provider:
            input.modelProvider !== undefined ? input.modelProvider : existing.modelProvider,
          model: input.modelId !== undefined ? input.modelId : existing.modelId,
          connectionId:
            input.modelProvider !== undefined
              ? input.modelConnectionId
              : existing.modelConnectionId,
          thinkingLevel: input.thinkingLevel,
          current: { provider: existing.modelProvider, model: existing.modelId },
        });
        if (!modelChange.ok) throw new ORPCError("BAD_REQUEST", { message: modelChange.error });
        const thinkingLevel = input.thinkingLevel;
        if (!existing.thread) throw new IsolationError();
        // Picking a set on one bot pins it unless it is the owner's default, which unpins it.
        const avatarSetPinned =
          input.avatarSet === undefined
            ? undefined
            : await deps.prisma.user
                .findUniqueOrThrow({
                  where: { id: context.actor.userId },
                  select: { botAvatarSet: true },
                })
                .then((user) => input.avatarSet !== resolveBotAvatarSet(user.botAvatarSet));
        await commitBotUpdate({
          prisma: deps.prisma,
          notify: (threadId, seq) => deps.events.notify(threadId, seq),
          spaceId: context.actor.spaceId,
          threadId: existing.thread.id,
          botId: input.botId,
          emitBotUpdated:
            botProfileLabelsChanged(input) ||
            input.expectedSettings !== undefined ||
            input.dailyCheckIns !== undefined ||
            input.replyMode !== undefined,
          expectedInstructions: input.expectedInstructions,
          expectedSettings: input.expectedSettings,
          data: {
            name: input.name,
            description: input.description,
            instructions: input.instructions,
            notifyOnFinish: input.notifyOnFinish,
            replyMode: input.replyMode,
            color: input.color,
            avatarSet: input.avatarSet,
            avatarSetPinned,
            pinned: input.pinned,
            memoryScope: input.memoryScope,
            sectionId: input.sectionId,
            voiceId: input.voiceId,
            autoSpeak: input.autoSpeak,
            ...(input.modelProvider !== undefined
              ? {
                  modelProvider: modelChange.provider,
                  modelId: modelChange.model,
                  modelConnectionId: input.modelConnectionId ?? null,
                }
              : {}),
            ...(input.thinkingLevel !== undefined ? { thinkingLevel } : {}),
            ...(input.teamChatAmbientEnabled !== undefined
              ? { teamChatAmbientEnabled: input.teamChatAmbientEnabled }
              : {}),
            ...(input.teamChatRules !== undefined ? { teamChatRules: input.teamChatRules } : {}),
            ...(input.crossSpaceCommunication !== undefined
              ? { crossSpaceCommunication: input.crossSpaceCommunication }
              : {}),
            ...(input.dailyCheckIns !== undefined ? { dailyCheckIns: input.dailyCheckIns } : {}),
            ...(input.fleetManagement !== undefined
              ? { fleetManagement: input.fleetManagement }
              : {}),
            ...(input.disabledBuiltinTools !== undefined
              ? { disabledBuiltinTools: input.disabledBuiltinTools }
              : {}),
          },
        }).catch((error) => {
          if (input.expectedSettings && isRecordNotFound(error))
            throw new ORPCError("CONFLICT", {
              message: "Settings changed; review the current settings first.",
            });
          if (!(error instanceof InstructionConflictError)) throw error;
          throw new ORPCError("CONFLICT", { message: error.message });
        });
        for (const setting of changedBotSettings(existing, input)) {
          deps.analytics?.capture(context.actor.userId, { name: "bot_setting_changed", setting });
        }
        const bots = await repos.listBots(context.actor);
        const bot = bots.find((b) => b.id === input.botId);
        if (!bot) throw new IsolationError();
        return bot;
      }),
      restoreInstructions: authed.bots.restoreInstructions.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.thread) throw new IsolationError();
        try {
          await commitBotUpdate({
            prisma: deps.prisma,
            notify: (threadId, seq) => deps.events.notify(threadId, seq),
            spaceId: context.actor.spaceId,
            threadId: bot.thread.id,
            botId: bot.id,
            data: {},
            emitBotUpdated: true,
            expectedInstructions: input.expectedInstructions,
            instructionRestore: { versionId: input.versionId, undo: input.undo },
          });
        } catch (error) {
          if (!(error instanceof InstructionConflictError)) throw error;
          throw new ORPCError("CONFLICT", { message: error.message });
        }
        return (await repos.listBots(context.actor)).find((bot) => bot.id === input.botId)!;
      }),
      setComputer: authed.bots.setComputer.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.computer) throw new IsolationError();
        const currentMode = bot.computer.scope === "dedicated" ? "dedicated" : "team";
        if (currentMode === input.mode) {
          try {
            return await repos.setBotComputer(context.actor, bot.id, input.mode);
          } catch (error) {
            throw mapSpaceLifecycleError(error);
          }
        }
        const claimed = await deps.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM computers WHERE id = ${bot.computerId} FOR UPDATE`;
          return tx.bot.updateMany({
            where: { id: bot.id, computerSwitching: false, computer: { maintenanceId: null } },
            data: { computerSwitching: true },
          });
        });
        if (claimed.count !== 1) throw new ORPCError("CONFLICT");
        try {
          const active = await deps.prisma.run.findFirst({
            where: { botId: bot.id, status: { in: [...ACTIVE_RUN_STATUSES] } },
            select: { id: true },
          });
          if (active) {
            throw new ORPCError("BAD_REQUEST", { message: "Stop the bot first" });
          }
          if (bot.computer.controlBotId === bot.id && hasActiveComputerControl(bot.computer)) {
            throw new ORPCError("BAD_REQUEST", { message: "Release the computer first" });
          }
          if (bot.computer.scope === "dedicated" && bot.computer.providerRef) {
            const ctx = computerContext(context.actor, bot.id, "computer.switch");
            const ref = toComputerRef(bot.computer);
            if (bot.computer.state === "running") {
              await checkpointAndStopComputer(deps, bot.computer, ref, ctx);
            }
            await expireComputerExecutionLeases(deps.prisma, {
              computerId: bot.computer.id,
              botId: bot.id,
            });
            await deps.prisma.computer.update({
              where: { id: bot.computer.id },
              data: {
                state: "stopped",
                controlHolder: "none",
                controlLeaseId: null,
                controlLeaseExpiresAt: null,
                controlBotId: null,
                controlRunId: null,
                executionRunId: null,
                executionBotId: null,
                executionLeaseExpiresAt: null,
              },
            });
            await recordComputerRunEnd(deps.prisma, bot.computer, "stopped");
          }
          const updated = await repos.setBotComputer(context.actor, bot.id, input.mode);
          deps.analytics?.capture(context.actor.userId, {
            name: "bot_setting_changed",
            setting: "computer",
          });
          return updated;
        } catch (error) {
          throw mapSpaceLifecycleError(error);
        } finally {
          await deps.prisma.bot.updateMany({
            where: { id: bot.id },
            data: { computerSwitching: false },
          });
        }
      }),
      archive: authed.bots.archive.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        const bot = await repos.getBot(context.actor, input.botId, { includeArchived: true });
        await archiveBot(
          {
            prisma: deps.prisma,
            sandbox: deps.sandbox,
            home: deps.home,
            jobs: deps.jobs,
            artifacts: deps.artifacts,
            dataDir: deps.dataDir,
          },
          bot,
          computerContext(context.actor, bot.id, "archive"),
        );
        return { ok: true as const };
      }),
      restore: authed.bots.restore.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        const bot = await repos.getBot(context.actor, input.botId, { includeArchived: true });
        const scope = {
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
          sharedWorkspace: context.actor.sharedWorkspace,
        };
        try {
          const wakeups = await restoreBotWithRoutines(deps.prisma, { ...scope, botId: bot.id });
          await enqueueRestoredRoutines(deps.jobs, wakeups);
        } catch (error) {
          throw mapSpaceLifecycleError(error);
        }
        return { ok: true as const };
      }),
      remove: authed.bots.remove.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        await removeBot(context.actor, input.botId, { deleteMemories: input.deleteMemories });
        return { ok: true as const };
      }),
      getWebhookConfig: authed.bots.getWebhookConfig.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.webhookSecretId) return null;
        const secret = await deps.prisma.secret.findFirst({
          where: {
            id: bot.webhookSecretId,
            ...workspaceOwnerWhere(context.actor),
            kind: "webhook",
          },
        });
        if (!secret) return null;
        return {
          secret: await deps.secrets.load(secret.ciphertext, secret.id),
          path: `/api/v1/bots/${bot.id}/webhook`,
          webhookConfigured: true as const,
        };
      }),
      rotateWebhookSecret: authed.bots.rotateWebhookSecret.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        const bot = await repos.getBot(context.actor, input.botId);
        const plaintext = randomBytes(32).toString("base64url");
        const stored = await deps.secrets.put(plaintext, {
          operationId: "bots.rotateWebhookSecret",
          traceId: "bots.rotateWebhookSecret",
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
          signal: context.signal ?? new AbortController().signal,
        });
        const current = await deps.prisma.$transaction(async (tx) => {
          const [locked] = context.actor.sharedWorkspace
            ? await tx.$queryRaw<Array<{ webhookSecretId: string | null; userId: string }>>`
                SELECT "webhookSecretId", "userId" FROM bots WHERE id = ${bot.id} AND "spaceId" = ${context.actor.spaceId}
                AND "archivedAt" IS NULL FOR UPDATE`
            : await tx.$queryRaw<Array<{ webhookSecretId: string | null; userId: string }>>`
                SELECT "webhookSecretId", "userId" FROM bots WHERE id = ${bot.id} AND "spaceId" = ${context.actor.spaceId}
                AND "userId" = ${context.actor.userId} AND "archivedAt" IS NULL FOR UPDATE`;
          if (!locked) throw new ORPCError("NOT_FOUND");
          const previousSecretId = locked.webhookSecretId;
          if (input.onlyIfMissing && previousSecretId) {
            const existing = await tx.secret.findFirst({
              where: {
                id: previousSecretId,
                ...workspaceOwnerWhere(context.actor),
                kind: "webhook",
              },
              select: { id: true, ciphertext: true },
            });
            if (existing) return existing;
          }
          await tx.secret.create({
            data: {
              id: stored.id,
              userId: locked.userId,
              spaceId: context.actor.spaceId,
              kind: "webhook",
              ciphertext: stored.ciphertext,
            },
          });
          await tx.bot.update({
            where: { id: bot.id },
            data: { webhookSecretId: stored.id },
          });
          if (previousSecretId) {
            await tx.secret.deleteMany({
              where: {
                id: previousSecretId,
                ...workspaceOwnerWhere(context.actor),
                kind: "webhook",
              },
            });
          }
        });
        return {
          secret: current ? await deps.secrets.load(current.ciphertext, current.id) : plaintext,
          path: `/api/v1/bots/${bot.id}/webhook`,
          webhookConfigured: true as const,
        };
      }),
    },
    groups: {
      create: authed.groups.create.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        try {
          return await groupRepos.createGroup(context.actor, input);
        } catch (error) {
          throw mapSpaceLifecycleError(error);
        }
      }),
      list: authed.groups.list.handler(async ({ context }) => groupRepos.listGroups(context.actor)),
      listArchived: authed.groups.listArchived.handler(async ({ context }) =>
        groupRepos.listGroups(context.actor, { archived: true }),
      ),
      get: authed.groups.get.handler(async ({ context, input }) => {
        const group = await groupRepos.getGroup(context.actor, input.groupId);
        return {
          ...groupRepos.mapGroup(group),
          messages: (
            await loadMessagePage(
              deps.prisma,
              group.thread!.id,
              undefined,
              THREAD_MESSAGE_PAGE_SIZE,
              undefined,
              false,
              false,
              Boolean(context.actor.sharedWorkspace),
            )
          ).messages,
        };
      }),
      duplicate: authed.groups.duplicate.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        const source = await groupRepos.getGroup(context.actor, input.groupId);
        try {
          return await groupRepos.createGroup(context.actor, {
            name: duplicateBotName(source.name),
            botIds: source.members.map((member) => member.bot.id),
          });
        } catch (error) {
          throw mapSpaceLifecycleError(error);
        }
      }),
      update: authed.groups.update.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        if (input.sectionId) {
          const section = await deps.prisma.botSection.findFirst({
            where: {
              id: input.sectionId,
              ...workspaceOwnerWhere(context.actor),
            },
            select: { id: true },
          });
          if (!section) throw new IsolationError();
        }
        const updated = await groupRepos.updateGroup(context.actor, input);
        await stopCancelledGroupRuns(deps, context.actor, updated);
        return updated.group;
      }),
      archive: authed.groups.archive.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        const archived = await groupRepos.archiveGroup(context.actor, input.groupId);
        await stopCancelledGroupRuns(deps, context.actor, archived);
        return { ok: true as const };
      }),
      restore: authed.groups.restore.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        try {
          const wakeups = await groupRepos.restoreGroup(context.actor, input.groupId);
          await enqueueRestoredRoutines(deps.jobs, wakeups);
        } catch (error) {
          throw mapSpaceLifecycleError(error);
        }
        return { ok: true as const };
      }),
      remove: authed.groups.remove.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        const removed = await groupRepos.removeGroup(context.actor, input.groupId);
        try {
          await stopCancelledGroupRuns(deps, context.actor, removed);
        } finally {
          // The group row is already gone, so a retry could no longer find these.
          const cleanup = await Promise.allSettled(
            removed.artifactStorageKeys.map((storageKey) =>
              deps.artifacts.remove(
                storageKey,
                computerContext(
                  context.actor,
                  removed.contextBotId,
                  `group-remove:${input.groupId}`,
                ),
              ),
            ),
          );
          for (const result of cleanup) {
            if (result.status === "rejected")
              getLogger().error("group artifact cleanup", result.reason);
          }
          await forgetPageShareSecrets(deps.secrets, removed.pageShareSecrets);
        }
        return { ok: true as const };
      }),
    },
    botSections: {
      list: authed.botSections.list.handler(async ({ context }) =>
        repos.listBotSections(context.actor),
      ),
      create: authed.botSections.create.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return repos.createBotSection(context.actor, input);
      }),
      update: authed.botSections.update.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        try {
          return await repos.updateBotSection(context.actor, input);
        } catch (error) {
          if (error instanceof BotSectionNameConflictError) {
            throw new ORPCError("CONFLICT", { message: error.message });
          }
          throw error;
        }
      }),
      remove: authed.botSections.remove.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return repos.deleteBotSection(context.actor, input);
      }),
    },
    agentSecrets: {
      list: authed.agentSecrets.list.handler(async ({ context }) =>
        listAgentSecrets({ prisma: deps.prisma, secrets: deps.secrets }, context.actor),
      ),
      put: authed.agentSecrets.put.handler(async ({ context, input }) =>
        putAgentSecret({ prisma: deps.prisma, secrets: deps.secrets }, context.actor, input),
      ),
      remove: authed.agentSecrets.remove.handler(async ({ context, input }) =>
        deleteAgentSecret({ prisma: deps.prisma, secrets: deps.secrets }, context.actor, input.id),
      ),
    },
    vault: {
      list: authed.vault.list.handler(async ({ context, input }) => {
        try {
          if (!input?.scope) {
            const policy = await organizationVaultPolicy(deps.prisma, context.actor);
            if (
              policy.kind === "unverified" ||
              (policy.kind === "shared" &&
                !(await isOrganizationVaultAdmin(deps.prisma, context.actor)))
            ) {
              return [];
            }
          }
          const rows = await listVaultItems(
            deps.prisma,
            deps.secrets,
            vaultScope(context.actor, input?.scope),
          );
          return rows.map(botSecretMetadataDto);
        } catch (error) {
          throw mapBotSecretStoreError(error);
        }
      }),
      put: authed.vault.put.handler(({ context, input }) =>
        saveVaultCredential(deps, vaultScope(context.actor, input.scope), input),
      ),
      reveal: authed.vault.reveal.handler(async ({ context, input }) => {
        await requireIdentityConfirmation(deps.auth, context);
        // Resolved here, so the event names the vault that was read even when scope is omitted.
        const scope = await settingsTarget(deps.prisma, context.actor, "credentials", input.scope);
        let revealed: Awaited<ReturnType<typeof revealBotSecret>>;
        try {
          revealed = await revealBotSecret({
            prisma: deps.prisma,
            secretStore: deps.secrets,
            scope: vaultScope(context.actor, scope),
            name: input.name,
          });
        } catch (error) {
          throw mapBotSecretStoreError(error);
        }
        if (!revealed) throw new ORPCError("NOT_FOUND", { message: "Credential not found" });
        await recordSecurityEvent({
          type: "credential.revealed",
          userId: context.actor.userId,
          spaceId: context.actor.spaceId,
          metadata: {
            procedure: "vault.reveal",
            kind: "vault_credential",
            scope,
            name: input.name,
          },
        });
        return revealed;
      }),
      remove: authed.vault.remove.handler(async ({ context, input }) => {
        try {
          await forgetBotSecret(deps.prisma, vaultScope(context.actor, input.scope), input.name);
        } catch (error) {
          throw mapBotSecretStoreError(error);
        }
        return { ok: true as const };
      }),
    },
    botSecrets: {
      list: authed.botSecrets.list.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        try {
          const policy = await organizationVaultPolicy(deps.prisma, context.actor);
          if (
            policy.kind === "unverified" ||
            (policy.kind === "shared" &&
              !(await isOrganizationVaultAdmin(deps.prisma, context.actor)))
          ) {
            return [];
          }
          const rows = await listVaultItems(deps.prisma, deps.secrets, vaultScope(context.actor));
          return rows.map(botSecretMetadataDto);
        } catch (error) {
          throw mapBotSecretStoreError(error);
        }
      }),
      put: authed.botSecrets.put.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        await repos.getBot(context.actor, input.botId);
        return saveVaultCredential(deps, vaultScope(context.actor), input);
      }),
      remove: authed.botSecrets.remove.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        await repos.getBot(context.actor, input.botId);
        try {
          await forgetBotSecret(deps.prisma, vaultScope(context.actor), input.name);
        } catch (error) {
          throw mapBotSecretStoreError(error);
        }
        return { ok: true as const };
      }),
    },
  };
}

function duplicateBotName(name: string) {
  const label = displayName(name, "");
  return label ? `${label.slice(0, 75)} copy` : "";
}
