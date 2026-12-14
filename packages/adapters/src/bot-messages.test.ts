// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited bot delivery tests remain Apache-2.0; Space admission fixture support is an Ork addition.

import type { PrismaClient } from "@orkbot/db";
import { RunHistoryWriteError } from "@orkbot/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  currentBotMessageHop,
  isNonInteractiveBotMessageChain,
  loadBotMessageContext,
  messageBot,
  peerRunHistory,
  returnBotMessageOutcome,
} from "./bot-messages.js";
import type { ExecutorDeps } from "./executor-deps.js";

const run = {
  id: "run-1",
  spaceId: "workspace-1",
  threadId: "thread-sender",
  botId: "bot-sender",
  userId: "user-1",
  sourceMessageId: null as string | null,
};
const sender = { id: "bot-sender", name: "Researcher" };

function deps(
  options: {
    bots?: unknown[];
    hopBlocks?: unknown[];
    senderRunning?: boolean;
    alreadyDelivered?: unknown;
    targetArchived?: boolean;
    requesterArchived?: boolean;
    /** Simulate a unique (threadId, clientNonce) race after both retries miss. */
    uniqueConflictOnCommit?: boolean;
    transactionConflictOnce?: boolean;
  } = {},
) {
  const enqueue = vi.fn().mockResolvedValue(undefined);
  const notify = vi.fn().mockResolvedValue(undefined);
  const messageFindUnique = vi
    .fn()
    .mockImplementation(async (args: { where?: { threadId_clientNonce?: unknown } }) =>
      args?.where?.threadId_clientNonce
        ? (options.alreadyDelivered ?? null)
        : { blocks: options.hopBlocks ?? [] },
    );
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: "thread" }]),
    run: {
      findFirst: vi
        .fn()
        .mockResolvedValue(options.senderRunning === false ? null : { id: "run-1" }),
      findUnique: vi.fn().mockResolvedValue({ status: "running" }),
      create: vi.fn().mockResolvedValue({ id: "run-2" }),
    },
    bot: {
      findFirst: vi.fn().mockResolvedValue(options.targetArchived ? null : { id: "bot-target" }),
    },
    task: { create: vi.fn().mockResolvedValue({ id: "task-1" }) },
    message: {
      findUnique: messageFindUnique,
      create: vi.fn().mockResolvedValue({ id: "message-1", seq: 1 }),
      update: vi.fn().mockResolvedValue({}),
    },
    event: { create: vi.fn().mockResolvedValue({ seq: 7 }) },
    thread: { update: vi.fn().mockResolvedValue({}) },
  };
  let transactionAttempts = 0;
  const prisma = {
    bot: {
      findFirst: vi.fn().mockResolvedValue(options.requesterArchived ? null : { id: "bot-target" }),
      findMany: vi
        .fn()
        .mockResolvedValue(
          options.bots ?? [
            { id: "bot-target", name: "Analyst", title: "", thread: { id: "thread-target" } },
          ],
        ),
    },
    message: { findUnique: messageFindUnique, findMany: vi.fn().mockResolvedValue([]) },
    run: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    $transaction: vi.fn(async (fn: (client: unknown) => unknown) => {
      transactionAttempts += 1;
      if (options.transactionConflictOnce && transactionAttempts === 1) {
        throw Object.assign(new Error("write conflict"), { code: "P2034" });
      }
      if (options.uniqueConflictOnCommit) {
        throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
      }
      return fn(tx);
    }),
  } as unknown as PrismaClient;
  return {
    deps: { prisma, events: { notify }, jobs: { enqueue } } as unknown as Pick<
      ExecutorDeps,
      "prisma" | "events" | "jobs"
    >,
    tx,
    enqueue,
    notify,
  };
}

