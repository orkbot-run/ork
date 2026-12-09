// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited behavior remains Apache-2.0; Space work admission guards are Ork additions.

import { runContinueJob } from "@orkbot/adapter-kit";
import { MessageBlock } from "@orkbot/contracts";
import {
  BOT_MESSAGE_MAX_LENGTH,
  botMessageContext,
  botMessageHopExhausted,
  nextBotMessageHop,
  renderBotGroupDirectory,
  renderGroupMembersContext,
  resolveBotAddress,
} from "@orkbot/core";
import type { PrismaClient } from "@orkbot/db";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  IsolationError,
  lockOwnedGroup,
  lockSpaceForWork,
  RUN_READER_VERSION,
  RunHistoryWriteError,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  touchGroupUpdatedAt,
} from "@orkbot/db";
import { getLogger } from "@orkbot/logging";
import type { BotFileSource } from "./bot-message-files.js";
import { BotFileTransferError, botFilePaths, prepareBotFiles } from "./bot-message-files.js";
import type { ExecutorDeps } from "./executor-deps.js";
import { runLeaseFor } from "./run-messages.js";

export async function handoffToGroupBot(
  deps: Pick<ExecutorDeps, "prisma" | "events" | "jobs" | "runLease"> &
    Partial<Pick<ExecutorDeps, "sandbox" | "artifacts" | "maxUploadSizeBytes">>,
  run: {
    id: string;
    spaceId: string;
    threadId: string;
    botId: string;
    userId: string;
    sharedWorkspace?: boolean;
  },
  groupId: string,
  input: {
    bot_id?: string;
    confirm_name?: string;
    message: string;
    deliveryKey?: string;
    files?: string[];
  },
  options?: { fileSource?: BotFileSource },
) {
  let filePaths: string[];
  try {
    filePaths = botFilePaths(input.files);
  } catch (error) {
    return { error: (error as BotFileTransferError).message } as const;
  }
  const text = input.message.trim();
  if (!text || text.length > BOT_MESSAGE_MAX_LENGTH) {
    return { error: `message must contain 1 to ${BOT_MESSAGE_MAX_LENGTH} characters` } as const;
  }
  let prepared: Awaited<ReturnType<typeof prepareBotFiles>>;
  let preparedTarget: string | undefined;
  if (filePaths.length) {
    try {
      const group = await deps.prisma.chatGroup.findFirst({
        where: {
          id: groupId,
          spaceId: run.spaceId,
          ...(run.sharedWorkspace ? {} : { userId: run.userId }),
          archivedAt: null,
        },
        include: {
          thread: { select: { id: true } },
          members: {
            where: { bot: { archivedAt: null } },
            include: { bot: { select: { id: true, name: true, computerId: true } } },
          },
        },
      });
      const source = await deps.prisma.run.findFirst({
        where: {
          id: run.id,
          spaceId: run.spaceId,
          ...(run.sharedWorkspace ? {} : { userId: run.userId }),
          botId: run.botId,
          threadId: run.threadId,
          status: "running",
        },
        select: { thread: { select: { groupId: true } } },
      });
      if (!source || !group?.thread || !group.members.some((member) => member.bot.id === run.botId))
        return { error: "group is no longer available" } as const;
      if (source.thread.groupId && source.thread.groupId !== groupId)
        return { error: "group handoffs must stay in the current group" } as const;
      const target = resolveBotAddress(
        group.members.map((member) => member.bot),
        { botId: input.bot_id, name: input.confirm_name },
      );
      if (!target || target.id === run.botId)
        return { error: "handoff target is not another group member" } as const;
      preparedTarget = target.id;
      const deliveryKey = `group-handoff:${group.thread.id === run.threadId ? run.id : (input.deliveryKey ?? run.id)}`;
      const existing = await deps.prisma.message.findUnique({
        where: { threadId_clientNonce: { threadId: group.thread.id, clientNonce: deliveryKey } },
        select: { id: true },
      });
      if (!existing)
        prepared = await prepareBotFiles(
          deps,
          run,
          {
            botId: target.id,
            groupId,
            threadId: group.thread.id,
            computerId: target.computerId ?? null,
          },
          filePaths,
          deliveryKey,
          options?.fileSource,
        );
    } catch (error) {
      if (error instanceof BotFileTransferError) return { error: error.message } as const;
      throw error;
    }
  }
  let transactionKnownSettled = false;
  const committed = await deps.prisma
    .$transaction(async (tx) => {
      await lockSpaceForWork(tx, run.spaceId);
      try {
        await lockOwnedGroup(tx, run, groupId);
      } catch (error) {
        if (error instanceof IsolationError)
          return { error: "group is no longer available" } as const;
        throw error;
      }
      const group = await tx.chatGroup.findFirst({
        where: {
          id: groupId,
          spaceId: run.spaceId,
          ...(run.sharedWorkspace ? {} : { userId: run.userId }),
          archivedAt: null,
        },
        include: {
          thread: { select: { id: true } },
          members: {
            where: { bot: { archivedAt: null } },
            include: { bot: { select: { id: true, name: true } } },
            orderBy: { createdAt: "asc" },
          },
        },
      });
      if (!group?.thread) return { error: "group is no longer available" } as const;
      const targetThreadId = group.thread.id;
      // Match message_bot's lock order and serialize source cancellation/clearing with delivery.
      for (const threadId of [...new Set([run.threadId, targetThreadId])].sort()) {
        await tx.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR UPDATE`;
      }
      const activeSource = await tx.run.findFirst({
        where: {
          id: run.id,
          spaceId: run.spaceId,
          threadId: run.threadId,
          botId: run.botId,
          ...(run.sharedWorkspace ? {} : { userId: run.userId }),
          status: "running",
        },
        select: {
          id: true,
          thread: { select: { groupId: true } },
          sourceMessage: { select: { blocks: true } },
        },
      });
      if (!activeSource) return { error: "source run is no longer active" } as const;
      const inGroup = targetThreadId === run.threadId;
      if (!inGroup && activeSource.thread.groupId) {
        return { error: "group handoffs must stay in the current group" } as const;
      }
      if (!group.members.some((member) => member.bot.id === run.botId)) {
        return { error: "source bot is no longer a group member" } as const;
      }

      // A group stage has one owner; an outside turn can send several independent tasks.
      const deliveryKey = `group-handoff:${inGroup ? run.id : (input.deliveryKey ?? run.id)}`;
      const existing = await tx.message.findUnique({
        where: { threadId_clientNonce: { threadId: targetThreadId, clientNonce: deliveryKey } },
        select: {
          id: true,
          sourceRuns: {
            orderBy: { createdAt: "asc" },
            take: 1,
            select: { id: true, botId: true },
          },
        },
      });
      if (existing) {
        const nextRun = existing.sourceRuns[0];
        const event = await tx.event.findFirst({
          where: {
            threadId: targetThreadId,
            type: "group.handoff",
            payload: { path: ["messageId"], equals: existing.id },
          },
          orderBy: { seq: "desc" },
          select: { seq: true },
        });
        if (!nextRun || !event) return { error: "recorded handoff is incomplete" } as const;
        return {
          ok: true,
          botId: nextRun.botId,
          runId: nextRun.id,
          eventSeq: event.seq,
          threadId: targetThreadId,
          inGroup,
          groupName: group.name,
        } as const;
      }

      const target = resolveBotAddress(
        group.members.map((member) => member.bot),
        {
          botId: input.bot_id,
          name: input.confirm_name,
        },
      );
      if (!target) return { error: "handoff target is not a group member" } as const;
      const targetId = target.id;
      if (preparedTarget && targetId !== preparedTarget)
        throw new BotFileTransferError("File recipient changed during delivery");
      if (targetId === run.botId) return { error: "cannot hand off to yourself" } as const;

      let sourceBlocks: MessageBlock[] = [];
      if (activeSource.sourceMessage) {
        const parsedSource = MessageBlock.array().safeParse(activeSource.sourceMessage.blocks);
        if (!parsedSource.success) {
          return { error: "cannot verify the group handoff chain" } as const;
        }
        sourceBlocks = parsedSource.data;
      }
      const sourceHandoff = sourceBlocks.find(
        (block): block is Extract<MessageBlock, { kind: "handoff" }> => block.kind === "handoff",
      );
      if (sourceHandoff?.fromBotId === targetId) {
        return {
          error:
            "do not hand this stage back to its sender; post the result in the shared thread instead",
        } as const;
      }
      const hop = nextBotMessageHop(sourceHandoff?.hop ?? botMessageContext(sourceBlocks)?.hop);
      if (botMessageHopExhausted(hop)) {
        return {
          error:
            "group handoff limit reached for this chain; finish the current stage in the shared thread instead",
        } as const;
      }

      const handoffBlock: MessageBlock = {
        kind: "handoff",
        fromBotId: run.botId,
        toBotId: targetId,
        text,
        hop,
        ...(prepared?.workspaceFiles ? { workspaceFiles: prepared.workspaceFiles } : {}),
      };
      const fileBlocks = (await prepared?.commit(tx)) ?? [];
      const message = await createThreadMessageInTransaction(tx, {
        threadId: targetThreadId,
        role: "bot",
        blocks: [handoffBlock, ...fileBlocks],
        botId: run.botId,
        runId: inGroup ? run.id : undefined,
        clientNonce: deliveryKey,
        lease: inGroup ? runLeaseFor(deps, run.id) : undefined,
      });
      const task = await tx.task.create({
        data: {
          spaceId: run.spaceId,
          botId: targetId,
          threadId: targetThreadId,
          userId: run.userId,
          prompt: text,
          status: "queued",
        },
      });
      const nextRun = await tx.run.create({
        data: {
          spaceId: run.spaceId,
          botId: targetId,
          threadId: targetThreadId,
          taskId: task.id,
          userId: run.userId,
          status: "queued",
          trigger: "follow_up",
          ...(filePaths.length ? { requiredReaderVersion: RUN_READER_VERSION } : {}),
          sourceMessageId: message.id,
        },
      });
      if (filePaths.length) {
        await appendEventInTransaction(tx, {
          spaceId: run.spaceId,
          threadId: targetThreadId,
          botId: run.botId,
          type: "thread.message.created",
          runId: inGroup ? run.id : undefined,
          lease: inGroup ? runLeaseFor(deps, run.id) : undefined,
          payload: {
            messageId: message.id,
            seq: message.seq,
            role: "bot",
            blocks: [handoffBlock, ...fileBlocks],
          },
        });
      }
      const event = await appendEventInTransaction(tx, {
        spaceId: run.spaceId,
        threadId: targetThreadId,
        botId: run.botId,
        type: "group.handoff",
        runId: inGroup ? run.id : undefined,
        lease: inGroup ? runLeaseFor(deps, run.id) : undefined,
        payload: {
          messageId: message.id,
          fromBotId: run.botId,
          toBotId: targetId,
          text,
        },
      });
      await touchGroupUpdatedAt(tx, groupId);
      return {
        ok: true,
        botId: targetId,
        runId: nextRun.id,
        eventSeq: event.seq,
        threadId: targetThreadId,
        inGroup,
        groupName: group.name,
      } as const;
    }, THREAD_LOCK_TRANSACTION_OPTIONS)
    .then((result) => {
      transactionKnownSettled = true;
      return result;
    })
    .catch((error: unknown) => {
      if (error instanceof RunHistoryWriteError) transactionKnownSettled = true;
      if (error instanceof BotFileTransferError) {
        transactionKnownSettled = true;
        return { error: error.message } as const;
      }
      throw error;
    })
    .finally(() => prepared?.cleanup(transactionKnownSettled));
  if ("error" in committed) return committed;
  await deps.events.notify(committed.threadId, committed.eventSeq).catch((error) => {
    getLogger().error("group handoff realtime notification", error);
  });
  await deps.jobs.enqueue(runContinueJob(committed.runId)).catch((error) => {
    // The queued run is durable and the job reconciler will repair a missed immediate wake.
    getLogger().error("group handoff enqueue", error);
  });
  return {
    ok: true,
    botId: committed.botId,
    runId: committed.runId,
    groupId,
    groupName: committed.groupName,
    note: committed.inGroup
      ? "Handoff recorded. End this turn without narrating it; the next bot owns the next stage."
      : "Handoff recorded in the selected group. The next bot will reply there. Continue any independent work.",
  };
}

export async function loadGroupContext(
  prisma: PrismaClient,
  groupId: string,
  self: { id: string; name: string },
): Promise<string | undefined> {
  const group = await prisma.chatGroup.findUnique({
    where: { id: groupId },
    include: {
      members: {
        where: { bot: { archivedAt: null } },
        include: {
          bot: { select: { id: true, name: true, description: true } },
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!group) return undefined;
  return renderGroupMembersContext(
    group.name,
    group.members.map((member) => member.bot),
    self,
  );
}

/** Only the current bot's active groups in the same owner/space are discoverable. */
export async function loadBotGroupDirectory(
  prisma: PrismaClient,
  actor: { botId: string; userId: string; spaceId: string; sharedWorkspace?: boolean },
  options?: { currentGroupId: string | null; canPost: boolean },
): Promise<string | undefined> {
  const groups = await prisma.chatGroup.findMany({
    where: {
      ...(actor.sharedWorkspace ? {} : { userId: actor.userId }),
      spaceId: actor.spaceId,
      archivedAt: null,
      ...(options?.currentGroupId ? { id: { not: options.currentGroupId } } : {}),
      members: { some: { botId: actor.botId, bot: { archivedAt: null } } },
      thread: { isNot: null },
    },
    select: {
      id: true,
      name: true,
      members: {
        where: { bot: { archivedAt: null } },
        select: { bot: { select: { id: true, name: true } } },
        orderBy: { createdAt: "asc" },
      },
    },
    orderBy: { createdAt: "asc" },
    take: 40,
  });
  return renderBotGroupDirectory(
    groups.map((group) => ({
      id: group.id,
      name: group.name,
      members: group.members.map((member) => member.bot),
    })),
    options,
  );
}
