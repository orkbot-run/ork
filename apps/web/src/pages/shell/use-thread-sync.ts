// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache material is preserved; notification target changes follow LICENSE.md.

import type {
  AppBootstrap,
  Bot,
  ComputerStatus,
  Group,
  ProductEvent,
  RoutineHistory,
  ThreadSnapshot,
} from "@orkbot/contracts";
import {
  abortableDelay,
  anySignal,
  createRefreshCoalescer,
  errorStatus,
  isRunTerminalEvent,
  isThreadSnapshotEvent,
  reconcileRefreshedThread,
  reduceThreadSnapshot,
  rememberTerminalThreadRun,
  runThreadSubscription,
} from "@orkbot/core";
import { fetchFresh } from "@orkbot/core/query";
import type { RefObject } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  newLogoAvatarActivitySource,
  openLogoAvatarActivityFeed,
  webLogoAvatarActivity,
} from "../../lib/logo-avatar-activity.js";
import { relistPagesForBlocks } from "../../lib/page-actions";
import { markOnce } from "../../lib/performance";
import type { SpaceQueries } from "../../lib/query";
import { queryClient } from "../../lib/query";
import type { createSpaceRpc } from "../../lib/rpc";
import {
  isComputerStatusEvent,
  prependThreadMessagePage,
  reduceComputerStatus,
} from "../../lib/thread-events";
import {
  firstVisibleTranscriptRow,
  transcriptCanSnapAfterFrame,
  transcriptIsNearEnd,
} from "../../lib/transcript-scroll";
import type { useBrowserNotifications } from "./use-browser-notifications";
import type { ComputerState } from "./use-computer";
import type { ThreadState } from "./use-thread-state";
import { cachedThreadSnapshot } from "./use-thread-state";

const THREAD_SNAPSHOT_TIMEOUT_MS = 2_000;
const AUTHENTICATED_RPC_OK_EVENT = "orkbot:rpc-authenticated-ok";
const UNAUTHORIZED_RECOVERY_COOLDOWN_MS = 1_000;

function waitForAuthenticatedRpcOk(signal: AbortSignal): Promise<boolean> {
  if (signal.aborted || typeof window === "undefined") return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const finish = (recovered: boolean) => {
      signal.removeEventListener("abort", onAbort);
      window.removeEventListener(AUTHENTICATED_RPC_OK_EVENT, onOk);
      resolve(recovered);
    };
    const onOk = () => finish(true);
    const onAbort = () => finish(false);
    signal.addEventListener("abort", onAbort, { once: true });
    window.addEventListener(AUTHENTICATED_RPC_OK_EVENT, onOk, { once: true });
  });
}

function noteUnauthorized<T>(work: Promise<T>, onUnauthorized: () => void): Promise<T> {
  return work.catch((error) => {
    if (errorStatus(error) === 401) onUnauthorized();
    throw error;
  });
}

function wrapUnauthorizedStream(
  stream: AsyncIterable<ProductEvent>,
  onUnauthorized: () => void,
): AsyncIterable<ProductEvent> {
  return {
    async *[Symbol.asyncIterator]() {
      const iterator = stream[Symbol.asyncIterator]();
      try {
        while (true) {
          const next = await iterator.next();
          if (next.done) return;
          yield next.value;
        }
      } catch (error) {
        if (errorStatus(error) === 401) onUnauthorized();
        throw error;
      } finally {
        await iterator.return?.(undefined).catch(() => {});
      }
    },
  };
}

/**
 * Restart the thread subscription after a transient 401 only once another RPC call succeeds,
 * avoiding unauthenticated polling while still healing after cold-boot/session recovery.
 */
async function runRecoverableThreadSubscription(
  abortSignal: AbortSignal,
  createOptions: (onUnauthorized: () => void) => Parameters<typeof runThreadSubscription>[0],
): Promise<void> {
  while (!abortSignal.aborted) {
    let sawUnauthorized = false;
    await runThreadSubscription(
      createOptions(() => {
        sawUnauthorized = true;
      }),
    );
    if (abortSignal.aborted || !sawUnauthorized) return;
    if (!(await waitForAuthenticatedRpcOk(abortSignal))) return;
    await abortableDelay(UNAUTHORIZED_RECOVERY_COOLDOWN_MS, abortSignal);
  }
}