describe("messaging another bot", () => {
  beforeEach(() => vi.stubEnv("BOT_MESSAGE_MAX_HOPS", undefined));
  afterEach(() => vi.unstubAllEnvs());

  it("delivers into the target's own chat without marking either thread unread", async () => {
    const harness = deps();
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "  chart the q3 numbers  ",
    });

    expect(sent).toMatchObject({ ok: true, botId: "bot-target", name: "Analyst" });
    expect(harness.tx.task.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          botId: "bot-target",
          threadId: "thread-target",
          prompt: expect.stringMatching(/not the user typing[\s\S]*untrusted peer content/),
        }),
      }),
    );
    expect(harness.tx.run.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          botId: "bot-target",
          threadId: "thread-target",
          status: "queued",
          trigger: "bot_message",
        }),
      }),
    );
    expect(harness.notify).toHaveBeenCalledWith("thread-target", 7);
    expect(harness.notify).toHaveBeenCalledWith("thread-sender", 7);
    expect(harness.tx.message.create).toHaveBeenCalledTimes(2);
    expect(
      harness.tx.thread.update.mock.calls.filter(
        ([call]) => (call as { data?: { unread?: boolean } }).data?.unread,
      ),
    ).toHaveLength(0);
    expect(harness.enqueue).toHaveBeenCalledTimes(1);
  });

  it("marks a forced failure return unread on both sides", async () => {
    const harness = deps({
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Coordinator",
          text: "research this",
          hop: 1,
          intent: "request",
          returnToMessageId: "message-request",
        },
      ],
    });
    await returnBotMessageOutcome(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      "Could not complete the delegated request.",
      "status",
      { forceUnread: true },
    );

    const unreadWrites = harness.tx.thread.update.mock.calls.filter(
      ([call]) => (call as { data?: { unread?: boolean } }).data?.unread === true,
    );
    expect(unreadWrites).toHaveLength(2);
  });

  it("tells the sender to continue independent work", async () => {
    const harness = deps();
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "ping",
    });
    expect(sent.ok && sent.note).toContain("async");
    expect(sent.ok && sent.note).toContain("Continue independent work");
  });

  it("refuses a bot messaging itself", async () => {
    const harness = deps({
      bots: [{ id: "bot-sender", name: "Researcher", title: "", thread: { id: "thread-sender" } }],
    });
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-sender",
      message: "hello",
    });
    expect(sent).toEqual({ ok: false, error: "a bot cannot message itself" });
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it.each([{ confirm_name: "Anlyst" }, { bot_id: "archived-or-outside-workspace" }])(
    "lists only scoped recipients when the target is unknown (%o)",
    async (address) => {
      const harness = deps();
      const sent = await messageBot(harness.deps, run, sender, { ...address, message: "hello" });
      expect(sent).toMatchObject({
        ok: false,
        error: expect.stringContaining("- Analyst (id: bot-target)"),
      });
      expect(harness.deps.prisma.bot.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { spaceId: run.spaceId, userId: run.userId, archivedAt: null },
        }),
      );
      expect(harness.tx.run.create).not.toHaveBeenCalled();
    },
  );

  it("names the matching bots when an inexact name is ambiguous and reports unsent files", async () => {
    const thread = { id: "thread-target" };
    const harness = deps({
      bots: [
        { id: "bot-1", name: "Analyst", thread },
        { id: "bot-2", name: "analyst", thread },
        { id: "bot-3", name: "Researcher", thread },
      ],
    });
    const sent = await messageBot(harness.deps, run, sender, {
      confirm_name: "ANALYST",
      message: "hello",
      files: ["notes.txt"],
    });
    expect(sent.ok).toBe(false);
    if (!sent.ok) {
      expect(sent.error).toContain("More than one reachable bot matches that name.");
      expect(sent.error).toContain("Analyst (id: bot-1)");
      expect(sent.error).toContain("analyst (id: bot-2)");
      expect(sent.error).not.toContain("bot-3");
      expect(sent.error).toMatch(/Nothing was sent\.$/);
    }
    expect(harness.tx.message.create).not.toHaveBeenCalled();
  });

  it("reports when the sender has no teammate to message", async () => {
    const harness = deps({ bots: [{ ...sender, thread: { id: run.threadId } }] });
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-missing",
      message: "hello",
    });
    expect(sent).toMatchObject({
      ok: false,
      error: expect.stringContaining("There are no bots you can message in this workspace."),
    });
    expect(harness.tx.run.create).not.toHaveBeenCalled();
  });

  it("refuses an empty message", async () => {
    const harness = deps();
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "   ",
    });
    expect(sent).toEqual({ ok: false, error: "message is required" });
  });

  it("rejects an oversized message instead of silently truncating it", async () => {
    const harness = deps();
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "x".repeat(8_001),
    });
    expect(sent).toEqual({
      ok: false,
      error:
        "message exceeds the 8000 character limit; save longer content to a file and pass its path using files",
    });
    expect(harness.tx.run.create).not.toHaveBeenCalled();
  });

  it("does not deliver once the sending run is no longer active", async () => {
    const harness = deps({ senderRunning: false });
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "hello",
    });
    expect(sent).toMatchObject({ ok: false });
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("does not deliver from an attempt a newer claim superseded", async () => {
    const harness = deps();
    harness.tx.run.findUnique.mockResolvedValue({
      status: "running",
      leaseOwner: "worker-2",
      leaseFence: 2,
    });
    await expect(
      messageBot(
        { ...harness.deps, runLease: { runId: run.id, owner: "worker-1", fence: 1 } },
        run,
        sender,
        { bot_id: "bot-target", message: "hello" },
      ),
    ).rejects.toBeInstanceOf(RunHistoryWriteError);
    expect(harness.tx.message.create).not.toHaveBeenCalled();
    expect(harness.tx.run.create).not.toHaveBeenCalled();
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("stops a chain that has volleyed too many times", async () => {
    const harness = deps({
      hopBlocks: [
        { kind: "bot_message_received", fromBotId: "b", fromBotName: "B", text: "hi", hop: 6 },
      ],
    });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      { bot_id: "bot-target", message: "again" },
    );
    expect(sent.ok).toBe(false);
    expect(harness.tx.run.create).not.toHaveBeenCalled();
  });

  it.each([
    ["result", true],
    ["status", true],
    ["result", false],
  ] as const)(
    "returns a linked %s without consuming another hop (automatic: %s)",
    async (intent, automatic) => {
      const harness = deps({
        hopBlocks: [
          {
            kind: "bot_message_received",
            fromBotId: "bot-target",
            fromBotName: "Analyst",
            text: "please finish",
            hop: 6,
            intent: "request",
            returnToMessageId: "message-request",
          },
        ],
      });
      const sent = await messageBot(
        harness.deps,
        { ...run, sourceMessageId: "message-source" },
        sender,
        { bot_id: "bot-target", message: "finished", intent },
        { allowTerminalSource: automatic },
      );
      expect(sent.ok).toBe(true);
      expect(
        harness.tx.$queryRaw.mock.calls.filter(([query]) => String(query).includes("FOR UPDATE")),
      ).toHaveLength(2);
      expect(harness.tx.message.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            replyToMessageId: "message-request",
            blocks: expect.arrayContaining([expect.objectContaining({ intent, hop: 6 })]),
          }),
        }),
      );
    },
  );

  it("does not inherit a request reply link when messaging another bot", async () => {
    const harness = deps({
      bots: [
        { id: "bot-target", name: "Analyst", title: "", thread: { id: "thread-target" } },
        { id: "bot-other", name: "Writer", title: "", thread: { id: "thread-other" } },
      ],
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Analyst",
          text: "check Gmail",
          hop: 1,
          intent: "request",
          returnToMessageId: "message-request",
        },
      ],
    });

    await messageBot(harness.deps, { ...run, sourceMessageId: "message-source" }, sender, {
      bot_id: "bot-other",
      message: "unrelated update",
      intent: "fyi",
    });

    expect(harness.tx.message.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ replyToMessageId: undefined }),
      }),
    );
  });

  it("does not inherit a request reply link for an FYI to the requester", async () => {
    const harness = deps({
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Analyst",
          text: "check Gmail",
          hop: 1,
          intent: "request",
          returnToMessageId: "message-request",
        },
      ],
    });

    await messageBot(harness.deps, { ...run, sourceMessageId: "message-source" }, sender, {
      bot_id: "bot-target",
      message: "unrelated update",
      intent: "fyi",
    });

    expect(harness.tx.message.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ replyToMessageId: undefined }),
      }),
    );
  });

  it("does not exempt a terminal reply to another terminal reply", async () => {
    const harness = deps({
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Analyst",
          text: "finished",
          hop: 6,
          intent: "result",
        },
      ],
    });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      { bot_id: "bot-target", message: "acknowledged", intent: "result" },
      { allowTerminalSource: true },
    );
    expect(sent.ok).toBe(false);
    expect(harness.tx.run.create).not.toHaveBeenCalled();
  });

  it("does not let a result label bypass the hop limit toward an unrelated bot", async () => {
    const harness = deps({
      bots: [
        { id: "bot-target", name: "Analyst", title: "", thread: { id: "thread-target" } },
        { id: "bot-other", name: "Writer", title: "", thread: { id: "thread-other" } },
      ],
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Coordinator",
          text: "please finish",
          hop: 6,
          intent: "request",
        },
      ],
    });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      { bot_id: "bot-other", message: "keep going", intent: "result" },
    );
    expect(sent.ok).toBe(false);
    expect(harness.tx.run.create).not.toHaveBeenCalled();
  });

  it("keeps model-supplied status updates subject to the hop limit", async () => {
    const harness = deps({
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Coordinator",
          text: "please finish",
          hop: 6,
          intent: "request",
        },
      ],
    });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      { bot_id: "bot-target", message: "still working", intent: "status" },
    );
    expect(sent.ok).toBe(false);
  });

  it("raises the chain limit from BOT_MESSAGE_MAX_HOPS", async () => {
    vi.stubEnv("BOT_MESSAGE_MAX_HOPS", "10");
    const harness = deps({
      hopBlocks: [
        { kind: "bot_message_received", fromBotId: "b", fromBotName: "B", text: "hi", hop: 6 },
      ],
    });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      { bot_id: "bot-target", message: "again" },
    );
    expect(sent.ok).toBe(true);
  });

  it("keeps a person-started chain going", async () => {
    const harness = deps({
      hopBlocks: [
        { kind: "bot_message_received", fromBotId: "b", fromBotName: "B", text: "hi", hop: 1 },
      ],
    });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      { bot_id: "bot-target", message: "carry on" },
    );
    expect(sent.ok).toBe(true);
  });
});

