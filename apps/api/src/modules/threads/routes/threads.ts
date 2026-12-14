// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache material is preserved; Ork changes consolidate database error matching.
// Inherited routes remain Apache-2.0; Space work admission guards are Ork additions.
// Ork thread-lock budget and stream-lifetime changes are PolyForm-covered.
// Ork overlaps independent chat-send preflight reads.

import { runContinueJob, runJobKey } from "@orkbot/adapter-kit";
import {
  listAgentSkillCatalog,
  loadReferencedAgentSkills,
  settleCallRequest,
} from "@orkbot/adapters";
import type { Actor, ProductEvent } from "@orkbot/contracts";
import {
  AttachmentValidationError,
  CALL_CLIENT_NONCE_PREFIX,
  callClientNonce,
  expandSkillReferencesInPrompt,
  MODEL_REQUIRED_SEND_ERROR,
  QUEUE_HOLDING_RUN_STATUSES,
} from "@orkbot/core";
import type { Prisma } from "@orkbot/db";
import {
  AnswerTooLongError,
  answerMcpForm,
  appendEventInTransaction,
  cancelBackgroundHelper,
  createExternalConversationRepos,
  createThreadMessageInTransaction,
  ForbiddenRunInputAnswerError,
  IsolationError,
  isUniqueViolation,
  lockOwnedGroup,
  lockSpaceForWork,
  McpFormAnswerError,
  OutgoingDraftAnswerError,
  parseMcpFormAnswer,
  returnBackgroundHelperOutcome,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  touchGroupUpdatedAt,
} from "@orkbot/db";
import { getLogger } from "@orkbot/logging";
import { ORPCError } from "@orpc/server";
import { prepareSendAiConsent } from "#modules/accounts/ai-consent";
import { assertTeachingSendAllowed } from "#modules/agents/taught-skills";
import { mapBotSecretStoreError } from "#modules/bots/routes/bots";
import { releaseComputerControl } from "#modules/computers/routes/computer";
import type { RouterDeps } from "#modules/platform/router";
import type { RouterContext } from "#modules/platform/routes/context";
import {
  botsRunOwnModels,
  computerContext,
  modelSetup,
  requireWorkspaceAdmin,
  THREAD_MESSAGE_PAGE_SIZE,
} from "#modules/platform/routes/shared";
import { withSerializableRetry } from "#modules/platform/serializable-retry";
import { sessionStream } from "#modules/platform/session-stream";
import {
  createRoutineTestRun,
  routineTestRunNonce,
  routineTestTarget,
} from "#modules/routines/routines";
import {
  isBackgroundRun,
  isPeerRun,
  loadMessagePage,
  shouldForwardBackgroundThreadEvent,
  shouldForwardPeerThreadEvent,
} from "../thread-message-pages.js";
import type { ThreadTarget } from "../thread-target.js";
import {
  isStopMessage,
  markThreadRead,
  markThreadUnreadFrom,
  reactToThreadMessage,
  replyParentBotId,
  resolveThreadTarget,
  sendTargetBotIds,
  sendThreadMessage,
  setThreadUnreadState,
  stopThreadRuns,
  threadHead,
  threadSnapshot,
} from "../thread-target.js";

/** Deterministic nonce for a call's marker message. The unique (threadId, clientNonce)
 * index makes it the hang-up idempotency key, and the "call:" prefix lets clients derive
 * the marker's callId. User turns carry a uuid suffix, so they never collide. */
export function callMarkerClientNonce(callId: string): string {
  return `${CALL_CLIENT_NONCE_PREFIX}${callId}:marker`;
}

/** The card is closed by a marker; the run that follows finishes whatever the call left open. */
const HANG_UP_PROMPT =
  "The voice call just ended because the user hung up. First call end_call with a short title for the call (leave farewell empty). Then, if anything the user asked for during the call is still unfinished, complete it now as a normal chat reply with full formatting. If nothing is pending, reply with one short sentence.";

/** A send with routines that already has runs saved under its nonce. */
class SavedSubmission extends Error {}

