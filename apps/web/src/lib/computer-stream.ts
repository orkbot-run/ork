// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type {
  ComputerStreamClientMessage,
  ComputerStreamFrameMeta,
  ComputerStreamInputEvent,
  ComputerStreamServerMessage,
  OrkDesktopWebSocket,
} from "@orkbot/contracts";
import {
  COMPUTER_STREAM_PATH,
  ComputerStreamServerMessageSchema,
  decodeComputerStreamFrame,
} from "@orkbot/contracts";

const MAX_INPUT_EVENTS_PER_MESSAGE = 32;

export interface ComputerStreamFrame {
  meta: ComputerStreamFrameMeta;
  imageBytes: Uint8Array;
}

export interface ComputerStreamErrorEvent {
  message: string;
  code?: "unavailable" | "forbidden" | "conflict";
  beforeReady: boolean;
}

export type ComputerStreamReadyEvent = Extract<ComputerStreamServerMessage, { type: "ready" }>;

export interface ComputerStreamHandle {
  sendInputs: (events: readonly ComputerStreamInputEvent[]) => Promise<void>;
  flush: () => Promise<void>;
  close: () => void;
}

export interface OpenComputerStreamOptions {
  botId: string;
  spaceId?: string | null;
  openWebSocket: (
    path: string,
    headers?: ReadonlyArray<readonly [string, string]>,
  ) => Promise<OrkDesktopWebSocket>;
  isCurrent?: () => boolean;
  onReady?: (ready: ComputerStreamReadyEvent) => void;
  onFrame: (frame: ComputerStreamFrame) => Promise<void> | void;
  onError?: (error: ComputerStreamErrorEvent) => void;
  onClose?: (beforeReady: boolean) => void;
}

type PendingAck = {
  resolve: () => void;
  reject: (error: Error) => void;
};

/**
 * Open a binary/control computer screen stream over the scoped desktop WebSocket tunnel.
 */
export function openComputerStream(options: OpenComputerStreamOptions): ComputerStreamHandle {
  const isCurrent = options.isCurrent ?? (() => true);
  let closed = false;
  let readySeen = false;
  let nextSeq = 1;
  let socket: OrkDesktopWebSocket | null = null;
  const pendingAcks = new Map<number, PendingAck>();
  let sendQueue: Promise<void> = Promise.resolve();

  const rejectAllPending = (message: string) => {
    for (const [seq, waiter] of pendingAcks) {
      pendingAcks.delete(seq);
      waiter.reject(new Error(message));
    }
  };

  const closeSocket = () => {
    const active = socket;
    socket = null;
    if (active) void active.close().catch(() => undefined);
  };

  const shutdown = (reason: string, notifyClose: boolean) => {
    const wasClosed = closed;
    closed = true;
    rejectAllPending(reason);
    closeSocket();
    if (notifyClose && !wasClosed && isCurrent()) {
      options.onClose?.(!readySeen);
    }
  };

  const path = `${COMPUTER_STREAM_PATH}?botId=${encodeURIComponent(options.botId)}`;
  const headers: ReadonlyArray<readonly [string, string]> = options.spaceId
    ? [["x-orkbot-space-id", options.spaceId]]
    : [];

  const readySocket = (async () => {
    const opened = await options.openWebSocket(path, headers);
    if (closed || !isCurrent()) {
      void opened.close().catch(() => undefined);
      throw new Error("Computer stream is closed.");
    }
    socket = opened;
    return opened;
  })();

  const handleTextMessage = (raw: string) => {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = ComputerStreamServerMessageSchema.safeParse(parsedJson);
    if (!parsed.success) return;
    const message = parsed.data;
    if (message.type === "ready") {
      readySeen = true;
      if (isCurrent()) options.onReady?.(message);
      return;
    }
    if (message.type === "ack") {
      const waiter = pendingAcks.get(message.seq);
      if (!waiter) return;
      pendingAcks.delete(message.seq);
      if (message.ok) {
        waiter.resolve();
      } else {
        const error = new Error(message.error ?? "Computer stream request rejected.");
        if (message.stale) Object.assign(error, { stale: true });
        waiter.reject(error);
      }
      return;
    }
    if (isCurrent()) {
      options.onError?.({
        message: message.message,
        ...(message.code ? { code: message.code } : {}),
        beforeReady: !readySeen,
      });
    }
  };

  void (async () => {
    let activeSocket: OrkDesktopWebSocket;
    try {
      activeSocket = await readySocket;
    } catch (error) {
      if (!closed && isCurrent()) {
        options.onError?.({
          message: error instanceof Error ? error.message : String(error),
          beforeReady: true,
        });
      }
      shutdown("Computer stream failed to open.", true);
      return;
    }

    try {
      while (!closed && isCurrent()) {
        const message = await activeSocket.recv();
        if (closed || !isCurrent() || !message) break;
        if (message.kind === "text") {
          handleTextMessage(message.data);
          continue;
        }
        const decoded = decodeComputerStreamFrame(message.data);
        if (!decoded) continue;
        try {
          await options.onFrame(decoded);
        } catch {
          if (closed || !isCurrent()) break;
        }
        if (closed || !isCurrent()) break;
        const ack: ComputerStreamClientMessage = { type: "ack", id: decoded.meta.id };
        await activeSocket.sendText(JSON.stringify(ack));
      }
    } catch {
      // Fall through to shutdown so callers receive onClose and fallback triggers cleanly.
    } finally {
      shutdown("Computer stream closed.", true);
    }
  })();

  const sendWithAck = (
    buildMessage: (seq: number) => ComputerStreamClientMessage,
  ): Promise<void> => {
    if (closed || !isCurrent()) {
      return Promise.reject(new Error("Computer stream is closed."));
    }
    const task = sendQueue.then(async () => {
      const activeSocket = await readySocket;
      if (closed || !isCurrent()) throw new Error("Computer stream is closed.");
      const seq = nextSeq++;
      const payload = buildMessage(seq);
      const acked = new Promise<void>((resolve, reject) => {
        pendingAcks.set(seq, { resolve, reject });
      });
      try {
        await activeSocket.sendText(JSON.stringify(payload));
      } catch (error) {
        const waiter = pendingAcks.get(seq);
        pendingAcks.delete(seq);
        waiter?.reject(error instanceof Error ? error : new Error(String(error)));
      }
      return acked;
    });
    sendQueue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  };

  return {
    sendInputs: async (events) => {
      if (closed || !isCurrent()) {
        throw new Error("Computer stream is closed.");
      }
      if (events.length === 0) return;
      for (let offset = 0; offset < events.length; offset += MAX_INPUT_EVENTS_PER_MESSAGE) {
        const slice = events.slice(offset, offset + MAX_INPUT_EVENTS_PER_MESSAGE);
        await sendWithAck((seq) => ({ type: "input", seq, events: slice }));
      }
    },
    flush: () => sendWithAck((seq) => ({ type: "flush", seq })),
    close: () => {
      shutdown("Computer stream closed.", false);
    },
  };
}