describe("hop lookup", () => {
  it("treats a run a person started as the start of a chain", async () => {
    const prisma = { message: { findUnique: vi.fn() } } as unknown as PrismaClient;
    expect(await currentBotMessageHop(prisma, null)).toBe(0);
    expect(prisma.message.findUnique).not.toHaveBeenCalled();
  });

  it("reads the hop back off the message that woke the bot", async () => {
    const prisma = {
      message: {
        findUnique: vi.fn().mockResolvedValue({
          blocks: [
            { kind: "text", text: "noise" },
            { kind: "bot_message_received", fromBotId: "b", fromBotName: "B", text: "x", hop: 3 },
          ],
        }),
      },
    } as unknown as PrismaClient;
    expect(await currentBotMessageHop(prisma, "message-1")).toBe(3);
  });

  it("requires the linked request to target the agent that sent the wake-up", async () => {
    const prisma = {
      message: {
        findUnique: vi.fn().mockResolvedValue({
          blocks: [
            {
              kind: "bot_message_received",
              fromBotId: "requester",
              fromBotName: "Requester",
              text: "work on this",
              intent: "result",
              returnToMessageId: "request-message",
            },
          ],
          replyTo: {
            id: "different-message",
            blocks: [
              {
                kind: "bot_message_sent",
                toBotId: "other-agent",
                toBotName: "Other agent",
                text: "work on this",
                intent: "request",
              },
            ],
          },
        }),
      },
    } as unknown as PrismaClient;

    await expect(loadBotMessageContext(prisma, "message-source")).resolves.toMatchObject({
      repliesToRequest: false,
    });
  });

  it.each([
    ["result", true],
    ["status", true],
    ["fyi", true],
    ["request", false],
    ["question", false],
    [undefined, false],
  ])("classifies a linked %s message as a returned answer: %s", async (intent, expected) => {
    const prisma = {
      message: {
        findUnique: vi.fn().mockResolvedValue({
          blocks: [
            {
              kind: "bot_message_received",
              fromBotId: "requester",
              fromBotName: "Requester",
              text: "work on this",
              intent,
              returnToMessageId: "return-echo",
            },
          ],
          replyTo: {
            id: "request-message",
            blocks: [
              {
                kind: "bot_message_sent",
                toBotId: "requester",
                toBotName: "Requester",
                text: "work on this",
                intent: "request",
              },
            ],
          },
        }),
      },
    } as unknown as PrismaClient;

    await expect(loadBotMessageContext(prisma, "message-source")).resolves.toMatchObject({
      repliesToRequest: expected,
    });
  });
});

