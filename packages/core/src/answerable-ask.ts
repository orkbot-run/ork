import { isSecretAskBlock } from "./action-approval.js";

type AskSnapshot = {
  messages: readonly {
    id: string;
    runId?: string | null;
    blocks: readonly {
      kind: string;
      status?: string;
      input?: string;
      approvalEffectId?: string;
      credential?: unknown;
      oneTimeCode?: unknown;
      outgoingDraft?: unknown;
      instructionUpdate?: unknown;
      mcpForm?: { status: string; ownerUserId?: string };
    }[];
  }[];
  run?: { id: string; status: string; userId?: string } | null;
  activeRuns?: readonly { id: string; status: string; userId?: string }[];
};

export function answerableAskMessageIds(
  snapshot: AskSnapshot | null,
  userId?: string,
  options?: {
    sharedWorkspace?: boolean;
    canManageSharedCredentials?: boolean;
    canManageWorkspace?: boolean;
  },
): Set<string> {
  const answerable = new Set<string>();
  if (!snapshot) return answerable;
  const runs = snapshot.activeRuns ?? (snapshot.run ? [snapshot.run] : []);
  const interactiveRuns = new Map(
    runs
      .filter((run) => run.status === "running" || run.status === "waiting_input")
      .map((run) => [run.id, run]),
  );
  const waitingRuns = new Map(
    runs.filter((run) => run.status === "waiting_input").map((run) => [run.id, run]),
  );
  for (const message of snapshot.messages) {
    if (!message.runId) continue;
    const interactiveRun = interactiveRuns.get(message.runId);
    const waitingRun = waitingRuns.get(message.runId);
    const ownerMismatch = Boolean(userId && waitingRun?.userId && waitingRun.userId !== userId);
    if (
      message.blocks.some((block) => {
        if (block.kind !== "ask" || block.status === "answered") return false;
        if (block.mcpForm) {
          return Boolean(
            block.mcpForm.status === "pending" &&
              interactiveRun &&
              userId &&
              (options?.sharedWorkspace ||
                (block.mcpForm.ownerUserId ?? interactiveRun.userId) === userId),
          );
        }
        if (!waitingRun) return false;
        if (block.instructionUpdate) {
          if (options?.sharedWorkspace) {
            return Boolean(options.canManageWorkspace ?? options.canManageSharedCredentials);
          }
          return !ownerMismatch;
        }
        if (block.outgoingDraft) {
          return !ownerMismatch || Boolean(options?.sharedWorkspace);
        }
        if (isSecretAskBlock(block)) {
          return (
            !ownerMismatch ||
            (Boolean(options?.canManageSharedCredentials) &&
              Boolean(block.credential) &&
              !block.oneTimeCode)
          );
        }
        return true;
      })
    ) {
      answerable.add(message.id);
    }
  }
  return answerable;
}

/**
 * Secret requests can be dismissed by the run's user, or handled by a shared-workspace manager
 * when the prompt asks for a reusable organization credential.
 */
export function dismissableAskMessageIds(
  snapshot: AskSnapshot | null,
  userId?: string,
  options?: { canManageSharedCredentials?: boolean },
): Set<string> {
  const dismissable = new Set<string>();
  if (!snapshot || !userId) return dismissable;
  const runs = snapshot.activeRuns ?? (snapshot.run ? [snapshot.run] : []);
  const waitingRuns = runs.filter((run) => run.status === "waiting_input");
  const ownedRunIds = new Set(
    waitingRuns.filter((run) => run.userId === userId).map((run) => run.id),
  );
  const waitingRunIds = new Set(waitingRuns.map((run) => run.id));
  for (const message of snapshot.messages) {
    if (!message.runId) continue;
    if (ownedRunIds.has(message.runId)) {
      if (message.blocks.some((block) => isSecretAskBlock(block) && block.status !== "answered")) {
        dismissable.add(message.id);
      }
      continue;
    }
    if (
      options?.canManageSharedCredentials &&
      waitingRunIds.has(message.runId) &&
      message.blocks.some(
        (block) =>
          isSecretAskBlock(block) &&
          block.status !== "answered" &&
          Boolean(block.credential) &&
          !block.oneTimeCode,
      )
    ) {
      dismissable.add(message.id);
    }
  }
  return dismissable;
}

/** Message ids whose secret/confirmation ask belongs to a waiting run owned by `userId`. */
export function runOwnedAskMessageIds(snapshot: AskSnapshot | null, userId?: string): Set<string> {
  const owned = new Set<string>();
  if (!snapshot) return owned;
  const runs = snapshot.activeRuns ?? (snapshot.run ? [snapshot.run] : []);
  const waitingRunsById = new Map(
    runs.filter((run) => run.status === "waiting_input").map((run) => [run.id, run]),
  );
  for (const message of snapshot.messages) {
    if (!message.runId) continue;
    const run = waitingRunsById.get(message.runId);
    if (!run) continue;
    if (!userId || !run.userId || run.userId === userId) {
      owned.add(message.id);
    }
  }
  return owned;
}

export function selectedAskActionLabel(
  answer: string,
  actions?: readonly { id: string; label: string }[],
): string {
  return resolveAskChoice(answer, actions)?.label ?? answer;
}

export function resolveAskChoice(
  answer: string,
  actions?: readonly { id: string; label: string }[],
): { id: string; label: string } | undefined {
  if (!actions?.length) return undefined;
  const trimmed = answer.trim();
  if (!trimmed) return undefined;
  const byId = actions.find((action) => action.id === trimmed);
  if (byId) return byId;
  const lower = trimmed.toLowerCase();
  return actions.find((action) => action.label.trim().toLowerCase() === lower);
}
