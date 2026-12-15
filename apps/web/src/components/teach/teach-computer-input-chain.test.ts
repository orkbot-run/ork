import { describe, expect, it, vi } from "vitest";
import {
  enqueueTeachComputerInput,
  flushTeachComputerInput,
  getComputerStreamInput,
  registerComputerStreamInput,
  registerTeachInputFlusher,
} from "./teach-computer-input-chain";

describe("enqueueTeachComputerInput", () => {
  it("runs one bot's input in order and still continues after a rejection", async () => {
    const botId = "chain-order";
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const first = enqueueTeachComputerInput(botId, async () => {
      order.push("first");
      await gate;
      throw new Error("drop");
    });
    const second = enqueueTeachComputerInput(botId, async () => {
      order.push("second");
    });

    await Promise.resolve();
    expect(order).toEqual(["first"]);
    release();
    await expect(first).rejects.toThrow("drop");
    await second;
    expect(order).toEqual(["first", "second"]);
  });

  it("uses identity-checked unregistration for stream senders", () => {
    const botId = "stream-identity";
    const first = { sendInputs: vi.fn(async () => undefined), flush: vi.fn(async () => undefined) };
    const second = {
      sendInputs: vi.fn(async () => undefined),
      flush: vi.fn(async () => undefined),
    };

    const unregisterFirst = registerComputerStreamInput(botId, first);
    expect(getComputerStreamInput(botId)).toBe(first);

    const unregisterSecond = registerComputerStreamInput(botId, second);
    expect(getComputerStreamInput(botId)).toBe(second);

    // Stale unregistration from the first screen instance must not clear the replacement.
    unregisterFirst();
    expect(getComputerStreamInput(botId)).toBe(second);

    unregisterSecond();
    expect(getComputerStreamInput(botId)).toBeUndefined();
  });

  it("flushes overlay buffers, drains the input queue, and then flushes the active stream", async () => {
    const botId = "flush-order";
    const events: string[] = [];
    const sender = {
      sendInputs: vi.fn(async () => undefined),
      flush: vi.fn(async () => {
        events.push("stream-flush");
      }),
    };
    const unregisterSender = registerComputerStreamInput(botId, sender);
    const unregisterFlusher = registerTeachInputFlusher(botId, () =>
      enqueueTeachComputerInput(botId, async () => {
        events.push("flushed-key-batch");
      }),
    );

    void enqueueTeachComputerInput(botId, async () => {
      events.push("queued-click");
    });

    await flushTeachComputerInput(botId);
    expect(events).toEqual(["queued-click", "flushed-key-batch", "stream-flush"]);

    unregisterFlusher();
    unregisterSender();
  });
});