function threadSnapshotSignal(parent: AbortSignal): AbortSignal {
  return anySignal([parent, AbortSignal.timeout(THREAD_SNAPSHOT_TIMEOUT_MS)]);
}

function applyThreadEvent(
  event: ProductEvent,
  commitSnapshot: (next: ThreadSnapshot | null) => void,
  commitComputer: (next: ComputerStatus | null) => void,
  snapshotRef: RefObject<ThreadSnapshot | null>,
  computerRef: RefObject<ComputerStatus | null>,
) {
  if (isThreadSnapshotEvent(event)) {
    const next = reduceThreadSnapshot(snapshotRef.current, event);
    commitSnapshot(next);
  }
  if (isComputerStatusEvent(event)) {
    const next = reduceComputerStatus(computerRef.current, event);
    commitComputer(next);
  }
}

/** Loads the open chat, keeps it live, and pages in its older history. */
export function useThreadSync({
  rpc,
  queries,
  thread,
  computerState,
  seed,
  active,
  inGroup,
  groupId,
  activeGroup,
  activeBotId,
  activeGroupId,
  botsRef,
  searchParamsRef,
  refreshBots,
  notifyBrowserForEvent,
  markBotReadIfVisible,
  markGroupReadOnReply,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  queries: SpaceQueries;
  thread: ThreadState;
  computerState: ComputerState;
  seed: AppBootstrap | undefined;
  active: Bot | undefined;
  inGroup: boolean;
  groupId: string | undefined;
  activeGroup: Group | undefined;
  activeBotId: RefObject<string | undefined>;
  activeGroupId: RefObject<string | undefined>;
  botsRef: RefObject<Bot[]>;
  searchParamsRef: RefObject<URLSearchParams>;
  refreshBots: (includeArchived?: boolean) => Promise<void>;
  notifyBrowserForEvent: ReturnType<typeof useBrowserNotifications>["notifyBrowserForEvent"];
  markBotReadIfVisible: (botId: string) => void;
  markGroupReadOnReply: (groupId: string) => void;
}) {
  const {
    snapshot,
    snapshotRef,
    commitSnapshot,
    updateSnapshot,
    setRoutines,
    setRoutinesBotId,
    setTaughtSkills,
    setTaughtSkillsBotId,
    bootstrappedThread,
    expandedHistoryThread,
    historyEpoch,
    messageScroll,
    pinnedAroundRef,
    resetHistory,
  } = thread;
  const {
    computerRef,
    commitComputer,
    cacheComputerFor,
    showCachedComputer,
    computerOpenRef,
    computerBotIdRef,
    refreshComputerScreen,
  } = computerState;
  const threadRefreshEpoch = useRef(0);
  const groupRefreshEpoch = useRef(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // A very fast run can finish over SSE while its threads.send response is still
  // returning. Do not let that late receipt resurrect terminal work as queued.
  const terminalRunReceipts = useRef(new Set<string>());

  function snapTranscriptToEndAfterFrame() {
    const queuedElement = messageScroll.current;
    if (!queuedElement) return;
    const queuedScrollTop = queuedElement.scrollTop;
    window.requestAnimationFrame(() => {
      const element = messageScroll.current;
      if (transcriptCanSnapAfterFrame(element, queuedElement, queuedScrollTop)) {
        queuedElement.scrollTop = queuedElement.scrollHeight;
      }
    });
  }

  async function refreshGroupThread(id: string, signal?: AbortSignal) {
    const scrollElement = messageScroll.current;
    const stickToEnd = !scrollElement || transcriptIsNearEnd(scrollElement);
    markOnce("rk:renderer:thread-request-start");
    const request = ++groupRefreshEpoch.current;
    const snap = await rpc.threads.get({ groupId: id }, signal ? { signal } : undefined);
    markOnce("rk:renderer:thread-response");
    if (activeGroupId.current !== id || request !== groupRefreshEpoch.current) return snap;
    const reconciled = reconcileRefreshedThread(
      snapshotRef.current,
      snap,
      computerRef.current,
      expandedHistoryThread.current === snap.threadId,
    );
    webLogoAvatarActivity.reconcile(snap);
    commitSnapshot(reconciled.snapshot);
    if (!computerOpenRef.current) commitComputer(null);
    setRoutines([]);
    setRoutinesBotId(null);
    // Keep the search-jump viewport; expandedHistoryThread merge still accepts live messages.
    if (
      stickToEnd &&
      (!scrollElement || transcriptIsNearEnd(scrollElement)) &&
      expandedHistoryThread.current !== snap.threadId
    ) {
      snapTranscriptToEndAfterFrame();
    }
    return snap;
  }

  async function refreshThread(id: string, signal?: AbortSignal, options?: { screen?: false }) {
    const scrollElement = messageScroll.current;
    const stickToEnd = !scrollElement || transcriptIsNearEnd(scrollElement);
    markOnce("rk:renderer:thread-request-start");
    const epoch = historyEpoch.current;
    const request = ++threadRefreshEpoch.current;
    // Apply threads.get as soon as it returns so stop/takeover status is not held behind
    // routines/skills/screen fetches (progress can advance the cursor meanwhile).
    const snap = await rpc.threads.get({ botId: id }, signal ? { signal } : undefined);
    markOnce("rk:renderer:thread-response");
    if (
      activeBotId.current !== id ||
      epoch !== historyEpoch.current ||
      request !== threadRefreshEpoch.current
    ) {
      return snap;
    }
    const reconciled = reconcileRefreshedThread(
      snapshotRef.current,
      snap,
      computerRef.current,
      expandedHistoryThread.current === snap.threadId,
    );
    webLogoAvatarActivity.reconcile(snap);
    commitSnapshot(reconciled.snapshot);
    commitComputer(reconciled.computer);
    cacheComputerFor(id, { computer: reconciled.computer });
    if (
      stickToEnd &&
      (!scrollElement || transcriptIsNearEnd(scrollElement)) &&
      expandedHistoryThread.current !== snap.threadId
    ) {
      snapTranscriptToEndAfterFrame();
    }
    void Promise.all([
      // Runs after routine changes too, so an older read in flight is not reused.
      fetchFresh(queryClient, queries.routines.list.queryOptions({ input: { botId: id } })).catch(
        () => null,
      ),
      fetchFresh(queryClient, queries.skills.list.queryOptions({ input: { botId: id } })).catch(
        () => null,
      ),
      options?.screen !== false ? refreshComputerScreen(id).catch(() => null) : null,
    ]).then(([routines, skills]) => {
      if (
        activeBotId.current !== id ||
        epoch !== historyEpoch.current ||
        request !== threadRefreshEpoch.current
      ) {
        return;
      }
      if (routines) {
        setRoutines(routines);
        setRoutinesBotId(id);
      }
      if (skills) {
        setTaughtSkills(skills);
        setTaughtSkillsBotId(id);
      }
    });
    return snap;
  }

  /** An open run history that already lists the finished run shows its outcome without its poll. */
  function refreshRoutineHistory(runId: string | null | undefined) {
    if (!runId) return;
    void queryClient.invalidateQueries({
      queryKey: queries.routines.history.key(),
      predicate: (query) =>
        (query.state.data as { pages?: RoutineHistory[] } | undefined)?.pages?.some((page) =>
          page.runs.some((run) => run.id === runId),
        ) ?? false,
    });
  }

  async function loadOlderMessages() {
    const targetBotId = inGroup ? undefined : active?.id;
    const targetGroupId = inGroup ? groupId : undefined;
    const snapshotMatchesTarget = targetGroupId
      ? snapshot?.groupId === targetGroupId
      : snapshot?.botId === targetBotId;
    if (
      (!targetBotId && !targetGroupId) ||
      !snapshotMatchesTarget ||
      snapshot?.olderCursor == null ||
      loadingOlder
    )
      return;
    pinnedAroundRef.current = null;
    const scrollElement = messageScroll.current;
    const managedAnchor = scrollElement?.querySelector("[data-chat-window]");
    // Hold the first visible row steady: a plain height delta would also count
    // content appended at the bottom while the older page was loading.
    const anchorRow = firstVisibleTranscriptRow(scrollElement);
    const anchorTop = anchorRow?.getBoundingClientRect().top;
    const previousHeight = scrollElement?.scrollHeight ?? 0;
    const epoch = historyEpoch.current;
    const before = snapshot.olderCursor;
    setLoadingOlder(true);
    try {
      const page = await rpc.threads.messages({
        ...(targetGroupId ? { groupId: targetGroupId } : { botId: targetBotId! }),
        before,
      });
      if (
        epoch !== historyEpoch.current ||
        activeBotId.current !== targetBotId ||
        activeGroupId.current !== targetGroupId
      )
        return;
      expandedHistoryThread.current = page.threadId;
      updateSnapshot((prev) => prependThreadMessagePage(prev, page));
      if (managedAnchor) return;
      window.requestAnimationFrame(() => {
        const element = messageScroll.current;
        if (!element || element !== scrollElement) return;
        if (anchorRow?.isConnected && anchorTop !== undefined) {
          element.scrollTop += anchorRow.getBoundingClientRect().top - anchorTop;
        } else {
          element.scrollTop += element.scrollHeight - previousHeight;
        }
      });
    } finally {
      setLoadingOlder(false);
    }
  }

  useEffect(() => {
    if (!active) return;
    const pendingJump = searchParamsRef.current.get("m");
    if (!pendingJump) {
      pinnedAroundRef.current = null;
    }
    showCachedComputer(active.id);
    expandedHistoryThread.current = null;
    historyEpoch.current += 1;
    const threadKey = queries.threads.get.queryKey({ input: { botId: active.id } });
    if (!pendingJump && snapshotRef.current?.botId !== active.id) {
      const cached = cachedThreadSnapshot(queries, seed, { bot: active });
      if (cached) commitSnapshot(cached);
    }
    const sidebarRefresh = createRefreshCoalescer(() => refreshBots());
    const snapshotRefresh = createRefreshCoalescer(() => refreshThread(active.id));
    const abort = new AbortController();
    const avatarSource = newLogoAvatarActivitySource();
    void runRecoverableThreadSubscription(abort.signal, (onUnauthorized) => ({
      signal: abort.signal,
      loadInitial: async () => {
        const primed = bootstrappedThread.current;
        bootstrappedThread.current = null;
        // Pending search jumps load the around-page separately; avoid replacing it with latest.
        return primed?.botId === active.id
          ? primed
          : pendingJump
            ? noteUnauthorized(
                rpc.threads.get(
                  { botId: active.id },
                  { signal: threadSnapshotSignal(abort.signal) },
                ),
                onUnauthorized,
              )
            : noteUnauthorized(
                refreshThread(active.id, threadSnapshotSignal(abort.signal)),
                onUnauthorized,
              );
      },
      loadHead: () =>
        noteUnauthorized(
          rpc.threads.head({ botId: active.id }, { signal: threadSnapshotSignal(abort.signal) }),
          onUnauthorized,
        ),
      refresh: () =>
        noteUnauthorized(
          refreshThread(active.id, threadSnapshotSignal(abort.signal)),
          onUnauthorized,
        ),
      currentSnapshot: () => snapshotRef.current,
      subscribe: async (cursor, signal) =>
        wrapUnauthorizedStream(
          await noteUnauthorized(
            openLogoAvatarActivityFeed(avatarSource, snapshotRef.current, cursor, signal, () =>
              rpc.threads.subscribe({ botId: active.id, cursor }, { signal }),
            ),
            onUnauthorized,
          ),
          onUnauthorized,
        ),
      beforeEvent: (event) => {
        webLogoAvatarActivity.apply(avatarSource, event);
        rememberTerminalThreadRun(terminalRunReceipts.current, event);
      },
      applyEvent: (event) =>
        applyThreadEvent(event, commitSnapshot, commitComputer, snapshotRef, computerRef),
      onEvent: (event, initial) => {
        const currentBot = botsRef.current.find((bot) => bot.id === active.id);
        notifyBrowserForEvent(
          event,
          initial.threadId,
          initial.cursor,
          true,
          currentBot?.name ?? active.name,
          currentBot?.notifyOnFinish ?? false,
          undefined,
        );
        if (event.type === "thread.cleared") resetHistory();
        if (event.type === "bot.archived") {
          void refreshBots(true).catch(() => undefined);
        } else if (
          event.type === "bot.spawned" ||
          event.type === "bot.deleted" ||
          event.type === "bot.updated" ||
          event.type === "group.created" ||
          event.type === "run.started" ||
          event.type === "run.waiting_input" ||
          event.type === "computer.takeover.requested" ||
          isRunTerminalEvent(event) ||
          event.type === "thread.cleared"
        ) {
          void sidebarRefresh.invalidate().catch(() => undefined);
        }
        if (event.type === "thread.message.created") {
          const blocks = (event.payload.blocks as Array<{ kind?: string }>) ?? [];
          relistPagesForBlocks(queries, queryClient, blocks);
          const hasPeerBlock = blocks.some(
            (block) => block.kind === "bot_message_sent" || block.kind === "bot_message_received",
          );
          if (hasPeerBlock || blocks.some((block) => block.kind === "child_bot")) {
            void sidebarRefresh.invalidate().catch(() => undefined);
          }
          if (hasPeerBlock && queries.threads.messages?.key) {
            void queryClient.invalidateQueries({
              queryKey: queries.threads.messages.key(),
              refetchType: "active",
            });
          }
          if (
            event.payload.role === "bot" ||
            (event.payload.role === "user" && typeof event.payload.senderUserId === "string")
          ) {
            markBotReadIfVisible(active.id);
          }
        }
        if (
          isRunTerminalEvent(event) ||
          event.type === "run.started" ||
          event.type === "run.waiting_input" ||
          event.type === "computer.takeover.requested" ||
          event.type === "skill.teaching.stopped" ||
          isComputerStatusEvent(event)
        ) {
          // Reconcile transcript/panel state so late events and computer status updates stay in sync.
          void snapshotRefresh.invalidate().catch(() => undefined);
          if (isComputerStatusEvent(event)) {
            void refreshComputerScreen(active.id).catch(() => undefined);
          }
        }
        if (isRunTerminalEvent(event)) {
          refreshRoutineHistory(event.runId);
          void queryClient.invalidateQueries({
            queryKey: queries.usage.breakdown.key(),
            refetchType: "active",
          });
          if (queries.threads.messages?.key) {
            void queryClient.invalidateQueries({
              queryKey: queries.threads.messages.key(),
              refetchType: "active",
            });
          }
        }
      },
    }));
    return () => {
      sidebarRefresh.dispose();
      snapshotRefresh.dispose();
      abort.abort();
      webLogoAvatarActivity.resetSource(avatarSource);
      const left = snapshotRef.current;
      if (left?.botId === active.id && !left.groupId) queryClient.setQueryData(threadKey, left);
    };
  }, [active?.id, markBotReadIfVisible, notifyBrowserForEvent]);

  useEffect(() => {
    if (!groupId || !activeGroup) return;
    const pendingJump = searchParamsRef.current.get("m");
    if (!pendingJump) {
      pinnedAroundRef.current = null;
      expandedHistoryThread.current = null;
    }
    historyEpoch.current += 1;
    const threadKey = queries.threads.get.queryKey({ input: { groupId } });
    if (!pendingJump && snapshotRef.current?.groupId !== groupId) {
      const cached = cachedThreadSnapshot(queries, seed, { groupId });
      if (cached) commitSnapshot(cached);
    }
    const sidebarRefresh = createRefreshCoalescer(() => refreshBots());
    const snapshotRefresh = createRefreshCoalescer(() => refreshGroupThread(groupId));
    const abort = new AbortController();
    const avatarSource = newLogoAvatarActivitySource();
    void runRecoverableThreadSubscription(abort.signal, (onUnauthorized) => ({
      signal: abort.signal,
      loadInitial: () =>
        noteUnauthorized(
          pendingJump
            ? rpc.threads.get({ groupId }, { signal: threadSnapshotSignal(abort.signal) })
            : refreshGroupThread(groupId, threadSnapshotSignal(abort.signal)),
          onUnauthorized,
        ),
      loadHead: () =>
        noteUnauthorized(
          rpc.threads.head({ groupId }, { signal: threadSnapshotSignal(abort.signal) }),
          onUnauthorized,
        ),
      refresh: () =>
        noteUnauthorized(
          refreshGroupThread(groupId, threadSnapshotSignal(abort.signal)),
          onUnauthorized,
        ),
      currentSnapshot: () => snapshotRef.current,
      subscribe: async (cursor, signal) =>
        wrapUnauthorizedStream(
          await noteUnauthorized(
            openLogoAvatarActivityFeed(avatarSource, snapshotRef.current, cursor, signal, () =>
              rpc.threads.subscribe({ groupId, cursor }, { signal }),
            ),
            onUnauthorized,
          ),
          onUnauthorized,
        ),
      beforeEvent: (event) => webLogoAvatarActivity.apply(avatarSource, event),
      applyEvent: (event) =>
        applyThreadEvent(
          event,
          commitSnapshot,
          (next) => {
            if (isComputerStatusEvent(event) && event.botId !== computerBotIdRef.current) return;
            commitComputer(next);
          },
          snapshotRef,
          computerRef,
        ),
      onEvent: (event, initial) => {
        const eventBot = botsRef.current.find((bot) => bot.id === event.botId);
        notifyBrowserForEvent(
          event,
          initial.threadId,
          initial.cursor,
          true,
          eventBot?.name ?? activeGroup.name,
          true,
          groupId,
        );
        if (
          event.type === "thread.message.created" &&
          (event.payload.role === "bot" ||
            (event.payload.role === "user" && typeof event.payload.senderUserId === "string"))
        ) {
          markGroupReadOnReply(groupId);
        }
        if (event.type === "thread.message.created") {
          relistPagesForBlocks(
            queries,
            queryClient,
            (event.payload.blocks as Array<{ kind?: string }>) ?? [],
          );
        }
        if (
          event.type === "run.started" ||
          event.type === "run.waiting_input" ||
          event.type === "computer.takeover.requested" ||
          event.type === "bot.updated" ||
          event.type === "group.updated" ||
          isRunTerminalEvent(event)
        ) {
          void sidebarRefresh.invalidate().catch(() => undefined);
        }
        if (
          isRunTerminalEvent(event) ||
          event.type === "run.waiting_input" ||
          event.type === "computer.takeover.requested"
        ) {
          // waiting_input: reconcile ask cards if a stale post-send refresh raced SSE.
          void snapshotRefresh.invalidate().catch(() => undefined);
        }
        if (isComputerStatusEvent(event) && event.botId === computerBotIdRef.current) {
          void refreshComputerScreen(event.botId).catch(() => undefined);
        }
        if (isRunTerminalEvent(event)) {
          refreshRoutineHistory(event.runId);
          void queryClient.invalidateQueries({
            queryKey: queries.usage.breakdown.key(),
            refetchType: "active",
          });
        }
      },
    }));
    return () => {
      sidebarRefresh.dispose();
      snapshotRefresh.dispose();
      abort.abort();
      webLogoAvatarActivity.resetSource(avatarSource);
      const left = snapshotRef.current;
      if (left?.groupId === groupId) queryClient.setQueryData(threadKey, left);
    };
  }, [activeGroup?.id, groupId, notifyBrowserForEvent, markGroupReadOnReply]);

  // Memoized children take these, so they stay referentially stable across renders.
  const refreshThreadRef = useRef(refreshThread);
  refreshThreadRef.current = refreshThread;
  const refreshGroupThreadRef = useRef(refreshGroupThread);
  refreshGroupThreadRef.current = refreshGroupThread;
  const loadOlderMessagesRef = useRef(loadOlderMessages);
  loadOlderMessagesRef.current = loadOlderMessages;
  const loadOlder = useCallback(() => loadOlderMessagesRef.current(), []);
  const refreshActiveThread = useCallback(async () => {
    const groupId = activeGroupId.current;
    if (groupId) {
      await refreshGroupThreadRef.current(groupId);
      return;
    }
    const id = activeBotId.current;
    if (!id) return;
    await refreshThreadRef.current(id);
  }, []);

  return {
    refreshThread,
    refreshGroupThread,
    refreshThreadRef,
    refreshGroupThreadRef,
    refreshActiveThread,
    loadOlder,
    loadingOlder,
    terminalRunReceipts,
  };
}
