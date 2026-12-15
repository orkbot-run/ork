// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { Range, VirtualItem, Virtualizer } from "@tanstack/react-virtual";
import { defaultRangeExtractor, elementScroll, useVirtualizer } from "@tanstack/react-virtual";
import type { ReactNode, RefObject } from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

const OVERSCAN = 6;
const WINDOW_THRESHOLD = 32;
const INITIAL_RECT = { width: 0, height: 600 };
const DEFAULT_ROW_ESTIMATE = 80;
const WHEEL_HOLD_IDLE_MS = 220;
const WHEEL_HOLD_BOUNDARY_MARGIN = 300;

/**
 * Compensate positive growth above the viewport even while scrolling down so expanding
 * unmeasured or resized messages never push visible content downward (teleporting the reader
 * up). Never pull `scrollTop` upward (`delta < 0`) during a forward scroll.
 */
function shouldAdjustScrollOnItemResize(
  item: VirtualItem,
  delta: number,
  instance: Virtualizer<HTMLElement, HTMLElement>,
): boolean {
  const scrollOffset = instance.scrollOffset ?? 0;
  const isFirstMeasure = !instance.itemSizeCache.has(item.key);
  if (instance.scrollDirection === "forward") {
    if (delta < 0) return false;
    return isFirstMeasure ? item.start < scrollOffset : item.end <= scrollOffset;
  }
  if (isFirstMeasure) {
    return item.start < scrollOffset;
  }
  return item.end <= scrollOffset && instance.scrollDirection !== "backward";
}

export type ChatWindowScroll = {
  toEnd: (behavior: "auto" | "smooth") => void;
  cancel: () => void;
};