/** A chat reply hands the screen back to the bot whose run it steers, in a group as in a DM. */
export function takeoverReleaser(deps: RouterDeps, actor: Actor, target: ThreadTarget) {
  return async (runId: string) => {
    const botId =
      target.kind === "bot"
        ? target.botId
        : (
            await deps.prisma.run.findUnique({
              where: { id: runId, spaceId: actor.spaceId },
              select: { botId: true },
            })
          )?.botId;
    if (botId) await releaseComputerControl(deps, actor, botId, "done", runId);
  };
}

export function threadsRoutes(ctx: RouterContext) {
  const { deps, authed, callsEnabled, codexCatalog, repos } = ctx;
  /** The bot a reaction can wake: the thread's bot, or in a group the bot that wrote the message. */
  const reactedBotId = async (target: ThreadTarget, messageId: string) =>
    target.kind === "bot"
      ? target.botId
      : ((
          await deps.prisma.message.findFirst({
            where: { id: messageId, threadId: target.threadId },
            select: { botId: true },
          })
        )?.botId ?? target.memberBotIds[0]!);
  const send = async (
    actor: Actor,
    input: Parameters<typeof sendThreadMessage>[3] & {
      botId?: string;
      groupId?: string;
      routineIds?: string[];
    },
    startRoutines?: Parameters<typeof sendThreadMessage>[5],
  ) => {
    const [setup, target] = await Promise.all([
      modelSetup(deps, actor),
      resolveThreadTarget(deps.prisma, actor, input),
    ]);
    // A bot with its own runnable model needs no main model, and stopping work needs none.
    const replied =
      target.kind === "group" ? await replyParentBotId(deps.prisma, target, input) : undefined;
    const noModel =
      setup.needsModel &&
      !(await botsRunOwnModels(deps, actor, sendTargetBotIds(target, input, replied)));
    if (noModel && !isStopMessage(input)) {
      throw new ORPCError("BAD_REQUEST", { message: MODEL_REQUIRED_SEND_ERROR });
    }
    if (target.kind === "bot") {
      await assertTeachingSendAllowed(deps.prisma, actor.spaceId, target.botId);
    }
    const confirmingImages =
      input.imageHandling === "confirm" && Boolean(input.artifactIds?.length);
    // Reuse the funding modelSetup resolved; a send never asks billing twice.
    const deployment = setup.hasDeployment
      ? { provider: deps.env.defaultProvider, model: deps.env.defaultModel }
      : null;
    return sendThreadMessage(
      {
        ...deps,
        consentPreflight: await prepareSendAiConsent(deps, actor, input),
        maxAttachmentsPerMessage: deps.env.maxAttachmentsPerMessage,
        imageAdmission: confirmingImages
          ? {
              secrets: deps.secrets,
              deployment,
              hostedProvider: setup.creditsAvailable ? deployment?.provider : undefined,
              codexCatalog,
            }
          : undefined,
      },
      actor,
      target,
      { ...input, noModel },
      takeoverReleaser(deps, actor, target),
      startRoutines,
    ).catch((error: unknown) => {
      if (error instanceof AttachmentValidationError) {
        throw new ORPCError("BAD_REQUEST", { message: error.message });
      }
      throw error;
    });
  };
  return {
    threads: {
      head: authed.threads.head.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        return threadHead(deps.prisma, target);
      }),
      get: authed.threads.get.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input, {
          includeArchived: true,
        });
        return threadSnapshot(deps, target);
      }),
      messages: authed.threads.messages.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input, {
          includeArchived: true,
        });
        return loadMessagePage(
          deps.prisma,
          target.threadId,
          input.before,
          THREAD_MESSAGE_PAGE_SIZE,
          input.around,
          input.includePeerRuns,
          input.includePeerReceipts,
          Boolean(context.actor.sharedWorkspace),
        );
      }),
      subscribe: authed.threads.subscribe.handler(({ context, input }) =>
        sessionStream<ProductEvent, ProductEvent>(context, async (signal) => {
          const target = await resolveThreadTarget(deps.prisma, context.actor, input);
          const peerRunCache = new Map<string, Promise<boolean>>();
          const backgroundRunCache = new Map<string, Promise<boolean>>();
          return {
            source: deps.events.follow(target.threadId, input.cursor, signal),
            heartbeat: () => ({
              id: "heartbeat",
              spaceId: context.actor.spaceId,
              threadId: target.threadId,
              // Groups have no single bot, so their thread id stands in.
              botId: target.kind === "bot" ? target.botId : target.threadId,
              seq: 0,
              type: "heartbeat",
              createdAt: new Date().toISOString(),
              payload: {},
            }),
            project: async (event) => {
              if (await isPeerRun(deps.prisma, event.runId, peerRunCache)) {
                if (!shouldForwardPeerThreadEvent(event)) return null;
              } else if (await isBackgroundRun(deps.prisma, event.runId, backgroundRunCache)) {
                if (!shouldForwardBackgroundThreadEvent(event)) return null;
              }
              return event;
            },
          };
        }),
      ),
      send: authed.threads.send.handler(({ context, input }) => send(context.actor, input)),
      sendWithRoutines: authed.threads.sendWithRoutines.handler(async ({ context, input }) => {
        const { actor } = context;
        // The same checks as routines/testRun, all before anything is written.
        const targets = await Promise.all(
          [...new Set(input.routineIds)].map((routineId) =>
            routineTestTarget(deps.prisma, repos, actor, routineId),
          ),
        );
        const catalog = await listAgentSkillCatalog(deps.prisma, actor);
        const routines = await Promise.all(
          targets.map(async (target) => ({
            target,
            prompt: expandSkillReferencesInPrompt(
              target.routine.prompt,
              await loadReferencedAgentSkills(deps.prisma, actor, target.routine.prompt, catalog),
            ),
            nonce: routineTestRunNonce(
              actor,
              `routine-mention:${input.clientNonce}:${target.routine.id}`,
            ),
          })),
        );
        const nonces = routines.map((routine) => routine.nonce);
        const savedRuns = (db: Pick<Prisma.TransactionClient, "run">) =>
          db.run.findMany({
            where: { spaceId: actor.spaceId, userId: actor.userId, clientNonce: { in: nonces } },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: { id: true },
          });
        const startRoutines = async (tx: Prisma.TransactionClient) => {
          // Any saved run means this submission was accepted; it is replayed, never extended. A
          // run another request commits after this lookup fails the insert below the same way.
          if ((await savedRuns(tx)).length) throw new SavedSubmission();
          const runs = [];
          for (const routine of routines) {
            runs.push(
              await createRoutineTestRun(tx, actor, routine.target, routine.prompt, routine.nonce),
            );
          }
          return runs;
        };
        let sent: Awaited<ReturnType<typeof send>> | undefined;
        try {
          if (input.text?.trim() || input.artifactIds?.length) {
            // A saved message for this nonce is replayed before any of this runs.
            sent = await send(actor, input, startRoutines);
          } else {
            // Only the routines: they all commit or none does.
            const consentPreflight = await prepareSendAiConsent(deps, actor, input);
            const started = await withSerializableRetry(() =>
              deps.prisma.$transaction(
                async (tx) => {
                  await lockSpaceForWork(tx, actor.spaceId);
                  await consentPreflight(tx);
                  return startRoutines(tx);
                },
                { isolationLevel: "Serializable" },
              ),
            );
            for (const run of started) {
              await deps.jobs.enqueue(runContinueJob(run.id)).catch((error) => {
                getLogger().error("routine mention enqueue", error);
              });
            }
          }
        } catch (error) {
          // A concurrent retry that saved the same runs first wins on the unique key.
          const replay =
            error instanceof SavedSubmission ||
            (isUniqueViolation(error) && (await savedRuns(deps.prisma)).length > 0);
          if (!replay) throw error;
        }
        return {
          routineRunIds: (await savedRuns(deps.prisma)).map((run) => run.id),
          send: sent,
        };
      }),
      react: authed.threads.react.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        // Without a model or while teaching, the reaction is still saved; it just starts no turn.
        const mayStartTurn =
          (!(await modelSetup(deps, context.actor)).needsModel ||
            (await botsRunOwnModels(deps, context.actor, [
              await reactedBotId(target, input.messageId),
            ]))) &&
          (target.kind !== "bot" ||
            (await assertTeachingSendAllowed(deps.prisma, context.actor.spaceId, target.botId).then(
              () => true,
              () => false,
            )));
        const result = await reactToThreadMessage(
          deps,
          context.actor,
          target,
          { ...input, mayStartTurn },
          takeoverReleaser(deps, context.actor, target),
        );
        if (result.eventSeq != null) {
          await deps.events.notify(target.threadId, result.eventSeq).catch((error) => {
            getLogger().error("thread reaction realtime notification", error);
          });
        }
        return { ok: true as const, runIds: result.runIds };
      }),
      stop: authed.threads.stop.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        await stopThreadRuns(deps, context.actor, target);
        return { ok: true as const };
      }),
      stopHelper: authed.threads.stopHelper.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        const stopped = await cancelBackgroundHelper(deps.prisma, {
          spaceId: context.actor.spaceId,
          parentThreadId: target.threadId,
          runId: input.agentId,
        });
        if (!stopped.found) throw new IsolationError();
        if (stopped.cancelled) {
          await deps.jobs.cancel(runJobKey(input.agentId)).catch((error) => {
            getLogger().error("background helper job cancellation", error);
          });
        }
        const result = await returnBackgroundHelperOutcome(deps.prisma, {
          spaceId: context.actor.spaceId,
          runId: input.agentId,
        });
        if (result) {
          await deps.events.notify(result.threadId, result.eventSeq).catch(() => undefined);
          if (result.wakeRunId) {
            await deps.jobs.enqueue(runContinueJob(result.wakeRunId)).catch(() => undefined);
          }
        }
        return { ok: true as const };
      }),
      clear: authed.threads.clear.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        const contextBotId = target.kind === "bot" ? target.botId : target.memberBotIds[0];
        if (!contextBotId) throw new IsolationError();
        const { cancelledRunIds, historyCompactionGeneration } = await deps.events.clearThread({
          spaceId: context.actor.spaceId,
          threadId: target.threadId,
          botId: contextBotId,
          ...(target.kind === "group" ? { groupId: target.groupId } : {}),
        });
        const [configuredMemory] = await Promise.all([
          target.kind === "bot"
            ? deps.memoryProviders.resolve(context.actor.spaceId).catch((error) => {
                getLogger().error("semantic memory resolution after thread clear failed", error);
                return null;
              })
            : Promise.resolve(null),
          Promise.all(
            cancelledRunIds.map((runId) =>
              deps.jobs.cancel(runJobKey(runId)).catch(() => undefined),
            ),
          ),
        ]);
        // Durable memories remain in their Space-private containers. Clear only removes
        // conversation-derived summaries from the previous generation; including the new
        // generation also covers a compaction job that began just after the clear committed.
        if (configuredMemory && target.kind === "bot") {
          // Best effort: the conversation rows are already deleted, so failing the clear here
          // would help nothing — a failed purge only leaves stale summaries recallable.
          try {
            const purged = await configuredMemory.provider.purgeHistory(
              {
                botId: target.botId,
                generations: [
                  Math.max(0, historyCompactionGeneration - 1),
                  historyCompactionGeneration,
                ],
              },
              computerContext(context.actor, target.botId, `thread-clear:${target.threadId}`),
            );
            if (!purged.ok) {
              getLogger().error("semantic memory purge after thread clear failed", purged.error);
            }
          } catch (error) {
            getLogger().error("semantic memory purge after thread clear failed", error);
          }
        }
        return { ok: true as const };
      }),
      followUp: authed.threads.followUp.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        const senderName =
          context.actor.sharedWorkspace && typeof deps.prisma.user?.findUnique === "function"
            ? await deps.prisma.user
                .findUnique({
                  where: { id: context.actor.userId },
                  select: { name: true, email: true },
                })
                .then(
                  (user) =>
                    user?.name?.trim() || user?.email?.trim() || context.actor.email || null,
                )
            : context.actor.sharedWorkspace
              ? context.actor.email || null
              : null;
        if (target.kind === "bot") {
          await assertTeachingSendAllowed(deps.prisma, context.actor.spaceId, target.botId);
          const sent = await deps.events.sendUserMessage({
            spaceId: context.actor.spaceId,
            threadId: target.threadId,
            botId: target.botId,
            userId: context.actor.userId,
            senderUserId: context.actor.userId,
            ...(senderName ? { senderName } : {}),
            blocks: [{ kind: "text", text: input.text }],
            prompt: input.text,
            trigger: "follow_up",
            clientNonce: input.clientNonce,
          });
          if (sent.taskId && sent.runId) {
            await deps.jobs.enqueue(runContinueJob(sent.runId)).catch((error) => {
              getLogger().error("follow-up enqueue", error);
            });
          }
          return { ok: true as const };
        }
        const committed = await deps.prisma.$transaction(async (tx) => {
          await lockSpaceForWork(tx, context.actor.spaceId);
          if (input.clientNonce) {
            const existing = await tx.message.findUnique({
              where: {
                threadId_clientNonce: { threadId: target.threadId, clientNonce: input.clientNonce },
              },
            });
            if (existing) return null;
          }
          await lockOwnedGroup(tx, context.actor, target.groupId);
          const group = await tx.chatGroup.findFirst({
            where: {
              id: target.groupId,
              archivedAt: null,
              thread: { id: target.threadId },
            },
            include: { members: { orderBy: [{ createdAt: "asc" }, { botId: "asc" }] } },
          });
          const botId = group?.members[0]?.botId;
          if (!botId) throw new IsolationError();
          const blocks = [{ kind: "text" as const, text: input.text }];
          const message = await createThreadMessageInTransaction(tx, {
            threadId: target.threadId,
            role: "user",
            blocks,
            senderUserId: context.actor.userId,
            clientNonce: input.clientNonce,
          });
          const active = await tx.run.findFirst({
            where: {
              threadId: target.threadId,
              botId,
              status: { in: [...QUEUE_HOLDING_RUN_STATUSES] },
            },
            select: { id: true },
          });
          let run: { id: string } | null = null;
          if (!active) {
            const task = await tx.task.create({
              data: {
                spaceId: context.actor.spaceId,
                botId,
                threadId: target.threadId,
                userId: context.actor.userId,
                prompt: input.text,
                status: "queued",
              },
            });
            run = await tx.run.create({
              data: {
                spaceId: context.actor.spaceId,
                botId,
                threadId: target.threadId,
                taskId: task.id,
                userId: context.actor.userId,
                status: "queued",
                trigger: "follow_up",
                sourceMessageId: message.id,
              },
              select: { id: true },
            });
            await tx.message.update({ where: { id: message.id }, data: { runId: run.id } });
          } else {
            await tx.steeringMessage.create({
              data: {
                messageId: message.id,
                botId,
                userId: context.actor.userId,
                runId: active.id,
              },
            });
            await tx.message.update({ where: { id: message.id }, data: { runId: active.id } });
          }
          const event = await appendEventInTransaction(tx, {
            spaceId: context.actor.spaceId,
            threadId: target.threadId,
            botId,
            type: "thread.message.created",
            runId: run?.id ?? active?.id,
            payload: {
              messageId: message.id,
              role: "user",
              blocks,
              ...(context.actor.sharedWorkspace ? { senderUserId: context.actor.userId } : {}),
              ...(senderName ? { senderName } : {}),
            },
          });
          await touchGroupUpdatedAt(tx, target.groupId);
          return { runId: run?.id, eventSeq: event.seq, message };
        }, THREAD_LOCK_TRANSACTION_OPTIONS);
        if (committed) {
          deps.analytics?.capture(
            context.actor.userId,
            { name: "message_sent", trigger: "follow_up" },
            { id: committed.message.id, at: committed.message.createdAt },
          );
          await deps.events.notify(target.threadId, committed.eventSeq).catch((error) => {
            getLogger().error("group follow-up realtime notification", error);
          });
          if (committed.runId) {
            await deps.jobs.enqueue(runContinueJob(committed.runId)).catch((error) => {
              getLogger().error("group follow-up enqueue", error);
            });
          }
        }
        return { ok: true as const };
      }),
      answerCall: callsEnabled.threads.answerCall.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind !== "bot") throw new IsolationError();
        const answered = await settleCallRequest(deps, {
          threadId: target.threadId,
          callId: input.callId,
          from: ["ringing"],
          status: "answered",
        });
        if (answered?.status !== "answered")
          throw new ORPCError("CONFLICT", { message: "This call is no longer ringing." });
        return { opening: answered.opening, reason: answered.reason };
      }),
      declineCall: callsEnabled.threads.declineCall.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind !== "bot") throw new IsolationError();
        const declined = await settleCallRequest(deps, {
          threadId: target.threadId,
          callId: input.callId,
          from: ["ringing"],
          status: input.outcome,
        });
        if (declined?.status !== input.outcome)
          throw new ORPCError("CONFLICT", { message: "This call is no longer ringing." });
        return { ok: true as const };
      }),
      endCall: callsEnabled.threads.endCall.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind !== "bot") throw new IsolationError();
        await assertTeachingSendAllowed(deps.prisma, context.actor.spaceId, target.botId);
        const { botId, threadId } = target;
        // The bot's own call: its card keeps how long the user stayed on.
        await settleCallRequest(deps, {
          threadId,
          callId: input.callId,
          from: ["answered"],
          ...(input.durationSeconds === undefined
            ? {}
            : { durationSeconds: input.durationSeconds }),
        });
        const blocks = [
          {
            kind: "voice_call" as const,
            callId: input.callId,
            title: "",
            farewell: "",
            ...(input.durationSeconds === undefined
              ? {}
              : { durationSeconds: input.durationSeconds }),
          },
        ];
        const committed = await deps.prisma
          .$transaction(async (tx) => {
            // A late provider hang-up is harmless when the call never produced a
            // user utterance; do not create a phantom marker or follow-up run.
            const userUtterance = await tx.message.findFirst({
              where: {
                threadId,
                role: "user",
                clientNonce: { startsWith: `${CALL_CLIENT_NONCE_PREFIX}${input.callId}:` },
              },
              select: { id: true },
            });
            if (!userUtterance) return null;
            // The marker's deterministic nonce is the idempotency key: the unique
            // (threadId, clientNonce) index rejects a second hang-up, concurrent or not.
            const message = await createThreadMessageInTransaction(tx, {
              threadId,
              role: "bot",
              botId,
              blocks,
              clientNonce: callMarkerClientNonce(input.callId),
            });
            await appendEventInTransaction(tx, {
              spaceId: context.actor.spaceId,
              threadId,
              botId,
              type: "thread.message.created",
              payload: { messageId: message.id, role: "bot", blocks, callId: input.callId },
            });
            const task = await tx.task.create({
              data: {
                spaceId: context.actor.spaceId,
                botId,
                threadId,
                userId: context.actor.userId,
                prompt: HANG_UP_PROMPT,
                status: "queued",
              },
            });
            const run = await tx.run.create({
              data: {
                spaceId: context.actor.spaceId,
                botId,
                threadId,
                taskId: task.id,
                userId: context.actor.userId,
                status: "queued",
                trigger: "call_end",
                clientNonce: callClientNonce(input.callId),
              },
              select: { id: true },
            });
            const ended = await appendEventInTransaction(tx, {
              spaceId: context.actor.spaceId,
              threadId,
              botId,
              type: "thread.call.ended",
              runId: run.id,
              payload: {
                botId,
                threadId,
                callId: input.callId,
                title: "",
                farewell: "",
                messageId: message.id,
              },
            });
            return { runId: run.id, eventSeq: ended.seq };
          }, THREAD_LOCK_TRANSACTION_OPTIONS)
          .catch((error) => {
            if (!isUniqueViolation(error)) throw error;
            return null;
          });
        if (!committed) return { ok: true as const };
        await deps.events.notify(threadId, committed.eventSeq).catch((error) => {
          getLogger().error("call end realtime notification", error);
        });
        // The queued run is durable; a missed wake is repaired by the reconciler.
        await deps.jobs.enqueue(runContinueJob(committed.runId)).catch((error) => {
          getLogger().error("call end enqueue", error);
        });
        return { ok: true as const };
      }),
      answer: authed.threads.answer.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        try {
          const form = parseMcpFormAnswer(input.answer);
          if (form) {
            if (
              input.fields !== undefined ||
              input.username !== undefined ||
              input.remember !== undefined ||
              input.dismiss
            )
              throw new McpFormAnswerError("The MCP form response is invalid.");
            const seq = await answerMcpForm(deps.prisma, {
              spaceId: context.actor.spaceId,
              threadId: target.threadId,
              runId: input.runId,
              messageId: input.messageId,
              userId: context.actor.userId,
              answer: form,
            });
            if (seq === undefined)
              throw new ORPCError("CONFLICT", {
                message: "This form is no longer awaiting an answer",
              });
            await deps.events.notify(target.threadId, seq).catch((error) => {
              getLogger().error("mcp form answer realtime notification", error);
            });
            return { ok: true as const };
          }
        } catch (error) {
          if (error instanceof McpFormAnswerError)
            throw new ORPCError("BAD_REQUEST", { message: error.message });
          throw error;
        }
        const answered = await deps.events
          .answerRunInput({
            spaceId: context.actor.spaceId,
            threadId: target.threadId,
            runId: input.runId,
            messageId: input.messageId,
            answeredByUserId: context.actor.userId,
            answer: input.answer,
            clientNonce: input.clientNonce,
            fields: input.fields,
            username: input.username,
            remember: input.remember,
            dismiss: input.dismiss,
          })
          .catch((error: unknown) => {
            if (error instanceof ForbiddenRunInputAnswerError)
              throw new ORPCError("FORBIDDEN", { message: error.message });
            if (error instanceof AnswerTooLongError || error instanceof OutgoingDraftAnswerError)
              throw new ORPCError("BAD_REQUEST", { message: error.message });
            // A typed credential its destination cannot carry (e.g. a header with a line break).
            throw mapBotSecretStoreError(error);
          });
        if (!answered) {
          throw new ORPCError("CONFLICT", {
            message: "This prompt is no longer awaiting an answer",
          });
        }
        if (answered === true) {
          await deps.jobs.enqueue(runContinueJob(input.runId)).catch((error) => {
            // The answer and queued run are durable; the reconciler repairs a missed immediate wake.
            getLogger().error("thread answer enqueue", error);
          });
        }
        return { ok: true as const };
      }),
      markRead: authed.threads.markRead.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        const unreadAfterSeq = await markThreadRead(deps.prisma, context.actor, target);
        await deps.prisma.$executeRaw`
          UPDATE thread_snoozes SET
            "suppressCompletedThrough" = GREATEST("suppressCompletedThrough", LEAST("until", clock_timestamp())),
            "until" = NULL
          WHERE "threadId" = ${target.threadId} AND "userId" = ${context.actor.userId}
            AND "until" <= clock_timestamp()`;
        return { ok: true as const, unreadAfterSeq };
      }),
      markUnread: authed.threads.markUnread.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (input.messageId) {
          await markThreadUnreadFrom(deps.prisma, context.actor, target, input.messageId);
        } else {
          await setThreadUnreadState(deps.prisma, context.actor, target, true);
        }
        return { ok: true as const };
      }),
      snooze: authed.threads.snooze.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        const until = new Date(input.until);
        if (!Number.isFinite(until.getTime()) || until.getTime() <= Date.now()) {
          throw new ORPCError("BAD_REQUEST", { message: "Snooze time must be in the future" });
        }
        await deps.prisma.$executeRaw`
          INSERT INTO thread_snoozes ("threadId", "userId", "until", "suppressCompletedThrough")
          VALUES (${target.threadId}, ${context.actor.userId}, ${until}, clock_timestamp())
          ON CONFLICT ("threadId", "userId") DO UPDATE SET
            "until" = EXCLUDED."until",
            "suppressCompletedThrough" = GREATEST(thread_snoozes."suppressCompletedThrough", clock_timestamp())`;
        return { ok: true as const };
      }),
      unsnooze: authed.threads.unsnooze.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        await deps.prisma.$executeRaw`
          UPDATE thread_snoozes SET
            "suppressCompletedThrough" = GREATEST("suppressCompletedThrough", LEAST("until", clock_timestamp())),
            "until" = NULL
          WHERE "threadId" = ${target.threadId} AND "userId" = ${context.actor.userId}
            AND "until" IS NOT NULL`;
        return { ok: true as const };
      }),
    },
    externalConversations: {
      updatePolicy: authed.externalConversations.updatePolicy.handler(
        async ({ context, input }) => {
          requireWorkspaceAdmin(context.actor);
          const { externalConversationId, ...policy } = input;
          return createExternalConversationRepos(deps.prisma).updatePolicy(
            context.actor,
            externalConversationId,
            policy,
          );
        },
      ),
    },
  };
}
