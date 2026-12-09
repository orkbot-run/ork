// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited material remains Apache-2.0; Ork thread-lock budget coverage is PolyForm-covered.

import { describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "./client.js";
import {
  createThreadMessage,
  createThreadMessageInTransaction,
  RunHistoryWriteError,
} from "./messages.js";

function transaction() {
  return {
    thread: { update: vi.fn().mockResolvedValue({ nextMessageSeq: 1 }) },
    run: { findUnique: vi.fn().mockResolvedValue({ status: "running" }) },
    message: { create: vi.fn().mockResolvedValue({ id: "message-1" }) },
  };
}

describe("createThreadMessageInTransaction", () => {
  it("allows an automated bot message to opt out of unread without changing the default", async () => {
    const silent = transaction();
    await createThreadMessageInTransaction(silent as unknown as Prisma.TransactionClient, {
      threadId: "thread-1",
      role: "bot",
      blocks: [{ kind: "steps", steps: [{ label: "Checked status", count: 1 }] }],
      markUnread: false,
    });
    expect(silent.thread.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ unread: undefined }) }),
    );

    const visible = transaction();
    await createThreadMessageInTransaction(visible as unknown as Prisma.TransactionClient, {
      threadId: "thread-1",
      role: "bot",
      blocks: [{ kind: "text", text: "Daily report ready" }],
    });
    expect(visible.thread.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ unread: true }) }),
    );
  });

  it("rejects a cancelled run unless the terminal echo opts in", async () => {
    const tx = transaction();
    tx.run.findUnique.mockResolvedValue({ status: "cancelled", startedAt: new Date() });
    const input = {
      threadId: "thread-1",
      role: "bot" as const,
      blocks: [{ kind: "text" as const, text: "Stopped. This stayed queued without starting." }],
      runId: "run-1",
    };
    await expect(
      createThreadMessageInTransaction(tx as unknown as Prisma.TransactionClient, input),
    ).rejects.toBeInstanceOf(RunHistoryWriteError);
    await createThreadMessageInTransaction(tx as unknown as Prisma.TransactionClient, {
      ...input,
      allowCancelledRun: true,
    });
    expect(tx.message.create).toHaveBeenCalledOnce();
  });
});

describe("createThreadMessage", () => {
  it("reruns the whole transaction after a mid-write deadlock", async () => {
    const deadlock = Object.assign(new Error("write conflict or a deadlock"), { code: "P2034" });
    const tx = transaction();
    // The sequence already advanced when the insert deadlocks; Postgres rolls both back.
    tx.message.create.mockRejectedValueOnce(deadlock);
    const run = vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx));

    await expect(
      createThreadMessage({ $transaction: run } as unknown as PrismaClient, {
        threadId: "thread-1",
        role: "bot",
        blocks: [{ kind: "text", text: "Done" }],
      }),
    ).resolves.toEqual({ id: "message-1" });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledWith(expect.any(Function), { timeout: 20_000 });
    expect(tx.thread.update).toHaveBeenCalledTimes(2);
    expect(tx.message.create).toHaveBeenCalledTimes(2);
  });

  it("does not retry other errors", async () => {
    const run = vi.fn().mockRejectedValue(new Error("unique constraint"));

    await expect(
      createThreadMessage({ $transaction: run } as unknown as PrismaClient, {
        threadId: "thread-1",
        role: "user",
        blocks: [{ kind: "text", text: "hi" }],
      }),
    ).rejects.toThrow("unique constraint");
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("shared workspace message sender and per-user read state", () => {
  function sharedTransaction(seq = 4) {
    return {
      thread: { update: vi.fn().mockResolvedValue({ nextMessageSeq: seq + 1 }) },
      run: { findUnique: vi.fn().mockResolvedValue({ status: "running" }) },
      message: { create: vi.fn().mockResolvedValue({ id: "message-shared", seq }) },
      threadReadState: {
        upsert: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
  }

  it("stores senderUserId, marks sender read, and marks teammates unread", async () => {
    const tx = sharedTransaction(7);
    await createThreadMessageInTransaction(tx as unknown as Prisma.TransactionClient, {
      threadId: "thread-1",
      role: "user",
      senderUserId: "user-alice",
      blocks: [{ kind: "text", text: "hello team" }],
    });

    expect(tx.message.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        threadId: "thread-1",
        seq: 7,
        role: "user",
        senderUserId: "user-alice",
      }),
    });
    expect(tx.threadReadState.upsert).toHaveBeenCalledWith({
      where: { threadId_userId: { threadId: "thread-1", userId: "user-alice" } },
      create: { threadId: "thread-1", userId: "user-alice", unread: false, lastReadSeq: 7 },
      update: { unread: false, lastReadSeq: 7 },
    });
    expect(tx.threadReadState.updateMany).toHaveBeenCalledWith({
      where: { threadId: "thread-1", userId: { not: "user-alice" } },
      data: { unread: true },
    });
  });

  it("marks all shared read states unread on bot messages and skips teammates when markUnread is false", async () => {
    const silentUserTx = sharedTransaction(8);
    await createThreadMessageInTransaction(silentUserTx as unknown as Prisma.TransactionClient, {
      threadId: "thread-1",
      role: "user",
      senderUserId: "user-bob",
      markUnread: false,
      blocks: [{ kind: "text", text: "quiet check" }],
    });
    expect(silentUserTx.threadReadState.upsert).toHaveBeenCalledTimes(1);
    expect(silentUserTx.threadReadState.updateMany).not.toHaveBeenCalled();

    const botTx = sharedTransaction(9);
    await createThreadMessageInTransaction(botTx as unknown as Prisma.TransactionClient, {
      threadId: "thread-1",
      role: "bot",
      botId: "bot-1",
      blocks: [{ kind: "text", text: "reply" }],
    });
    expect(botTx.threadReadState.updateMany).toHaveBeenCalledWith({
      where: { threadId: "thread-1" },
      data: { unread: true },
    });
  });
});