/** Measure whole message rows, including dividers, and keep unmounted rows' space cleanly positioned. */
export function VirtualChatRows<Row>({
  rows,
  getKey,
  estimateRowSize,
  layoutKey,
  renderAll = false,
  startAtEnd = true,
  keepKeys,
  gap = 8,
  scrollControllerRef,
  children,
}: {
  rows: readonly Row[];
  getKey: (row: Row) => string;
  estimateRowSize?: (row: Row) => number;
  layoutKey?: string;
  renderAll?: boolean;
  startAtEnd?: boolean;
  keepKeys?: readonly (string | undefined)[];
  gap?: number;
  scrollControllerRef?: RefObject<ChatWindowScroll | null>;
  children: (row: Row) => ReactNode;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const positioned = useRef(false);
  const [scrollMargin, setScrollMargin] = useState(0);
  const [focusedKey, setFocusedKey] = useState<string>();
  const hasRows = rows.length > 0;
  const enabled = rows.length > WINDOW_THRESHOLD;
  const windowed = enabled && !renderAll;
  const keys = useMemo(() => rows.map(getKey), [rows, getKey]);
  const indexes = useMemo(() => new Map(keys.map((key, index) => [key, index])), [keys]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const estimateRowSizeRef = useRef(estimateRowSize);
  estimateRowSizeRef.current = estimateRowSize;
  const estimateRowHeight = useCallback((index: number) => {
    const row = rowsRef.current[index];
    const estimator = estimateRowSizeRef.current;
    if (!row || !estimator) return DEFAULT_ROW_ESTIMATE;
    const estimated = estimator(row);
    return Number.isFinite(estimated) && estimated > 0
      ? Math.round(estimated)
      : DEFAULT_ROW_ESTIMATE;
  }, []);
  const getItemKey = useCallback((index: number) => keys[index]!, [keys]);
  const getScrollElement = useCallback(() => listRef.current?.parentElement ?? null, []);
  const [, forceSyncRender] = useReducer((count: number) => count + 1, 0);
  const inReactLifecycleRef = useRef(false);
  const holdOffsetRef = useRef(0);
  const wheelActiveRef = useRef(false);
  const flushHoldOffset = useCallback((element: HTMLElement | null) => {
    const hold = holdOffsetRef.current;
    if (!element || hold === 0) return;
    holdOffsetRef.current = 0;
    const nextTop = Math.max(0, element.scrollTop + hold);
    if (hold > 0 && !inReactLifecycleRef.current) {
      // Expand container height before increasing scrollTop so writes near the bottom never clamp.
      flushSync(forceSyncRender);
      element.scrollTop = nextTop;
      return;
    }
    element.scrollTop = nextTop;
    if (!inReactLifecycleRef.current) {
      flushSync(forceSyncRender);
    } else {
      forceSyncRender();
    }
  }, []);
  const initialOffset = useCallback(() => {
    if (positioned.current) {
      return (listRef.current?.parentElement?.scrollTop ?? 0) + holdOffsetRef.current;
    }
    if (!startAtEnd) return 0;
    let total = 0;
    for (let index = 0; index < rowsRef.current.length; index += 1) {
      total += estimateRowHeight(index) + (index > 0 ? gap : 0);
    }
    return Math.max(0, total - INITIAL_RECT.height);
  }, [estimateRowHeight, gap, startAtEnd]);
  const onVirtualizerChange = useCallback((_instance: unknown, sync: boolean) => {
    if (sync && !inReactLifecycleRef.current) {
      flushSync(forceSyncRender);
    }
  }, []);
  const observeElementOffset = useCallback(
    (
      instance: Virtualizer<HTMLElement, HTMLElement>,
      cb: (offset: number, isScrolling: boolean) => void,
    ) => {
      const element = instance.scrollElement;
      const targetWindow = instance.targetWindow;
      if (!element || !targetWindow) return;
      const registerScrollend = Boolean(
        instance.options.useScrollendEvent && "onscrollend" in targetWindow,
      );
      let resetTimer: number | undefined;
      const readOffset = () => {
        const hold = holdOffsetRef.current;
        if (hold === 0) return element.scrollTop;
        const elTop = element.scrollTop;
        const virtualTop = elTop + hold;
        if (
          elTop <= WHEEL_HOLD_BOUNDARY_MARGIN ||
          virtualTop <= WHEEL_HOLD_BOUNDARY_MARGIN ||
          elTop + element.clientHeight >= element.scrollHeight - WHEEL_HOLD_BOUNDARY_MARGIN
        ) {
          flushHoldOffset(element);
          return element.scrollTop;
        }
        return virtualTop;
      };
      const onScroll = () => {
        const offset = readOffset();
        if (!registerScrollend) {
          targetWindow.clearTimeout(resetTimer);
          resetTimer = targetWindow.setTimeout(
            () => cb(readOffset(), false),
            instance.options.isScrollingResetDelay ?? 150,
          );
        }
        cb(offset, true);
      };
      const onScrollEnd = () => {
        cb(readOffset(), false);
      };
      element.addEventListener("scroll", onScroll, { passive: true });
      if (registerScrollend) {
        element.addEventListener("scrollend", onScrollEnd, { passive: true });
      }
      return () => {
        element.removeEventListener("scroll", onScroll);
        if (registerScrollend) {
          element.removeEventListener("scrollend", onScrollEnd);
        }
        targetWindow.clearTimeout(resetTimer);
      };
    },
    [flushHoldOffset],
  );
  const scrollToFn = useCallback(
    (
      offset: number,
      options: { adjustments?: number; behavior?: ScrollBehavior },
      instance: Virtualizer<HTMLElement, HTMLElement>,
    ) => {
      const element = instance.scrollElement;
      if (element && options.adjustments && options.behavior !== "smooth") {
        const hold = holdOffsetRef.current;
        const liveElementTop = element.scrollTop;
        const liveVirtualTop = liveElementTop + hold;
        const nextVirtualTop = liveVirtualTop + options.adjustments;
        const canHoldDuringWheel =
          wheelActiveRef.current &&
          liveElementTop > WHEEL_HOLD_BOUNDARY_MARGIN &&
          nextVirtualTop > WHEEL_HOLD_BOUNDARY_MARGIN &&
          liveElementTop + element.clientHeight < element.scrollHeight - WHEEL_HOLD_BOUNDARY_MARGIN;
        if (canHoldDuringWheel) {
          holdOffsetRef.current = hold + options.adjustments;
          // virtual-core's applyScrollAdjustment immediately adds options.adjustments
          // to instance.scrollOffset, keeping it aligned with liveElementTop + nextHold.
          instance.scrollOffset = liveVirtualTop;
          return;
        }
        holdOffsetRef.current = 0;
        const nextElementTop = Math.max(0, nextVirtualTop);
        element.scrollTop = nextElementTop;
        // virtual-core adds options.adjustments right after scrollToFn returns.
        instance.scrollOffset = nextElementTop - options.adjustments;
        return;
      }
      if (element && holdOffsetRef.current !== 0) {
        const hold = holdOffsetRef.current;
        holdOffsetRef.current = 0;
        if (!inReactLifecycleRef.current) {
          flushSync(forceSyncRender);
        } else {
          forceSyncRender();
        }
        element.scrollTop = Math.max(0, element.scrollTop + hold);
      }
      elementScroll(offset, options, instance);
    },
    [],
  );
  const rangeExtractor = useCallback(
    (range: Range) => {
      const visible = new Set(defaultRangeExtractor(range));
      for (const key of [focusedKey, ...(keepKeys ?? [])]) {
        const index = key === undefined ? undefined : indexes.get(key);
        if (index !== undefined) visible.add(index);
      }
      return [...visible].sort((left, right) => left - right);
    },
    [focusedKey, keepKeys, indexes],
  );

  useLayoutEffect(() => {
    const scroller = getScrollElement();
    const list = listRef.current;
    if (!enabled || !scroller || !list) return;
    const measure = () => {
      setScrollMargin(
        Math.max(
          0,
          list.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top +
            scroller.scrollTop -
            scroller.clientTop,
        ),
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    for (let header = list.previousElementSibling; header; header = header.previousElementSibling) {
      observer.observe(header);
    }
    return () => observer.disconnect();
  }, [enabled, getScrollElement, layoutKey]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    enabled,
    getScrollElement,
    getItemKey,
    estimateSize: estimateRowHeight,
    initialOffset,
    initialRect: INITIAL_RECT,
    scrollMargin,
    anchorTo: "end",
    // The main transcript owns tail-following and can deliberately keep a
    // jump close to the end pinned to its message instead of the tail.
    scrollEndThreshold: scrollControllerRef ? -1 : 1,
    scrollToFn,
    observeElementOffset,
    useFlushSync: false,
    onChange: onVirtualizerChange,
    useAnimationFrameWithResizeObserver: true,
    overscan: OVERSCAN,
    rangeExtractor,
    gap,
  });
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = shouldAdjustScrollOnItemResize;
  const measureRowRef = useCallback(
    (node: HTMLDivElement | null) => {
      const wasInLifecycle = inReactLifecycleRef.current;
      inReactLifecycleRef.current = true;
      try {
        virtualizer.measureElement(node);
      } finally {
        inReactLifecycleRef.current = wasInLifecycle;
      }
    },
    [virtualizer],
  );
  useLayoutEffect(() => {
    if (!windowed || !scrollControllerRef) return;
    scrollControllerRef.current = {
      toEnd: (behavior) => virtualizer.scrollToEnd({ behavior }),
      cancel: virtualizer.cancelScroll,
    };
    return () => {
      scrollControllerRef.current = null;
    };
  }, [scrollControllerRef, virtualizer, windowed]);
  useLayoutEffect(() => {
    if (positioned.current || !hasRows) return;
    positioned.current = true;
    // The first committed layout gives the browser a scroll range before all
    // visible rows have been measured. Reconcile the end without triggering flushSync.
    if (windowed && startAtEnd) {
      const wasInLifecycle = inReactLifecycleRef.current;
      inReactLifecycleRef.current = true;
      try {
        virtualizer.scrollToEnd();
      } finally {
        inReactLifecycleRef.current = wasInLifecycle;
      }
    }
  }, [hasRows, startAtEnd, virtualizer, windowed]);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!windowed || !list) return;
    const unmeasured: Array<{ index: number; key: string; height: number }> = [];
    for (const child of list.children) {
      if (!(child instanceof HTMLElement)) continue;
      const attr = child.getAttribute("data-index");
      if (attr === null) continue;
      const index = Number(attr);
      if (index < 0 || index >= keys.length) continue;
      const key = keys[index]!;
      if (virtualizer.itemSizeCache.has(key)) continue;
      const height = child.offsetHeight;
      if (height > 0) unmeasured.push({ index, key, height });
    }
    if (unmeasured.length === 0) return;
    const wasInLifecycle = inReactLifecycleRef.current;
    inReactLifecycleRef.current = true;
    try {
      for (const { index, key, height } of unmeasured) {
        virtualizer.resizeItem(index, height);
        if (!virtualizer.itemSizeCache.has(key)) {
          virtualizer.itemSizeCache.set(key, height);
        }
        virtualizer.getTotalSize();
      }
    } finally {
      inReactLifecycleRef.current = wasInLifecycle;
    }
  });
  useEffect(() => {
    if (!windowed) return;
    const scroller = getScrollElement();
    if (!scroller) return;
    let idleTimer: number | undefined;
    const finishWheel = () => {
      window.clearTimeout(idleTimer);
      wheelActiveRef.current = false;
      flushHoldOffset(scroller);
    };
    const onWheel = () => {
      wheelActiveRef.current = true;
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(finishWheel, WHEEL_HOLD_IDLE_MS);
    };
    scroller.addEventListener("wheel", onWheel, { passive: true });
    scroller.addEventListener("pointerdown", finishWheel, { passive: true });
    scroller.addEventListener("keydown", finishWheel, { passive: true });
    return () => {
      window.clearTimeout(idleTimer);
      scroller.removeEventListener("wheel", onWheel);
      scroller.removeEventListener("pointerdown", finishWheel);
      scroller.removeEventListener("keydown", finishWheel);
      wheelActiveRef.current = false;
      const hold = holdOffsetRef.current;
      if (hold !== 0) {
        holdOffsetRef.current = 0;
        scroller.scrollTop = Math.max(0, scroller.scrollTop + hold);
      }
    };
  }, [enabled, flushHoldOffset, getScrollElement, windowed]);
  useLayoutEffect(() => {
    if (windowed) return;
    const hold = holdOffsetRef.current;
    if (hold === 0) return;
    holdOffsetRef.current = 0;
    const scroller = getScrollElement();
    if (scroller) {
      scroller.scrollTop = Math.max(0, scroller.scrollTop + hold);
    }
  }, [getScrollElement, windowed]);
  if (!hasRows) return null;

  const holdOffset = windowed ? holdOffsetRef.current : 0;
  const windowRows = windowed ? virtualizer.getVirtualItems() : [];

  return (
    <div
      ref={listRef}
      className={windowed ? "relative shrink-0" : "flex shrink-0 flex-col"}
      style={
        windowed ? { height: Math.max(0, virtualizer.getTotalSize() - holdOffset) } : undefined
      }
      data-chat-window={windowed ? "virtual" : "expanded"}
      onFocusCapture={(event) => {
        setFocusedKey(event.target.closest<HTMLElement>("[data-chat-row]")?.dataset.chatRow);
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocusedKey(undefined);
      }}
    >
      {windowed
        ? windowRows.map(({ index, start }) => (
            <div
              key={keys[index]}
              ref={enabled ? measureRowRef : undefined}
              data-index={index}
              data-chat-row={keys[index]}
              className="absolute inset-x-0 flex min-w-0 flex-col gap-2"
              style={{
                top:
                  holdOffset === 0
                    ? Math.max(0, start - scrollMargin)
                    : start - scrollMargin - holdOffset,
              }}
            >
              {children(rows[index]!)}
            </div>
          ))
        : rows.map((row, index) => (
            <div
              key={keys[index]}
              ref={enabled ? measureRowRef : undefined}
              data-index={index}
              data-chat-row={keys[index]}
              className="flex min-w-0 flex-col gap-2"
              style={{ marginTop: index === 0 ? 0 : gap }}
            >
              {children(row)}
            </div>
          ))}
    </div>
  );
}
