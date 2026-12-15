// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type {
  ComputerStreamInputEvent,
  OrkDesktopWebSocket,
  OrkDesktopWebSocketMessage,
} from "@orkbot/contracts";
import { encodeComputerStreamFrame } from "@orkbot/contracts";
import { describe, expect, it, vi } from "vitest";
import { openComputerStream } from "./computer-stream";

function createFakeSocket() {
  const incoming: Array<OrkDesktopWebSocketMessage | null> = [];
  const waiters: Array<(msg: OrkDesktopWebSocketMessage | null) => void> = [];
  const sentTexts: string[] = [];
  let closed = false;

  const push = (msg: OrkDesktopWebSocketMessage | null) => {
    const waiter = waiters.shift();
    if (waiter) waiter(msg);
    else incoming.push(msg);
  };

  const socket: OrkDesktopWebSocket = {
    sendText: vi.fn(async (data: string) => {
      sentTexts.push(data);
    }),
    sendBinary: vi.fn(async () => undefined),
    recv: vi.fn(
      () =>
        new Promise<OrkDesktopWebSocketMessage | null>((resolve) => {
          if (incoming.length > 0) {
            resolve(incoming.shift() ?? null);
            return;
          }
          if (closed) {
            resolve(null);
            return;
          }
          waiters.push(resolve);
        }),
    ),
    close: vi.fn(async () => {
      closed = true;
      while (waiters.length > 0) waiters.shift()?.(null);
    }),
  };

  return { socket, sentTexts, push };
}

describe("openComputerStream", () => {
  it("opens scoped path + space header, emits ready, decodes binary frames and sends ack", async () => {
    const fake = createFakeSocket();
    const openWebSocket = vi.fn(async () => fake.socket);
    const onReady = vi.fn();
    const onFrame = vi.fn();
    const onClose = vi.fn();

    const handle = openComputerStream({
      botId: "bot 1",
      spaceId: "space-9",
      openWebSocket,
      onReady,
      onFrame,
      onClose,
    });

    await vi.waitFor(() => {
      expect(openWebSocket).toHaveBeenCalledWith("/api/computer/stream?botId=bot%201", [
        ["x-orkbot-space-id", "space-9"],
      ]);
    });

    fake.push({
      kind: "text",
      data: JSON.stringify({
        type: "ready",
        botId: "bot 1",
        width: 1280,
        height: 800,
        interactive: true,
        recordingSkillId: "skill-1",
      }),
    });

    const frameId = "a".repeat(64);
    const framePayload = encodeComputerStreamFrame(
      {
        id: frameId,
        capturedAt: "2026-12-15T12:00:00.000Z",
        mimeType: "image/jpeg",
        width: 1280,
        height: 800,
      },
      new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    );
    fake.push({ kind: "binary", data: framePayload });

    await vi.waitFor(() => {
      expect(onReady).toHaveBeenCalledWith(
        expect.objectContaining({ botId: "bot 1", recordingSkillId: "skill-1" }),
      );
      expect(onFrame).toHaveBeenCalledTimes(1);
      expect(fake.sentTexts).toContain(JSON.stringify({ type: "ack", id: frameId }));
    });

    handle.close();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("chunks >32 input events, correlates flush acks by seq, and propagates errors", async () => {
    const fake = createFakeSocket();
    const handle = openComputerStream({
      botId: "bot-1",
      openWebSocket: async () => fake.socket,
      onFrame: () => undefined,
    });

    const events: ComputerStreamInputEvent[] = Array.from({ length: 35 }, (_, idx) => ({
      kind: "key",
      key: idx % 2 === 0 ? "a" : "b",
      skillId: "skill-1",
    }));

    const sendPromise = handle.sendInputs(events);
    await vi.waitFor(() => expect(fake.sentTexts.length).toBe(1));
    const firstMsg = JSON.parse(fake.sentTexts[0]!) as {
      type: string;
      seq: number;
      events: unknown[];
    };
    expect(firstMsg.type).toBe("input");
    expect(firstMsg.seq).toBe(1);
    expect(firstMsg.events).toHaveLength(32);

    fake.push({ kind: "text", data: JSON.stringify({ type: "ack", seq: 1, ok: true }) });

    await vi.waitFor(() => expect(fake.sentTexts.length).toBe(2));
    const secondMsg = JSON.parse(fake.sentTexts[1]!) as {
      type: string;
      seq: number;
      events: unknown[];
    };
    expect(secondMsg.type).toBe("input");
    expect(secondMsg.seq).toBe(2);
    expect(secondMsg.events).toHaveLength(3);

    fake.push({ kind: "text", data: JSON.stringify({ type: "ack", seq: 2, ok: true }) });
    await expect(sendPromise).resolves.toBeUndefined();

    const flushPromise = handle.flush();
    await vi.waitFor(() => expect(fake.sentTexts.length).toBe(3));
    const flushMsg = JSON.parse(fake.sentTexts[2]!) as { type: string; seq: number };
    expect(flushMsg).toEqual({ type: "flush", seq: 3 });

    fake.push({
      kind: "text",
      data: JSON.stringify({ type: "ack", seq: 3, ok: false, error: "flush failed" }),
    });
    await expect(flushPromise).rejects.toThrow("flush failed");
    handle.close();
  });

  it("reports beforeReady accurately on server error/close before ready vs after ready", async () => {
    const fake1 = createFakeSocket();
    const errors1: Array<{ message: string; beforeReady: boolean }> = [];
    const closes1: boolean[] = [];

    openComputerStream({
      botId: "bot-1",
      openWebSocket: async () => fake1.socket,
      onFrame: () => undefined,
      onError: (err) => errors1.push(err),
      onClose: (beforeReady) => closes1.push(beforeReady),
    });

    fake1.push({
      kind: "text",
      data: JSON.stringify({ type: "error", message: "forbidden", code: "forbidden" }),
    });
    fake1.push(null);

    await vi.waitFor(() => {
      expect(errors1).toEqual([{ message: "forbidden", code: "forbidden", beforeReady: true }]);
      expect(closes1).toEqual([true]);
    });

    const fake2 = createFakeSocket();
    const closes2: boolean[] = [];
    const handle2 = openComputerStream({
      botId: "bot-2",
      openWebSocket: async () => fake2.socket,
      onFrame: () => undefined,
      onClose: (beforeReady) => closes2.push(beforeReady),
    });

    const pending = handle2.flush();
    fake2.push({
      kind: "text",
      data: JSON.stringify({
        type: "ready",
        botId: "bot-2",
        width: 800,
        height: 600,
        interactive: false,
        recordingSkillId: null,
      }),
    });
    await vi.waitFor(() => expect(fake2.sentTexts.length).toBe(1));
    fake2.push(null);

    await expect(pending).rejects.toThrow("Computer stream closed.");
    await vi.waitFor(() => expect(closes2).toEqual([false]));
  });

  it("rejects pending sends cleanly when close() is called", async () => {
    const fake = createFakeSocket();
    const handle = openComputerStream({
      botId: "bot-1",
      openWebSocket: async () => fake.socket,
      onFrame: () => undefined,
    });

    const pending = handle.sendInputs([{ kind: "key", key: "Enter" }]);
    await vi.waitFor(() => expect(fake.sentTexts.length).toBe(1));
    handle.close();

    await expect(pending).rejects.toThrow("Computer stream closed.");
    await expect(handle.flush()).rejects.toThrow("Computer stream is closed.");
  });
});
