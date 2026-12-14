// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0

import { MEMORY_REVISION_CONFLICT_ERROR } from "@orkbot/adapter-kit";
import {
  buildAgentMemoryPrompt,
  isScratchpadStatus,
  listScratchpadItems,
  mapScratchpadItem,
  readAgentMemory,
} from "@orkbot/adapters";
import { isDeletableMemoryDocument } from "@orkbot/contracts";
import { findSpaceMemoryConfig, IsolationError, workspaceOwnerWhere } from "@orkbot/db";
import { ORPCError } from "@orpc/server";
import type { RouterContext } from "#modules/platform/routes/context";
import { requireWorkspaceAdmin } from "#modules/platform/routes/shared";
import {
  disconnectMemoryProvider,
  persistMemoryProviderConfig,
  serializeSpaceMemoryConfig,
  updateMemoryProviderDefaultScope,
} from "../memory-provider-config.js";

export function memoryRoutes(ctx: RouterContext) {
  const { deps, repos, taughtSkills, agentSkills, authed } = ctx;
  return {
    memory: {
      list: authed.memory.list.handler(async ({ context, input }) => {
        const docs = await deps.prisma.memoryDocument.findMany({
          where: {
            ...workspaceOwnerWhere(context.actor),
            ...(input.botId ? { botId: input.botId } : {}),
            ...(input.scope ? { scope: input.scope } : {}),
          },
        });
        return docs.map((doc) => ({
          id: doc.id,
          scope: doc.scope as "bot" | "user",
          botId: doc.botId,
          path: doc.path,
          content: doc.content,
          revision: doc.revision,
          updatedAt: doc.updatedAt.toISOString(),
        }));
      }),
      budget: authed.memory.budget.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        // Read through the store a run uses, so the numbers match what the bot receives.
        const documents = await readAgentMemory(deps.memory, input.botId, {
          operationId: "mem",
          traceId: "mem",
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
          ...(context.actor.sharedWorkspace ? { sharedWorkspace: true } : {}),
          botId: input.botId,
          signal: context.signal ?? new AbortController().signal,
        });
        return buildAgentMemoryPrompt(documents).plan;
      }),
      update: authed.memory.update.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        const doc = await deps.prisma.memoryDocument.findFirst({
          where: {
            id: input.documentId,
            ...workspaceOwnerWhere(context.actor),
          },
        });
        if (!doc) throw new IsolationError();
        const updated = await deps.memory
          .commit(
            {
              scope: doc.scope as "bot" | "user",
              botId: doc.botId ?? undefined,
              path: doc.path,
              content: input.content,
              expectedRevision: input.expectedRevision,
            },
            {
              operationId: "mem",
              traceId: "mem",
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              ...(context.actor.sharedWorkspace ? { sharedWorkspace: true } : {}),
              signal: new AbortController().signal,
            },
          )
          .catch((error: unknown) => {
            if (error instanceof Error && error.message === MEMORY_REVISION_CONFLICT_ERROR) {
              throw new ORPCError("CONFLICT", { message: error.message });
            }
            throw error;
          });
        return {
          id: updated.id,
          scope: doc.scope as "bot" | "user",
          botId: doc.botId,
          path: updated.path,
          content: updated.content,
          revision: updated.revision,
          updatedAt: new Date().toISOString(),
        };
      }),
      remove: authed.memory.remove.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        const doc = await deps.prisma.memoryDocument.findFirst({
          where: {
            id: input.documentId,
            ...workspaceOwnerWhere(context.actor),
          },
        });
        if (!doc) throw new IsolationError();
        if (!isDeletableMemoryDocument(doc.path)) {
          throw new ORPCError("BAD_REQUEST", {
            message: `${doc.path} cannot be deleted; edit its content instead.`,
          });
        }
        await deps.memory.remove(
          {
            id: doc.id,
            scope: doc.scope as "bot" | "user",
            botId: doc.botId ?? undefined,
            path: doc.path,
          },
          {
            operationId: "mem",
            traceId: "mem",
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
            ...(context.actor.sharedWorkspace ? { sharedWorkspace: true } : {}),
            signal: new AbortController().signal,
          },
        );
        return { ok: true as const };
      }),
      exportMarkdown: authed.memory.exportMarkdown.handler(async ({ context, input }) => {
        const docs = await deps.prisma.memoryDocument.findMany({
          where: {
            ...workspaceOwnerWhere(context.actor),
            ...(input.botId ? { botId: input.botId } : {}),
          },
        });
        return docs.map((d) => `# ${d.path}\n\n${d.content}`).join("\n\n");
      }),
      providerConfig: authed.memory.providerConfig.handler(async ({ context }) => {
        const config = await findSpaceMemoryConfig(deps.prisma, context.actor.spaceId);
        return config ? serializeSpaceMemoryConfig(config) : null;
      }),
      connectProvider: authed.memory.connectProvider.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return persistMemoryProviderConfig(deps, context.actor, input);
      }),
      setDefaultScope: authed.memory.setDefaultScope.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return updateMemoryProviderDefaultScope(deps, context.actor, input.defaultMemoryScope);
      }),
      disconnectProvider: authed.memory.disconnectProvider.handler(async ({ context }) => {
        requireWorkspaceAdmin(context.actor);
        return disconnectMemoryProvider(deps, context.actor);
      }),
    },
    scratchpad: {
      list: authed.scratchpad.list.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        return listScratchpadItems(
          { prisma: deps.prisma },
          {
            spaceId: context.actor.spaceId,
            botId: input.botId,
            status: input.status,
            includeDone: input.includeDone ?? false,
          },
        );
      }),
      create: authed.scratchpad.create.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        const row = await deps.prisma.scratchpadItem.create({
          data: {
            spaceId: context.actor.spaceId,
            botId: input.botId,
            userId: context.actor.userId,
            title: input.title.trim(),
            status: input.status,
            notes: input.notes.trim(),
          },
        });
        return mapScratchpadItem(row);
      }),
      update: authed.scratchpad.update.handler(async ({ context, input }) => {
        const existing = await deps.prisma.scratchpadItem.findFirst({
          where: {
            id: input.itemId,
            ...workspaceOwnerWhere(context.actor),
          },
        });
        if (!existing) throw new IsolationError();
        if (input.status !== undefined && !isScratchpadStatus(input.status)) {
          throw new ORPCError("BAD_REQUEST", { message: "Invalid scratchpad status." });
        }
        const row = await deps.prisma.scratchpadItem.update({
          where: { id: existing.id },
          data: {
            ...(input.title !== undefined ? { title: input.title.trim() } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.notes !== undefined ? { notes: input.notes.trim() } : {}),
          },
        });
        return mapScratchpadItem(row);
      }),
      remove: authed.scratchpad.remove.handler(async ({ context, input }) => {
        const existing = await deps.prisma.scratchpadItem.findFirst({
          where: {
            id: input.itemId,
            ...workspaceOwnerWhere(context.actor),
          },
        });
        if (!existing) throw new IsolationError();
        await deps.prisma.scratchpadItem.delete({ where: { id: existing.id } });
        return { ok: true as const };
      }),
    },
    skills: {
      list: authed.skills.list.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        return taughtSkills.list(context.actor, input.botId);
      }),
      get: authed.skills.get.handler(async ({ context, input }) =>
        taughtSkills.get(context.actor, input.skillId),
      ),
      start: authed.skills.start.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        await repos.getBot(context.actor, input.botId);
        return taughtSkills.start(context.actor, input.botId, input.goal);
      }),
      appendEvent: authed.skills.appendEvent.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return taughtSkills.appendEvent(context.actor, input.skillId, input.event);
      }),
      snapshot: authed.skills.snapshot.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return taughtSkills.snapshot(context.actor, input.skillId);
      }),
      stop: authed.skills.stop.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return taughtSkills.stop(context.actor, input.skillId);
      }),
      updateDraft: authed.skills.updateDraft.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return taughtSkills.updateDraft(context.actor, input.skillId, {
          name: input.name,
          playbook: input.playbook,
        });
      }),
      save: authed.skills.save.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return taughtSkills.save(context.actor, input.skillId, input.name);
      }),
      testRun: authed.skills.testRun.handler(async ({ context, input }) =>
        taughtSkills.testRun(context.actor, input.skillId, input.prompt),
      ),
      remove: authed.skills.remove.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return taughtSkills.remove(context.actor, input.skillId);
      }),
    },
    agentSkills: {
      list: authed.agentSkills.list.handler(async ({ context }) => agentSkills.list(context.actor)),
      get: authed.agentSkills.get.handler(async ({ context, input }) =>
        agentSkills.get(context.actor, input),
      ),
      create: authed.agentSkills.create.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return agentSkills.create(context.actor, input);
      }),
      update: authed.agentSkills.update.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return agentSkills.update(context.actor, input);
      }),
      remove: authed.agentSkills.remove.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return agentSkills.remove(context.actor, input.skillId);
      }),
    },
  };
}
