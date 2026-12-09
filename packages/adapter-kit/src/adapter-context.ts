import type { AdapterContext } from "./types.js";

export function createAdapterContext(
  actor: Pick<AdapterContext, "spaceId" | "userId" | "sharedWorkspace">,
  botId: string,
  operationId: string,
): AdapterContext {
  return {
    operationId,
    traceId: operationId,
    spaceId: actor.spaceId,
    userId: actor.userId,
    ...(actor.sharedWorkspace ? { sharedWorkspace: true } : {}),
    botId,
    signal: new AbortController().signal,
  };
}
