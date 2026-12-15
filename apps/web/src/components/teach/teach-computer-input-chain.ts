import type { ComputerStreamInputEvent } from "@orkbot/contracts";

export interface ComputerStreamInputSender {
  sendInputs: (events: readonly ComputerStreamInputEvent[]) => Promise<void>;
  flush: () => Promise<void>;
}

const chains = new Map<string, Promise<void>>();
const streamSenders = new Map<string, ComputerStreamInputSender>();
const inputFlushers = new Map<string, Set<() => Promise<void> | void>>();

// One chain per bot so a protected paste follows the click that focused the field.
export function enqueueTeachComputerInput(botId: string, task: () => Promise<void>): Promise<void> {
  const previous = chains.get(botId) ?? Promise.resolve();
  const result = previous.then(task);
  chains.set(
    botId,
    result.then(
      () => undefined,
      () => undefined,
    ),
  );
  return result;
}

export function registerComputerStreamInput(
  botId: string,
  sender: ComputerStreamInputSender,
): () => void {
  streamSenders.set(botId, sender);
  return () => {
    if (streamSenders.get(botId) === sender) {
      streamSenders.delete(botId);
    }
  };
}

export function getComputerStreamInput(botId: string): ComputerStreamInputSender | undefined {
  return streamSenders.get(botId);
}

export function registerTeachInputFlusher(
  botId: string,
  flusher: () => Promise<void> | void,
): () => void {
  let flushers = inputFlushers.get(botId);
  if (!flushers) {
    flushers = new Set();
    inputFlushers.set(botId, flushers);
  }
  flushers.add(flusher);
  return () => {
    const current = inputFlushers.get(botId);
    if (!current) return;
    current.delete(flusher);
    if (current.size === 0) inputFlushers.delete(botId);
  };
}

/** Flush buffered client inputs and any active WebSocket recording batch before stopping teaching. */
export async function flushTeachComputerInput(botId: string): Promise<void> {
  const flushers = inputFlushers.get(botId);
  if (flushers?.size) {
    await Promise.allSettled([...flushers].map((flusher) => flusher()));
  }
  await (chains.get(botId) ?? Promise.resolve());
  const sender = streamSenders.get(botId);
  if (sender) {
    await sender.flush().catch(() => undefined);
  }
}