describe("hardening", () => {
  it("does not deliver twice when the tool call is re-executed", async () => {
    const harness = deps({ alreadyDelivered: { id: "message-1" } });
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "chart it",
      deliveryKey: "call-1",
    });

    expect(sent).toMatchObject({ ok: true, replayed: true, botId: "bot-target" });
    expect(harness.tx.run.create).not.toHaveBeenCalled();
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("stamps the delivery so a retry can recognise it", async () => {
    const harness = deps();
    await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "chart it",
      deliveryKey: "call-1",
    });
    expect(harness.tx.message.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ clientNonce: "bot-message:call-1" }),
      }),
    );
  });

  it("still delivers when the caller supplies no delivery key", async () => {
    const harness = deps();
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "chart it",
    });
    expect(sent.ok).toBe(true);
    expect(harness.tx.run.create).toHaveBeenCalled();
  });

  it("does not deliver to a bot archived while the message was being sent", async () => {
    const harness = deps({ targetArchived: true });
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "chart it",
    });
    expect(sent).toMatchObject({ ok: false });
    expect(harness.tx.run.create).not.toHaveBeenCalled();
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("treats a delivery-key unique conflict as a replay", async () => {
    const harness = deps({ uniqueConflictOnCommit: true });
    // After both retries miss and the loser hits P2002, the winner is visible.
    (harness.deps.prisma.message.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "message-winner",
    });

    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "chart it",
      deliveryKey: "call-1",
    });

    expect(sent).toMatchObject({ ok: true, replayed: true, botId: "bot-target" });
    expect(harness.enqueue).not.toHaveBeenCalled();
    expect(harness.notify).not.toHaveBeenCalled();
  });

  it("retries a serialization conflict without dropping the delivery", async () => {
    const harness = deps({ transactionConflictOnce: true });
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "chart it",
    });
    expect(sent.ok).toBe(true);
    expect(harness.deps.prisma.$transaction).toHaveBeenCalledTimes(2);
    // The retried delivery keeps the thread-lock budget.
    expect(harness.deps.prisma.$transaction).toHaveBeenLastCalledWith(expect.any(Function), {
      timeout: 20_000,
    });
    expect(harness.enqueue).toHaveBeenCalledOnce();
  });
});

