// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache material is preserved. Call speaker ownership changes follow LICENSE.md.
// Ork records text paint separately from other agent output.

import { i18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import type {
  BotAvatarSet,
  LoginFieldInput,
  MessageReaction,
  Run,
  ThreadMessage,
} from "@orkbot/contracts";
import type { ChildBotBlock, FoldedTranscript, ThreadItem } from "@orkbot/core";
import {
  expandPeerReplies,
  groupVoiceChats,
  isPeerReceiptBlocks,
  liveActivityLine,
  liveMessageComposing,
  peerExchangeLines,
  projectBotMentions,
  projectMessageReactions,
  timeSeparatorIds,
  unreadDividerMessageId,
  voiceChatHoldsMessage,
} from "@orkbot/core";
import type { GroupAvatarMember } from "@orkbot/ui-web";
import { Button, cn, Skeleton, Spinner } from "@orkbot/ui-web";
import { ArrowDown } from "lucide-react";
import type { CSSProperties, RefObject } from "react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ActiveBotGlyph } from "../../components/ai/CollaborationMarker";
import { VoiceChatCard } from "../../components/call/VoiceChatCard";
import type { ArtifactTarget } from "../../lib/artifact-open";
import { projectPageCards } from "../../lib/page-cards";
import { markAfterPaint } from "../../lib/performance";
import {
  isDetachedRange,
  lastSelectedText,
  quoteDraftForSelection,
} from "../../lib/quote-selection";
import type { createSpaceRpc } from "../../lib/rpc";
import { messageHasVisibleBlocks } from "../../lib/tool-activity-view";
import { CHAT_USER_TEXT_SURFACE, TRANSCRIPT_CONTENT_PADDING } from "../../lib/transcript-layout";
import {
  estimateTranscriptRowHeight,
  firstVisibleTranscriptRow,
  isLinuxWebKit,
  longReplyScrollTop,
  scaleLinuxWebKitWheelDelta,
  shouldDelegateWheelToChild,
  transcriptIsNearEnd,
  transcriptMovedDown,
} from "../../lib/transcript-scroll";
import { TimeSeparator, UnreadDivider } from "./chat-context";
import type { ImportSetupTarget } from "./import-setup-card";
import { MessageView } from "./message-view";
import { QuoteSelectionButton } from "./quote-selection-button";
import type { OutgoingMessage, TranscriptSendReceipt } from "./use-composer-actions";
import type { ChatWindowScroll } from "./virtual-chat-rows";
import { VirtualChatRows } from "./virtual-chat-rows";

function transcriptRowKey(item: ThreadItem<ThreadMessage>) {
  return item.kind === "voiceChat" ? item.key : item.message.id;
}

/** Bubbles stop at a readable line length instead of stretching with wide windows. */
export function bubbleFrameWidth(role: ThreadMessage["role"]) {
  return role === "user"
    ? "max-w-[min(84%,39rem)] @min-[30rem]/transcript:[@media(hover:hover)_and_(pointer:fine)]:max-w-[min(84%,calc(100%_-_8rem),39rem)]"
    : "max-w-[min(88%,39rem)] @max-[30rem]/transcript:max-w-full @min-[30rem]/transcript:[@media(hover:hover)_and_(pointer:fine)]:max-w-[min(88%,calc(100%_-_8rem),39rem)]";
}

function TranscriptSkeleton() {
  return (
    <div
      aria-hidden="true"
      data-testid="transcript-skeleton"
      className="invisible flex flex-col gap-2.5 py-2 [animation:rk-reveal-chat-skeleton_0s_linear_160ms_forwards]"
    >
      <div className="flex flex-col gap-2.5 motion-safe:animate-pulse">
        <Skeleton className="flex h-10 w-2/5 max-w-60 animate-none items-center self-end rounded-[20px] px-3.5">
          <div className="h-2 w-3/4 rounded-full bg-foreground/10" />
        </Skeleton>
        <Skeleton className="flex w-4/5 max-w-96 animate-none flex-col gap-2.5 self-start rounded-[20px] px-3.5 py-3.5">
          <div className="h-2 w-full rounded-full bg-foreground/10" />
          <div className="h-2 w-4/5 rounded-full bg-foreground/10" />
          <div className="h-2 w-1/2 rounded-full bg-foreground/10" />
        </Skeleton>
        <Skeleton className="flex h-10 w-1/3 max-w-48 animate-none items-center self-end rounded-[20px] px-3.5">
          <div className="h-2 w-4/5 rounded-full bg-foreground/10" />
        </Skeleton>
      </div>
    </div>
  );
}

export const Transcript = memo(function Transcript({
  scrollRef,
  scrollRequest,
  onScrollRequestHandled,
  followRequest,
  sendReceipt,
  currentRuns,
  artifactTarget,
  transcript,
  loadingChat,
  findOpen = false,
  outgoingMessages = [],
  showToolActivity,
  olderCursor,
  unreadAfterSeq,
  loadingOlder,
  answerableAskIds,
  dismissableAskIds,
  runOwnedAskIds,
  running,
  workingBots,
  userBubble,
  onCallBack,
  onLoadOlder,
  onOpenBot,
  onAnswer,
  onReply,
  onMarkUnread,
  markedUnreadMessageId,
  onQuote,
  onReact,
  onJumpToMessage,
  onOpenPeerMessages,
  memberName,
  peerBot,
  onRefresh,
  onBotChanged,
  onAddRoutine,
  voiceReady,
  speechBlocked = false,
  speakingMessageId,
  onSpeak,
  onOpenComputer,
  onOpenImportSetup,
  rpc,
  sharedWorkspace = false,
  currentUserId,
  canManageWorkspace = true,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  scrollRequest: { messageId: string; nonce: number } | null;
  onScrollRequestHandled: () => void;
  /** Changes when you send: the view moves to the end and follows the reply. */
  followRequest: number;
  sendReceipt?: TranscriptSendReceipt;
  currentRuns?: readonly Pick<Run, "id" | "sourceMessageId">[];
  artifactTarget: ArtifactTarget;
  transcript: FoldedTranscript<ThreadMessage>;
  /** A target without a local or freshly loaded snapshot. */
  loadingChat?: string;
  findOpen?: boolean;
  outgoingMessages?: OutgoingMessage[];
  showToolActivity: boolean;
  olderCursor: number | null;
  /** The seq read up to when this chat opened; null when nothing was unread. */
  unreadAfterSeq: number | null;
  loadingOlder: boolean;
  answerableAskIds: Set<string>;
  dismissableAskIds: Set<string>;
  runOwnedAskIds?: ReadonlySet<string>;
  running: boolean;
  workingBots: GroupAvatarMember[];
  /** Your bubbles take the bot's color in its own chat. */
  userBubble?: { background: string; foreground: string };
  /** Calls the bot back from a missed call in the transcript. */
  onCallBack?: () => void;
  onLoadOlder: () => void | Promise<void>;
  onOpenBot: (botId: string) => void;
  onAnswer: (
    message: ThreadMessage,
    text: string,
    fields?: LoginFieldInput[],
    dismiss?: boolean,
    remember?: false,
  ) => Promise<void>;
  onReply: (message: ThreadMessage) => void;
  onMarkUnread: (message: ThreadMessage) => void;
  markedUnreadMessageId?: string;
  onQuote: (message: ThreadMessage, quote: string) => void;
  onReact: (message: ThreadMessage, reaction: MessageReaction) => Promise<void>;
  onJumpToMessage: (messageId: string) => void;
  onOpenPeerMessages: (peer: { peerBotId: string; peerBotName: string }) => void;
  memberName?: (botId: string | undefined) => string | undefined;
  peerBot: (
    botId: string,
  ) => { name?: string; color: string; status?: string; avatarSet?: BotAvatarSet } | undefined;
  onRefresh: () => Promise<void>;
  onBotChanged: () => Promise<void>;
  onAddRoutine: (name: string, prompt: string) => void;
  voiceReady: boolean;
  speechBlocked?: boolean;
  speakingMessageId: string | null;
  onSpeak: (message: ThreadMessage) => void;
  onOpenComputer: (botId?: string) => void;
  onOpenImportSetup?: (target: ImportSetupTarget) => void;
  rpc: ReturnType<typeof createSpaceRpc>;
  sharedWorkspace?: boolean;
  currentUserId?: string;
  canManageWorkspace?: boolean;
}) {
  const { t } = useLingui();
  const showSkeleton = Boolean(loadingChat) && outgoingMessages.length === 0;
  const [atEnd, setAtEnd] = useState(true);
  const following = useRef(true);
  const jumpScrolling = useRef(false);
  const autoScrolling = useRef(false);
  const lastScrollTop = useRef<number | null>(null);
  const autoScrollTimer = useRef<number | undefined>(undefined);
  const jumpButtonRef = useRef<HTMLButtonElement>(null);
  const windowScroll = useRef<ChatWindowScroll>(null);
  const replyFollow = useRef<{
    existingLiveRows: Set<string>;
    continuationIds: Set<string>;
    held?: { id: string; runId?: string; top: number };
  } | null>(null);
  const [expandedPeerMarkers, setExpandedPeerMarkers] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // A jump to a folded reply expands its marker; the scroll effect below then finds the row.
  useLayoutEffect(() => {
    const markerId = scrollRequest && transcript.markerOf.get(scrollRequest.messageId);
    if (!markerId) return;
    setExpandedPeerMarkers((expanded) =>
      expanded.has(markerId) ? expanded : new Set(expanded).add(markerId),
    );
  }, [scrollRequest, transcript]);
  const messages = useMemo(
    () => expandPeerReplies(transcript, expandedPeerMarkers),
    [transcript, expandedPeerMarkers],
  );
  const outputBaseline = useRef<{
    request: number;
    visibleIds: Set<string>;
    textIds: Set<string>;
  } | null>(null);
  useEffect(() => {
    if (outgoingMessages.length) markAfterPaint("ork.chat.outgoing-painted");
    const botMessages = messages.filter(
      (message) =>
        message.role === "bot" && messageHasVisibleBlocks(message.blocks, showToolActivity),
    );
    const hasText = (message: ThreadMessage) =>
      message.blocks.some(
        (block) =>
          (block.kind === "text" ||
            (block.kind === "progress" && block.streaming && !block.activity)) &&
          block.text.trim(),
      );
    if (!outputBaseline.current || outputBaseline.current.request !== followRequest) {
      outputBaseline.current = {
        request: followRequest,
        visibleIds: new Set(botMessages.map((message) => message.id)),
        textIds: new Set(botMessages.filter(hasText).map((message) => message.id)),
      };
    } else if (followRequest > 0) {
      const baseline = outputBaseline.current;
      if (botMessages.some((message) => !baseline.visibleIds.has(message.id)))
        markAfterPaint("ork.chat.agent-output-painted");
      if (botMessages.some((message) => !baseline.textIds.has(message.id) && hasText(message)))
        markAfterPaint("ork.chat.agent-text-painted");
    }
  }, [messages, outgoingMessages.length, followRequest, showToolActivity]);
  const messageById = useMemo(
    () => new Map(messages.map((message) => [message.id, message])),
    [messages],
  );
  const committedMentions = useRef(new Map<string, ChildBotBlock[]>());
  const mentionView = useMemo(() => {
    const view = projectBotMentions(messages);
    for (const [id, mentions] of view.mentions) {
      const previous = committedMentions.current.get(id);
      if (
        previous?.length === mentions.length &&
        mentions.every((block, index) => block === previous[index])
      ) {
        view.mentions.set(id, previous);
      }
    }
    return view;
  }, [messages]);
  const committedPages = useRef<ReturnType<typeof projectPageCards> | null>(null);
  const pageView = useMemo(() => {
    const view = projectPageCards(mentionView.visibleMessages);
    const committed = committedPages.current;
    if (!committed) return view;
    for (const [id, pages] of view.pages) {
      const previous = committed.pages.get(id);
      if (
        previous?.length === pages.length &&
        pages.every((block, index) => block === previous[index])
      ) {
        view.pages.set(id, previous);
      }
    }
    if (committed.cardsKey === view.cardsKey) view.isSuperseded = committed.isSuperseded;
    return view;
  }, [mentionView]);
  // A progress tick rebuilds these views. The jump still reads the latest folds, without a new
  // callback that would rerender every memoized message.
  const foldViews = useRef({ mentionView, pageView });
  useLayoutEffect(() => {
    foldViews.current = { mentionView, pageView };
    committedMentions.current = mentionView.mentions;
    committedPages.current = pageView;
  }, [mentionView, pageView]);
  const jumpToMessage = useCallback(
    (messageId: string) => {
      const views = foldViews.current;
      const target = views.mentionView.foldedInto.get(messageId) ?? messageId;
      onJumpToMessage(views.pageView.foldedInto.get(target) ?? target);
    },
    [onJumpToMessage],
  );
  const reactionView = useMemo(() => projectMessageReactions(pageView.visibleMessages), [pageView]);
  const { exchanges, rows, rowOf, shownMessages, separatorIds } = useMemo(() => {
    const visibleReceipts = reactionView.visibleMessages.filter((message) =>
      messageHasVisibleBlocks(message.blocks, showToolActivity),
    );
    const exchanges = peerExchangeLines({ ...transcript, messages: visibleReceipts });
    const shownMessages = visibleReceipts.filter(
      ({ id }) => !exchanges.lineOf.has(id) || exchanges.lines.has(id),
    );
    // Group calls before filtering their individual lines so a hidden activity row
    // cannot split a call card in the middle.
    const visibleIds = new Set(shownMessages.map(({ id }) => id));
    const rows = groupVoiceChats(reactionView.visibleMessages).filter(
      (item) => item.kind === "voiceChat" || visibleIds.has(item.message.id),
    );
    const rowOf = new Map<string, string>();
    for (const item of rows) {
      const key = transcriptRowKey(item);
      if (item.kind === "voiceChat") {
        for (const message of item.messages) rowOf.set(message.id, key);
      } else {
        rowOf.set(item.message.id, key);
      }
    }
    return { exchanges, rows, rowOf, shownMessages, separatorIds: timeSeparatorIds(shownMessages) };
  }, [reactionView.visibleMessages, showToolActivity, transcript]);
  const unreadDividerId = unreadDividerMessageId(shownMessages, unreadAfterSeq, olderCursor);
  const estimateRowSize = useCallback(
    (item: ThreadItem<ThreadMessage>) => {
      const firstId = item.kind === "voiceChat" ? item.messages[0]?.id : item.message.id;
      return estimateTranscriptRowHeight(item, {
        hasSeparator: Boolean(firstId && separatorIds.has(firstId)),
        hasUnreadDivider:
          item.kind === "voiceChat"
            ? voiceChatHoldsMessage(item, unreadDividerId)
            : item.message.id === unreadDividerId,
        showToolActivity,
      });
    },
    [separatorIds, unreadDividerId, showToolActivity],
  );
  const workingLabel = liveActivityLine(messages) ?? t`Thinking…`;
  const [quoteDraft, setQuoteDraft] = useState<{
    message: ThreadMessage;
    text: string;
    range: Range;
    /** The range's text when armed: a rewrite that removes one endpoint moves it without collapsing. */
    rangeText: string;
  } | null>(null);
  const selectingWithMouse = useRef(false);
  const [prependAnchor, setPrependAnchor] = useState<{
    id: string;
    top: number;
    cursor: number | null;
  } | null>(null);
  const jumpMessageId =
    scrollRequest && (exchanges.lineOf.get(scrollRequest.messageId) ?? scrollRequest.messageId);
  const jumpRowKey = jumpMessageId ? rowOf.get(jumpMessageId) : undefined;
  const selectionRowKey = quoteDraft ? rowOf.get(quoteDraft.message.id) : undefined;
  const prependRowKey = prependAnchor ? rowOf.get(prependAnchor.id) : undefined;
  const keepKeys = useMemo(
    () => [jumpRowKey, selectionRowKey, prependRowKey],
    [jumpRowKey, selectionRowKey, prependRowKey],
  );

  useLayoutEffect(() => {
    if (!prependAnchor || prependAnchor.cursor === olderCursor) return;
    // Restore after the new page commits, when the header and measured rows
    // have their new geometry. Measuring newly visible rows can change it again.
    let frame: number;
    let framesLeft = 12;
    let stableFrames = 0;
    const restore = () => {
      const element = scrollRef.current;
      const row = element?.querySelector(`[data-message-id="${CSS.escape(prependAnchor.id)}"]`);
      if (element && row) {
        const delta = row.getBoundingClientRect().top - prependAnchor.top;
        if (Math.abs(delta) > 0.5) {
          element.scrollTop += delta;
          stableFrames = 0;
        } else {
          stableFrames += 1;
        }
      }
      if (--framesLeft > 0 && stableFrames < 2) frame = window.requestAnimationFrame(restore);
      else setPrependAnchor(null);
    };
    frame = window.requestAnimationFrame(restore);
    return () => window.cancelAnimationFrame(frame);
  }, [olderCursor, prependAnchor, scrollRef]);

  // A streaming edit can replace the selected nodes without firing selectionchange: replacing
  // both endpoints collapses the range, replacing one moves it; the pill must not keep its
  // stale placement either way.
  useLayoutEffect(() => {
    setQuoteDraft((prev) =>
      prev && (isDetachedRange(prev.range) || prev.range.toString() !== prev.rangeText)
        ? null
        : prev,
    );
  }, [messages]);

  const evaluateSelection = useCallback(() => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setQuoteDraft(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const contentOf = (node: Node) =>
      (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
        "[data-quote-message-id]",
      ) ?? null;
    const startContent = contentOf(range.startContainer);
    const endContent = contentOf(lastSelectedText(range));
    // selection.toString() serializes the whole range (a Ctrl+A transcript is
    // unbounded), so it only runs once both endpoints sit in one message.
    const draft = quoteDraftForSelection(
      {
        startContent,
        endContent,
        text: startContent && startContent === endContent ? selection.toString() : "",
      },
      messageById,
    );
    setQuoteDraft((prev) => {
      if (!draft) return null;
      // Repeat firings for an unchanged selection reuse the draft so the
      // transcript isn't re-rendered by every unrelated selection event. A
      // moved selection (e.g. keyboard-selecting a second occurrence of the
      // same text) must carry its new Range — the pill anchors to it.
      if (
        prev &&
        prev.message === draft.message &&
        prev.text === draft.text &&
        prev.range.compareBoundaryPoints(Range.START_TO_START, range) === 0 &&
        prev.range.compareBoundaryPoints(Range.END_TO_END, range) === 0
      ) {
        return prev;
      }
      return { ...draft, range, rangeText: range.toString() };
    });
  }, [messageById]);

  // A click, selection or small nudge that ends near the end leaves the reader at the
  // latest message, so new messages keep following; scrolling away beyond it does not.
  const followIfNearEnd = useCallback(() => {
    const element = scrollRef.current;
    if (
      element &&
      !replyFollow.current?.held &&
      !jumpScrolling.current &&
      transcriptIsNearEnd(element)
    ) {
      following.current = true;
    }
  }, [scrollRef]);

  // Keyboard and assistive-tech selections never reach a mouseup, so the pill
  // lifecycle listens on selectionchange; the mouse flag keeps it hidden while
  // a drag is still in flight.
  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      selectingWithMouse.current = true;
      if ((event.target as Element | null)?.closest?.("[data-quote-selection]")) return;
      setQuoteDraft(null);
    };
    const onMouseUp = () => {
      selectingWithMouse.current = false;
      // Clicks and selection drags end here even when released over the composer.
      followIfNearEnd();
      evaluateSelection();
    };
    const onSelectionChange = () => {
      if (!selectingWithMouse.current) evaluateSelection();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setQuoteDraft(null);
    };
    // A drag that ends outside the window never fires document mouseup; reset
    // the flag on blur so keyboard selections keep working afterwards.
    const onWindowBlur = () => {
      selectingWithMouse.current = false;
    };
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("mouseup", onMouseUp, true);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      document.removeEventListener("mousedown", onMouseDown, true);
      document.removeEventListener("mouseup", onMouseUp, true);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [evaluateSelection, followIfNearEnd]);
  const wheelPendingDelta = useRef(0);
  const wheelRafId = useRef<number | null>(null);
  const cancelWheelBoost = useCallback(() => {
    wheelPendingDelta.current = 0;
    if (wheelRafId.current !== null) {
      window.cancelAnimationFrame(wheelRafId.current);
      wheelRafId.current = null;
    }
  }, []);
  const scrollToEnd = useCallback(
    (behavior: "auto" | "smooth") => {
      cancelWheelBoost();
      const element = scrollRef.current;
      if (!element) return;
      following.current = true;
      // A virtual scroll command is reconciled as the last rows are measured.
      // Its intermediate scroll events are not a reader moving away from the end.
      autoScrolling.current = Boolean(windowScroll.current) || behavior === "smooth";
      setAtEnd(true);
      if (windowScroll.current) windowScroll.current.toEnd(behavior);
      else element.scrollTo({ top: element.scrollHeight, behavior });
      window.clearTimeout(autoScrollTimer.current);
      if (autoScrolling.current) {
        autoScrollTimer.current = window.setTimeout(() => {
          autoScrolling.current = false;
        }, 2_000);
      }
    },
    [cancelWheelBoost, scrollRef],
  );
  const snapToEnd = useCallback(() => scrollToEnd("auto"), [scrollToEnd]);

  const jumpToLatest = useCallback(() => {
    replyFollow.current = null;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scrollToEnd(reducedMotion ? "auto" : "smooth");
  }, [scrollToEnd]);

  const scrolledJump = useRef<number | null>(null);
  const jumpScrollTimer = useRef<number | undefined>(undefined);
  const endJumpScroll = useCallback(() => {
    jumpScrolling.current = false;
    window.clearTimeout(jumpScrollTimer.current);
    scrollRef.current?.removeEventListener("scrollend", endJumpScroll);
  }, [scrollRef]);
  // A jump scroll must win over follow-the-tail: unfollow inside the commit
  // that mounts the row so a live commit cannot cancel the animation, keep
  // retrying while the pinned window is still rendering, and suppress the
  // near-end follow re-arm only for the jump's own scroll events — scrollend
  // (or user input interrupting it, which also fires scrollend) ends the
  // suppression, with the timeout as fallback when no scroll happens.
  useLayoutEffect(() => {
    if (!scrollRequest || !jumpMessageId || scrolledJump.current === scrollRequest.nonce) return;
    const element = scrollRef.current;
    const row = element?.querySelector(`[data-message-id="${CSS.escape(jumpMessageId)}"]`);
    if (!element || !row) return;
    scrolledJump.current = scrollRequest.nonce;
    replyFollow.current = null;
    following.current = false;
    autoScrolling.current = false;
    jumpScrolling.current = true;
    cancelWheelBoost();
    windowScroll.current?.cancel();
    element.addEventListener("scrollend", endJumpScroll, { once: true });
    window.clearTimeout(jumpScrollTimer.current);
    jumpScrollTimer.current = window.setTimeout(endJumpScroll, 2_000);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Streaming layout updates can interrupt a smooth jump before it reaches the row.
    row.scrollIntoView({ behavior: "auto", block: "center" });
    row.animate(
      reducedMotion
        ? [{ backgroundColor: "var(--muted)" }, { backgroundColor: "var(--muted)" }]
        : [
            { backgroundColor: "transparent" },
            { backgroundColor: "var(--muted)" },
            { backgroundColor: "transparent" },
          ],
      { duration: 1200 },
    );
    onScrollRequestHandled();
  }, [
    messages,
    scrollRequest,
    scrollRef,
    cancelWheelBoost,
    endJumpScroll,
    onScrollRequestHandled,
    jumpMessageId,
  ]);

  const followedRequest = useRef(followRequest);
  useLayoutEffect(() => {
    if (followedRequest.current === followRequest) return;
    followedRequest.current = followRequest;
    replyFollow.current = {
      existingLiveRows: new Set(
        messages.filter((message) => message.id.startsWith("progress:")).map(({ id }) => id),
      ),
      continuationIds: new Set(),
    };
    snapToEnd();
  }, [followRequest, messages, snapToEnd]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    const follow = replyFollow.current;
    if (element && follow && sendReceipt && (following.current || follow.held)) {
      const source = messages.find(
        (message) => message.role === "user" && message.seq === sendReceipt.seq,
      );
      if (source) {
        // A message queued behind ongoing work can start a separate run later.
        for (const run of currentRuns ?? []) {
          if (run.sourceMessageId === source.id) follow.continuationIds.add(run.id);
        }
      }
      const held = follow.held;
      const reply =
        (held && messageById.get(held.id)) ??
        messages.findLast(
          (message) =>
            message.role === "bot" &&
            message.seq > sendReceipt.seq &&
            !!message.runId &&
            (sendReceipt.runIds.includes(message.runId) ||
              follow.continuationIds.has(message.runId)) &&
            !follow.existingLiveRows.has(message.id) &&
            (!held || message.runId === held.runId) &&
            message.blocks.some(
              (block) =>
                block.kind === "text" ||
                (block.kind === "progress" && block.streaming && !block.activity),
            ),
        );
      const row = reply && element.querySelector(`[data-message-id="${CSS.escape(reply.id)}"]`);
      if (row) {
        const top = longReplyScrollTop(
          {
            top: element.getBoundingClientRect().top,
            height: element.clientHeight,
            scrollTop: element.scrollTop,
          },
          row.getBoundingClientRect(),
          Number.parseFloat(getComputedStyle(element).scrollPaddingTop) || 0,
        );
        if (top !== undefined) {
          following.current = false;
          autoScrolling.current = false;
          if (Math.abs(element.scrollTop - top) > 1) element.scrollTo({ top, behavior: "auto" });
          follow.held = { id: reply.id, runId: reply.runId, top: element.scrollTop };
          setAtEnd(false);
          return;
        }
      }
      if (!running && (reply || held)) replyFollow.current = null;
    }
    if (following.current) snapToEnd();
    // Content can grow below a reader who is not following without any scroll event.
    else if (element) setAtEnd(transcriptIsNearEnd(element));
  }, [currentRuns, messageById, messages, running, scrollRef, sendReceipt, snapToEnd]);

  useLayoutEffect(() => {
    const button = jumpButtonRef.current;
    if (atEnd && button && document.activeElement === button) {
      button.blur();
    }
  }, [atEnd]);

  const loadOlder = useCallback(() => {
    const wasFollowing = following.current;
    // Prepend must not race the messages-driven snap-to-end follow path.
    following.current = false;
    replyFollow.current = null;
    autoScrolling.current = false;
    cancelWheelBoost();
    windowScroll.current?.cancel();
    const row = firstVisibleTranscriptRow(scrollRef.current);
    const id = row?.dataset.messageId;
    if (row && id)
      setPrependAnchor({ id, top: row.getBoundingClientRect().top, cursor: olderCursor });
    const pending = onLoadOlder();
    if (!pending) return;
    return Promise.resolve(pending).catch((error) => {
      setPrependAnchor(null);
      const element = scrollRef.current;
      if (wasFollowing && element && transcriptIsNearEnd(element)) {
        following.current = true;
        setAtEnd(true);
      }
      throw error;
    });
  }, [cancelWheelBoost, olderCursor, onLoadOlder, scrollRef]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !isLinuxWebKit()) return;
    const step = () => {
      wheelRafId.current = null;
      const remaining = wheelPendingDelta.current;
      if (Math.abs(remaining) < 0.75) {
        wheelPendingDelta.current = 0;
        if (remaining !== 0) element.scrollTop += remaining;
        return;
      }
      const minChunk = Math.min(Math.abs(remaining), 14);
      const chunk = Math.sign(remaining) * Math.max(Math.abs(remaining) * 0.42, minChunk);
      const before = element.scrollTop;
      element.scrollTop = before + chunk;
      if (element.scrollTop === before) {
        wheelPendingDelta.current = 0;
        return;
      }
      wheelPendingDelta.current = remaining - chunk;
      wheelRafId.current = window.requestAnimationFrame(step);
    };
    const onWheelBoost = (event: WheelEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.deltaY === 0
      ) {
        return;
      }
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      if (shouldDelegateWheelToChild(event.target, element, event.deltaY)) return;
      if (event.deltaY < 0 && element.scrollTop <= 0) return;
      if (
        event.deltaY > 0 &&
        element.scrollTop + element.clientHeight >= element.scrollHeight - 1
      ) {
        return;
      }
      const scaled = scaleLinuxWebKitWheelDelta(
        event.deltaY,
        event.deltaMode,
        element.clientHeight,
      );
      if (scaled === 0) return;
      event.preventDefault();
      if (
        wheelPendingDelta.current !== 0 &&
        Math.sign(scaled) !== Math.sign(wheelPendingDelta.current)
      ) {
        wheelPendingDelta.current = 0;
      }
      wheelPendingDelta.current += scaled;
      if (wheelRafId.current === null) {
        wheelRafId.current = window.requestAnimationFrame(step);
      }
    };
    element.addEventListener("wheel", onWheelBoost, { passive: false });
    element.addEventListener("keydown", cancelWheelBoost, { passive: true });
    return () => {
      element.removeEventListener("wheel", onWheelBoost);
      element.removeEventListener("keydown", cancelWheelBoost);
      cancelWheelBoost();
    };
  }, [cancelWheelBoost, scrollRef]);

  useEffect(
    () => () => {
      window.clearTimeout(autoScrollTimer.current);
      window.clearTimeout(jumpScrollTimer.current);
    },
    [],
  );

  return (
    <div className="relative flex min-h-0 flex-1">
      {showSkeleton ? (
        <span role="status" className="sr-only">
          {t`Loading…`}
        </span>
      ) : null}
      <div
        ref={scrollRef}
        data-testid="transcript"
        aria-busy={showSkeleton || undefined}
        onPointerDown={(event) => {
          if (prependAnchor) setPrependAnchor(null);
          const held = replyFollow.current?.held;
          const targetMessageId =
            event.target instanceof Element
              ? event.target.closest("[data-message-id]")?.getAttribute("data-message-id")
              : null;
          if (!held || targetMessageId !== held.id) replyFollow.current = null;
          cancelWheelBoost();
          windowScroll.current?.cancel();
          lastScrollTop.current = event.currentTarget.scrollTop;
          autoScrolling.current = false;
          following.current = false;
        }}
        onTouchStart={(event) => {
          if (prependAnchor) setPrependAnchor(null);
          const held = replyFollow.current?.held;
          const targetMessageId =
            event.target instanceof Element
              ? event.target.closest("[data-message-id]")?.getAttribute("data-message-id")
              : null;
          if (!held || targetMessageId !== held.id) replyFollow.current = null;
          cancelWheelBoost();
          windowScroll.current?.cancel();
          lastScrollTop.current = event.currentTarget.scrollTop;
          autoScrolling.current = false;
          following.current = false;
        }}
        onScrollEnd={followIfNearEnd}
        onPointerUp={(event) => {
          const held = replyFollow.current?.held;
          const target = event.target;
          if (
            held &&
            event.button === 0 &&
            target instanceof Element &&
            target.closest("[data-message-id]")?.getAttribute("data-message-id") === held.id &&
            !target.closest("button, a, input, textarea, select") &&
            !window.getSelection()?.toString()
          )
            jumpToLatest();
        }}
        onWheel={(event) => {
          if (prependAnchor) setPrependAnchor(null);
          if (event.deltaY && replyFollow.current?.held) replyFollow.current = null;
          if (event.deltaY < 0) {
            replyFollow.current = null;
            windowScroll.current?.cancel();
            lastScrollTop.current = event.currentTarget.scrollTop;
            autoScrolling.current = false;
            following.current = false;
          }
        }}
        onScroll={(event) => {
          const held = replyFollow.current?.held;
          if (held) {
            // Ignore the scroll event from our own pin, including fractional pixel rounding.
            if (Math.abs(event.currentTarget.scrollTop - held.top) <= 1) return;
            replyFollow.current = null;
          }
          const scrolledDown = transcriptMovedDown(
            lastScrollTop.current,
            event.currentTarget.scrollTop,
          );
          lastScrollTop.current = event.currentTarget.scrollTop;
          const nearEnd = transcriptIsNearEnd(event.currentTarget);
          setAtEnd(nearEnd);
          // A jump scroll owns the viewport until its animation settles; its
          // own near-end crossings must not re-arm tail-following.
          if (jumpScrolling.current) return;
          if (nearEnd) {
            if (scrolledDown) following.current = true;
            if (autoScrolling.current && !windowScroll.current) {
              autoScrolling.current = false;
              window.clearTimeout(autoScrollTimer.current);
            }
          } else if (!autoScrolling.current) {
            following.current = false;
          }
        }}
        className={`rk-scroll @container/transcript isolate flex min-h-0 flex-1 flex-col gap-2 overflow-x-hidden overflow-y-auto overscroll-contain scroll-pt-5 scroll-pb-5 pt-5 pb-4 [overflow-anchor:none] md:pt-5 md:pb-5 ${TRANSCRIPT_CONTENT_PADDING}`}
        style={
          userBubble
            ? ({
                "--chat-user": userBubble.background,
                "--chat-user-foreground": userBubble.foreground,
              } as CSSProperties)
            : undefined
        }
      >
        {showSkeleton ? <TranscriptSkeleton key={loadingChat} /> : null}
        {olderCursor != null ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={loadingOlder}
            onClick={() => void loadOlder()}
            aria-label={t`Load earlier messages`}
            className="self-center text-muted-foreground"
          >
            {loadingOlder ? <Spinner aria-label={t`Loading…`} /> : null}
            {t`Load earlier messages`}
          </Button>
        ) : null}
        <VirtualChatRows
          rows={rows}
          getKey={transcriptRowKey}
          estimateRowSize={estimateRowSize}
          layoutKey={`${showSkeleton}:${olderCursor != null}`}
          renderAll={findOpen}
          startAtEnd={!jumpRowKey}
          keepKeys={keepKeys}
          scrollControllerRef={windowScroll}
        >
          {(item) => {
            if (item.kind === "voiceChat") {
              return (
                <div>
                  {item.messages[0] && separatorIds.has(item.messages[0].id) ? (
                    <TimeSeparator
                      createdAt={item.messages[0].createdAt}
                      locale={i18n.locale || "en"}
                    />
                  ) : null}
                  {voiceChatHoldsMessage(item, unreadDividerId) ? (
                    <UnreadDivider
                      afterSeparator={Boolean(
                        item.messages[0] && separatorIds.has(item.messages[0].id),
                      )}
                    />
                  ) : null}
                  <VoiceChatCard
                    group={item}
                    revealMessageId={scrollRequest?.messageId}
                    onCallBack={onCallBack}
                  />
                </div>
              );
            }
            const message = item.message;
            const peerReceipt = isPeerReceiptBlocks(message.blocks);
            const isTeammateMessage = Boolean(
              sharedWorkspace &&
                message.role === "user" &&
                currentUserId &&
                message.senderUserId &&
                message.senderUserId !== currentUserId,
            );
            const alignEnd = message.role === "user" && !isTeammateMessage;
            const messageReactions = reactionView.reactions.get(message.id);
            return (
              <>
                {separatorIds.has(message.id) ? (
                  <TimeSeparator createdAt={message.createdAt} locale={i18n.locale || "en"} />
                ) : null}
                {message.id === unreadDividerId ? (
                  <UnreadDivider afterSeparator={separatorIds.has(message.id)} />
                ) : null}
                <div
                  data-message-id={message.id}
                  className={peerReceipt ? "relative py-0.5" : "group/message relative hover:z-[1]"}
                >
                  <div
                    className={
                      peerReceipt
                        ? undefined
                        : `relative flex ${alignEnd ? "justify-end" : "justify-start"}`
                    }
                  >
                    <div
                      data-testid={peerReceipt ? undefined : "message-bubble-frame"}
                      className={
                        peerReceipt
                          ? undefined
                          : message.blocks.some(
                                (block) => block.kind === "ask" || block.kind === "mcp_approval",
                              )
                            ? "relative w-full min-w-0 max-w-xl"
                            : `relative ${message.blocks.some((block) => block.kind === "app_connect" || block.kind === "page") || pageView.pages.has(message.id) ? "w-full" : "w-fit"} min-w-0 ${bubbleFrameWidth(message.role)}`
                      }
                    >
                      <MessageView
                        artifactTarget={artifactTarget}
                        message={message}
                        sharedWorkspace={sharedWorkspace}
                        currentUserId={currentUserId}
                        isTeammate={isTeammateMessage}
                        canManageWorkspace={canManageWorkspace}
                        markedUnread={message.id === markedUnreadMessageId}
                        mentions={mentionView.mentions.get(message.id)}
                        pages={pageView.pages.get(message.id)}
                        isPageSuperseded={pageView.isSuperseded}
                        canAnswer={answerableAskIds.has(message.id)}
                        canDismiss={dismissableAskIds.has(message.id)}
                        canUseOnce={runOwnedAskIds ? runOwnedAskIds.has(message.id) : true}
                        onOpenBot={onOpenBot}
                        onOpenPeerMessages={onOpenPeerMessages}
                        peerExchange={exchanges.lines.get(message.id)}
                        onAnswer={onAnswer}
                        speakerName={
                          peerReceipt
                            ? undefined
                            : message.role === "bot"
                              ? memberName?.(message.botId)
                              : undefined
                        }
                        memberName={memberName}
                        peerBot={peerBot}
                        replyParent={
                          message.replyToMessageId
                            ? messageById.get(message.replyToMessageId)
                            : undefined
                        }
                        onJumpToMessage={jumpToMessage}
                        onRefresh={onRefresh}
                        onBotChanged={onBotChanged}
                        onAddRoutine={onAddRoutine}
                        voiceReady={voiceReady}
                        speechBlocked={speechBlocked}
                        speaking={speakingMessageId === message.id}
                        onSpeak={onSpeak}
                        onOpenComputer={onOpenComputer}
                        onOpenImportSetup={onOpenImportSetup}
                        rpc={rpc}
                        showToolActivity={showToolActivity}
                        onReply={onReply}
                        onMarkUnread={onMarkUnread}
                        onReact={onReact}
                      />
                    </div>
                  </div>
                  {!peerReceipt && messageReactions ? (
                    <div
                      data-testid="message-reactions"
                      className={cn("mt-1 flex flex-wrap gap-1", alignEnd && "justify-end")}
                    >
                      {[...messageReactions].map(([emoji, count]) => (
                        <span
                          key={emoji}
                          className="rounded-full border border-border bg-muted px-2 py-0.5 text-xs"
                        >
                          {emoji}
                          {count > 1 ? ` ${count}` : ""}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              </>
            );
          }}
        </VirtualChatRows>
        {outgoingMessages.map((message) => (
          <div
            key={message.clientNonce}
            data-testid="outgoing-message"
            className="flex flex-col items-end gap-1"
          >
            <div className={cn(bubbleFrameWidth("user"), CHAT_USER_TEXT_SURFACE)}>
              {message.text ? (
                <p className="whitespace-pre-wrap break-words">{message.text}</p>
              ) : null}
              {message.attachments.map((name, index) => (
                <p key={index} className="text-sm">
                  {name}
                </p>
              ))}
            </div>
            <span className="text-xs text-muted-foreground">
              {message.sending
                ? message.originThreadKey
                  ? t`Sending to group…`
                  : t`Sending…`
                : t`Sent`}
            </span>
          </div>
        ))}
        {running &&
        !messages.some(
          (message) => message.id.startsWith("progress:") && liveMessageComposing(message.blocks),
        ) ? (
          <ActiveBotGlyph bots={workingBots} label={workingLabel} />
        ) : null}
      </div>
      {quoteDraft ? (
        <QuoteSelectionButton
          range={quoteDraft.range}
          onQuote={() => {
            onQuote(quoteDraft.message, quoteDraft.text);
            window.getSelection()?.removeAllRanges();
            setQuoteDraft(null);
          }}
        />
      ) : null}
      <Button
        ref={jumpButtonRef}
        variant="floating"
        size="icon-lg"
        aria-label={t`Jump to latest`}
        aria-hidden={atEnd}
        tabIndex={atEnd ? -1 : 0}
        onClick={jumpToLatest}
        className={`absolute bottom-4 left-1/2 z-20 -translate-x-1/2 shadow-md transition-[opacity,transform,background-color] duration-200 ease-[cubic-bezier(.22,1,.36,1)] motion-reduce:transition-none ${
          atEnd ? "pointer-events-none translate-y-2 opacity-0" : "translate-y-0 opacity-100"
        }`}
      >
        <ArrowDown strokeWidth={1.8} className="size-[17px]" />
      </Button>
    </div>
  );
});

/**
 * Floating Quote action anchored to the selection's bounding rect. Measures
 * itself after mount so it can flip below the selection when there is no room
 * above and stay clamped inside the viewport; re-anchors on scroll/resize.
 */
