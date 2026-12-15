export function transcriptIsNearEnd(
  element: Pick<HTMLElement, "scrollHeight" | "scrollTop" | "clientHeight">,
): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight < 80;
}

export function transcriptCanSnapAfterFrame(
  element: Pick<HTMLElement, "scrollTop"> | null,
  queuedElement: Pick<HTMLElement, "scrollTop">,
  queuedScrollTop: number,
): boolean {
  return element === queuedElement && queuedElement.scrollTop === queuedScrollTop;
}

export function transcriptMovedDown(previousScrollTop: number | null, scrollTop: number): boolean {
  return previousScrollTop !== null && scrollTop >= previousScrollTop;
}

/** Where to pin an answer that extends past the part of the viewport below the header. */
export function longReplyScrollTop(
  viewport: { top: number; height: number; scrollTop: number },
  reply: { top: number; height: number },
  topInset: number,
): number | undefined {
  if (viewport.height <= topInset || reply.height <= viewport.height - topInset) return;
  return Math.max(0, viewport.scrollTop + reply.top - viewport.top - topInset);
}

/**
 * The first message row at or below the scroll position: the anchor a prepend
 * must hold steady. Content appended at the bottom moves no row, so anchoring
 * on the row keeps the adjustment free of that growth.
 */
export function firstVisibleTranscriptRow(
  element: Pick<HTMLElement, "querySelectorAll" | "getBoundingClientRect"> | null,
): HTMLElement | null {
  if (!element) return null;
  const top = element.getBoundingClientRect().top;
  for (const row of element.querySelectorAll<HTMLElement>("[data-message-id]")) {
    if (row.getBoundingClientRect().bottom > top) return row;
  }
  return null;
}

export type EstimatedTranscriptRow =
  | { kind: "voiceChat" }
  | {
      kind: "message";
      message: {
        role: string;
        blocks: ReadonlyArray<{
          kind: string;
          text?: string;
          steps?: readonly unknown[];
        }>;
      };
    };

/**
 * Fast O(1)-style height estimate for virtualized chat rows before DOM measurement,
 * preventing huge layout deltas on multi-paragraph markdown and table replies.
 */
export function estimateTranscriptRowHeight(
  item: EstimatedTranscriptRow,
  options?: {
    hasSeparator?: boolean;
    hasUnreadDivider?: boolean;
    showToolActivity?: boolean;
  },
): number {
  const extra = (options?.hasSeparator ? 36 : 0) + (options?.hasUnreadDivider ? 36 : 0);
  if (item.kind === "voiceChat") return 120 + extra;

  const { role, blocks } = item.message;
  const lineWidth = role === "user" ? 50 : 58;
  let contentHeight = 0;
  let hasTextBubble = false;

  for (const block of blocks) {
    if (block.kind === "text" || block.kind === "progress") {
      hasTextBubble = true;
      const text = block.text ?? "";
      let lines = 1;
      let tableLines = 0;
      let col = 0;
      let atLineStart = true;
      for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        if (code === 10) {
          lines += 1;
          col = 0;
          atLineStart = true;
        } else {
          if (atLineStart) {
            if (code === 124) tableLines += 1;
            if (code !== 32 && code !== 9) atLineStart = false;
          }
          col += 1;
          if (col >= lineWidth) {
            lines += 1;
            col = 0;
          }
        }
      }
      contentHeight += lines * 22 + tableLines * 12;
    } else if (block.kind === "steps") {
      if (options?.showToolActivity) contentHeight += 48;
    } else if (
      block.kind === "ask" ||
      block.kind === "mcp_approval" ||
      block.kind === "choice" ||
      block.kind === "app_connect" ||
      block.kind === "import_setup" ||
      block.kind === "subagent"
    ) {
      contentHeight += 180;
    } else if (block.kind === "image" || block.kind === "chart" || block.kind === "page") {
      contentHeight += 260;
    } else if (block.kind === "file") {
      contentHeight += 72;
    } else if (
      block.kind === "handoff" ||
      block.kind === "meta" ||
      block.kind === "channel_message" ||
      block.kind === "child_bot" ||
      block.kind === "bot_message_sent" ||
      block.kind === "bot_message_received"
    ) {
      contentHeight += 40;
    }
  }

  const padding = hasTextBubble ? (role === "user" ? 28 : 44) : 16;
  const total = Math.round(contentHeight + padding + extra);
  return Math.max(44, Math.min(4_500, total));
}

/**
 * Identify Linux WebKitGTK (Tauri/Epiphany) so wheel sensitivity compensation
 * never alters Chromium, Firefox, macOS/iOS WebKit, Windows, Android, or jsdom.
 */
export function isLinuxWebKit(
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
): boolean {
  return (
    /Linux/i.test(userAgent) &&
    /AppleWebKit\//i.test(userAgent) &&
    !/Chrome\/|Chromium\/|Edg\/|OPR\/|Android|jsdom/i.test(userAgent)
  );
}

/** Convert DOM wheel deltas (line, page, or pixel mode) into pixel units. */
export function normalizeWheelDeltaY(
  deltaY: number,
  deltaMode: number,
  pageHeight: number,
): number {
  if (deltaMode === 1) return deltaY * 40;
  if (deltaMode === 2) return deltaY * Math.max(pageHeight, 100);
  return deltaY;
}

/**
 * Boost WebKitGTK's small GTK3 wheel steps (~40-53px/notch) to match desktop Chromium feel,
 * tapering large single-event ticks and capping step size relative to viewport height.
 */
export function scaleLinuxWebKitWheelDelta(
  deltaY: number,
  deltaMode: number,
  pageHeight: number,
): number {
  const raw = normalizeWheelDeltaY(deltaY, deltaMode, pageHeight);
  if (!Number.isFinite(raw) || raw === 0) return 0;
  const abs = Math.abs(raw);
  const boosted = abs <= 60 ? abs * 2.5 : 60 * 2.5 + (abs - 60) * 1.5;
  const maxStep = Math.max(260, Math.max(pageHeight, 100) * 0.75);
  return Math.sign(raw) * Math.min(boosted, maxStep);
}

/** Return true when a scrollable descendant inside `scroller` can still consume `deltaY`. */
export function shouldDelegateWheelToChild(
  target: EventTarget | null,
  scroller: HTMLElement,
  deltaY: number,
): boolean {
  let node: Element | null = target instanceof Element ? target : null;
  while (node && node !== scroller) {
    if (node instanceof HTMLElement) {
      const overflowY = getComputedStyle(node).overflowY;
      if (
        (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") &&
        node.scrollHeight > node.clientHeight + 1
      ) {
        if (deltaY < 0 && node.scrollTop > 0) return true;
        if (deltaY > 0 && node.scrollTop + node.clientHeight < node.scrollHeight - 1) return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}