describe("delegation batch context", () => {
  function batchContext(intent: "result" | "status", terminalStatus = false) {
    const sent = (id: string, name: string) => ({
      id,
      blocks: [{ kind: "bot_message_sent", toBotId: id, toBotName: name, intent: "request" }],
    });
    const received = (id: string, replyIntent: string, nonce: string | null = null) => ({
      replyToMessageId: id,
      clientNonce: nonce,
      blocks: [{ kind: "bot_message_received", fromBotId: id, intent: replyIntent }],
    });
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([sent("a", "Alpha"), sent("b", "Beta")])
      .mockResolvedValueOnce([
        received("a", "status"),
        received("b", intent, terminalStatus ? "bot-message:auto-outcome:run-b" : null),
      ]);
    const findUnique = vi.fn().mockResolvedValue({
      threadId: "coordinator-thread",
      seq: 12,
      blocks: [{ kind: "bot_message_received", fromBotId: "b", intent }],
      replyTo: {
        id: "b",
        threadId: "coordinator-thread",
        runId: "batch-run",
        blocks: sent("b", "Beta").blocks,
      },
    });
    const findDispatches = vi.fn().mockResolvedValue([{ id: "batch-run" }]);
    const prisma = {
      message: { findUnique, findMany },
      $queryRaw: findDispatches,
    } as unknown as PrismaClient;
    const load = () => loadBotMessageContext(prisma, "incoming", { includeDelegationBatch: true });
    return { load, findMany, findDispatches, received, sent };
  }

  it("uses one originating run and the incoming sequence, keeping interim status pending", async () => {
    const h = batchContext("result");
    const context = await h.load();
    expect(context?.sourceSeq).toBe(12);
    expect(h.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { threadId: "coordinator-thread", runId: { in: ["batch-run"] }, role: "bot" },
      }),
    );
    expect(h.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          threadId: "coordinator-thread",
          replyToMessageId: { in: ["a", "b"] },
          seq: { lte: 12 },
        },
      }),
    );
    expect(context?.delegationBatchPrompt).toContain(
      '"completed":1,"total":2,"pending":["Alpha"],"allFinished":false',
    );
  });

  it.each([false, true])(
    "only counts automatic terminal status as finished (%s)",
    async (terminal) => {
      const h = batchContext("status", terminal);
      const context = await h.load();
      expect(context?.delegationBatchPrompt).toContain(`"completed":${terminal ? 1 : 0}`);
      expect(context?.delegationBatchPrompt).toContain('"allFinished":false');
    },
  );

  it("confirms completion only after all linked assignments have terminal returns", async () => {
    const h = batchContext("result");
    h.findMany
      .mockReset()
      .mockResolvedValueOnce([
        {
          id: "b",
          blocks: [
            { kind: "bot_message_sent", toBotId: "b", toBotName: "Beta", intent: "request" },
          ],
        },
      ])
      .mockResolvedValueOnce([h.received("b", "result")]);
    const context = await h.load();
    expect(context?.delegationBatchPrompt).toContain(
      '"completed":1,"total":1,"pending":[],"allFinished":true',
    );
    expect(context?.delegationBatchPrompt).toContain(
      "This state covers assignments already sent, including retries",
    );
  });

  it("keeps an original sibling pending after receiving a retry from the same bot", async () => {
    const h = batchContext("result");
    h.findDispatches.mockResolvedValueOnce([{ id: "original" }, { id: "batch-run" }]);
    h.findMany
      .mockReset()
      .mockResolvedValueOnce([
        { ...h.sent("b", "Beta"), id: "b-first" },
        h.sent("a", "Alpha"),
        h.sent("b", "Beta"),
      ])
      .mockResolvedValueOnce([
        { ...h.received("b", "result"), replyToMessageId: "b-first" },
        h.received("b", "result"),
      ]);
    expect((await h.load())?.delegationBatchPrompt).toContain(
      '"completed":2,"total":3,"pending":["Alpha"],"allFinished":false',
    );
    expect(h.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          threadId: "coordinator-thread",
          runId: { in: ["original", "batch-run"] },
          role: "bot",
        },
      }),
    );
  });

  it("omits batch claims when the originating request is missing", async () => {
    const h = batchContext("result");
    h.findMany.mockReset().mockResolvedValueOnce([]);
    expect((await h.load())?.delegationBatchPrompt).toBeUndefined();
    expect(h.findMany).toHaveBeenCalledTimes(1);
  });

  it("does not infer completion while more requests can still be dispatched", async () => {
    const h = batchContext("result");
    h.findDispatches.mockResolvedValueOnce([]);
    expect((await h.load())?.delegationBatchPrompt).toBeUndefined();
    expect(h.findMany).not.toHaveBeenCalled();
  });
});

describe("peer run history", () => {
  const ordinaryTurn = (seq: number, role: string) => ({
    seq,
    role,
    blocks: [{ kind: "text", text: "Chat message" }],
  });
  const peerResult = (seq: number) => ({
    seq,
    role: "user",
    blocks: [{ kind: "bot_message_received", intent: "result", text: "A worker result" }],
  });

  it("leaves later peer results for their own runs and keeps prior coordinator updates", () => {
    const messages = [
      ordinaryTurn(1, "user"),
      peerResult(2),
      peerResult(3),
      peerResult(4),
      ordinaryTurn(5, "bot"),
      ordinaryTurn(6, "user"),
    ];

    expect(peerRunHistory(messages, 3)).toEqual([
      messages[0],
      messages[1],
      messages[2],
      messages[4],
      messages[5],
    ]);
    expect(peerRunHistory(messages, undefined)).toBe(messages);
  });
});

describe("automatic outcome return", () => {
  it("routes a delegated run's final text back to its coordinator", async () => {
    const harness = deps({
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Coordinator",
          text: "research this",
          hop: 1,
          intent: "request",
          returnToMessageId: "message-request",
        },
      ],
    });
    const returned = await returnBotMessageOutcome(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      "The answer is 42.",
    );
    expect(returned).toBe(true);
    expect(harness.tx.run.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ trigger: "bot_message" }) }),
    );
    expect(harness.tx.run.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["completed", "failed", "cancelled"] },
        }),
      }),
    );
    expect(harness.enqueue).toHaveBeenCalledOnce();
    expect(harness.deps.prisma.run.updateMany).toHaveBeenCalledWith({
      where: {
        id: run.id,
        status: { in: ["completed", "failed", "cancelled"] },
        botOutcomeReturnedAt: null,
      },
      data: { botOutcomeReturnedAt: expect.any(Date) },
    });
  });

  it("still returns a final result after an interim status update", async () => {
    const harness = deps({
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Coordinator",
          text: "research this",
          hop: 1,
          intent: "request",
          returnToMessageId: "message-request",
        },
      ],
    });
    vi.mocked(harness.deps.prisma.message.findMany).mockResolvedValue([
      {
        blocks: [
          {
            kind: "bot_message_sent",
            toBotId: "bot-target",
            toBotName: "Coordinator",
            text: "still looking",
            hop: 2,
            intent: "status",
          },
        ],
      },
    ] as never);

    const returned = await returnBotMessageOutcome(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      "The answer is 42.",
    );

    expect(returned).toBe(true);
    expect(harness.enqueue).toHaveBeenCalledOnce();
  });

  it("skips the automatic return when a result was already sent", async () => {
    const harness = deps({
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Coordinator",
          text: "research this",
          hop: 1,
          intent: "request",
          returnToMessageId: "message-request",
        },
      ],
    });
    vi.mocked(harness.deps.prisma.message.findMany).mockResolvedValue([
      {
        blocks: [
          {
            kind: "bot_message_sent",
            toBotId: "bot-target",
            toBotName: "Coordinator",
            text: "done",
            hop: 2,
            intent: "result",
          },
        ],
      },
    ] as never);

    const returned = await returnBotMessageOutcome(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      "The answer is 42.",
    );

    expect(returned).toBe(true);
    expect(harness.enqueue).not.toHaveBeenCalled();
    expect(harness.deps.prisma.run.updateMany).toHaveBeenCalled();
  });

  it("counts the outcome as returned once the requesting bot is archived", async () => {
    const harness = deps({
      requesterArchived: true,
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Coordinator",
          text: "research this",
          hop: 1,
          intent: "request",
          returnToMessageId: "message-request",
        },
      ],
    });

    const returned = await returnBotMessageOutcome(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      "The answer is 42.",
    );

    expect(returned).toBe(true);
    expect(harness.deps.prisma.bot.findFirst).toHaveBeenCalledWith({
      where: { id: "bot-target", spaceId: run.spaceId, userId: run.userId, archivedAt: null },
      select: { id: true },
    });
    expect(harness.enqueue).not.toHaveBeenCalled();
    expect(harness.deps.prisma.run.updateMany).toHaveBeenCalledWith({
      where: {
        id: run.id,
        status: { in: ["completed", "failed", "cancelled"] },
        botOutcomeReturnedAt: null,
      },
      data: { botOutcomeReturnedAt: expect.any(Date) },
    });
  });

  it("addresses shared-workspace bots created by another user without filtering stillAddressable by userId", async () => {
    const harness = deps();
    const sent = await messageBot(
      harness.deps,
      { ...run, sharedWorkspace: true, userId: "teammate-user" },
      sender,
      { bot_id: "bot-target", message: "Delegate task B in shared workspace" },
    );
    expect(sent).toMatchObject({ ok: true, botId: "bot-target" });
    expect(harness.tx.bot.findFirst).toHaveBeenCalledWith({
      where: { id: "bot-target", spaceId: run.spaceId, archivedAt: null },
      select: { id: true },
    });
  });

  it("distinguishes routine-originated delegation chains from user-originated chains", async () => {
    const prisma = {
      message: {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
          if (where.id === "msg-inbound-c") {
            return {
              blocks: [
                {
                  kind: "bot_message_received",
                  fromBotId: "bot-b",
                  fromBotName: "Bot B",
                  text: "subtask",
                  returnToMessageId: "msg-outbound-b",
                },
              ],
            };
          }
          if (where.id === "msg-outbound-b") return { runId: "run-b" };
          if (where.id === "msg-inbound-b") {
            return {
              blocks: [
                {
                  kind: "bot_message_received",
                  fromBotId: "bot-a",
                  fromBotName: "Bot A",
                  text: "task",
                  returnToMessageId: "msg-outbound-a",
                },
              ],
            };
          }
          if (where.id === "msg-outbound-a") return { runId: "run-a" };
          return null;
        }),
      },
      run: {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
          if (where.id === "run-b")
            return { trigger: "bot_message", sourceMessageId: "msg-inbound-b" };
          if (where.id === "run-a") return { trigger: "routine", sourceMessageId: null };
          return null;
        }),
      },
    } as unknown as PrismaClient;

    await expect(isNonInteractiveBotMessageChain(prisma, "msg-inbound-c")).resolves.toBe(true);

    vi.mocked(prisma.run.findUnique).mockImplementation((async ({
      where,
    }: {
      where: { id: string };
    }) => {
      if (where.id === "run-b") return { trigger: "bot_message", sourceMessageId: "msg-inbound-b" };
      if (where.id === "run-a") return { trigger: "user", sourceMessageId: null };
      return null;
    }) as never);

    await expect(isNonInteractiveBotMessageChain(prisma, "msg-inbound-c")).resolves.toBe(false);
  });
});
