// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// @vitest-environment jsdom

import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatWindowScroll } from "./virtual-chat-rows";
import { VirtualChatRows } from "./virtual-chat-rows";

type ObserverInstance = {
  callback: ResizeObserverCallback;
  targets: Set<Element>;
};

let observers: ObserverInstance[] = [];
let rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
let nextRafId = 1;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  observers = [];
  rafQueue = [];
  nextRafId = 1;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class MockResizeObserver implements ResizeObserver {
      private entry: ObserverInstance;
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, targets: new Set() };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.targets.add(target);
      }
      unobserve(target: Element) {
        this.entry.targets.delete(target);
      }
      disconnect() {
        this.entry.targets.clear();
      }
    },
  );
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextRafId++;
    rafQueue.push({ id, cb });
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    rafQueue = rafQueue.filter((item) => item.id !== id);
  });
  HTMLElement.prototype.scrollTo = function (options?: ScrollToOptions | number, y?: number) {
    const top = typeof options === "number" ? y : options?.top;
    if (typeof top === "number") this.scrollTop = Math.max(0, top);
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function flushFrames(maxPasses = 6) {
  act(() => {
    for (let pass = 0; pass < maxPasses && rafQueue.length > 0; pass += 1) {
      const batch = rafQueue.splice(0, rafQueue.length);
      for (const frame of batch) frame.cb(performance.now());
    }
  });
}

function triggerResize(target: Element, height: number) {
  act(() => {
    for (const observer of observers) {
      if (!observer.targets.has(target)) continue;
      observer.callback(
        [
          {
            target,
            borderBoxSize: [{ blockSize: height, inlineSize: 400 }],
            contentRect: {
              width: 400,
              height,
              top: 0,
              left: 0,
              bottom: height,
              right: 400,
              x: 0,
              y: 0,
              toJSON: () => ({}),
            },
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      );
    }
  });
  flushFrames();
}

function setupList(heights: Map<number, number>) {
  const rows = Array.from({ length: 45 }, (_, index) => ({ id: `row-${index}` }));
  const scrollController = { current: null as ChatWindowScroll | null };
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    const attr = this.getAttribute("data-index");
    if (attr !== null) return heights.get(Number(attr)) ?? 80;
    return 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.dataset.testid === "scroller" ? 500 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.dataset.testid === "scroller" ? 4_000 : 0;
  });
  let scroller!: HTMLDivElement;
  act(() => {
    root.render(
      <div
        ref={(node) => {
          if (node) scroller = node;
        }}
        data-testid="scroller"
      >
        <VirtualChatRows
          rows={rows}
          getKey={(row) => row.id}
          scrollControllerRef={scrollController}
        >
          {(row) => <div>{row.id}</div>}
        </VirtualChatRows>
      </div>,
    );
  });
  flushFrames(8);
  return scroller;
}

describe("VirtualChatRows scroll stability", () => {
  it("never pulls scrollTop upward when scrolling down past shorter or shrunken rows", () => {
    const heights = new Map<number, number>();
    for (let i = 0; i < 45; i++) heights.set(i, 40);
    const scroller = setupList(heights);

    // Move up into history so top rows mount and establish scrollOffset.
    act(() => {
      scroller.scrollTop = 1_200;
      scroller.dispatchEvent(new Event("scroll"));
    });
    flushFrames();

    // Start scrolling down: scrollDirection becomes "forward".
    act(() => {
      scroller.scrollTop = 1_320;
      scroller.dispatchEvent(new Event("scroll"));
    });
    flushFrames();

    const mountedRows = [...scroller.querySelectorAll<HTMLElement>("[data-chat-row]")];
    // The first mounted row sits in top overscan (above scrollOffset) when scrolled to 1,320.
    const aboveFoldRow = mountedRows[0];
    expect(aboveFoldRow).toBeDefined();
    expect(mountedRows.length).toBeLessThan(45);

    // A short 40px row (delta = -40 from 80px estimate) or a row shrinking from 240px -> 40px
    // arrives via deferred ResizeObserver while scrolling forward.
    triggerResize(aboveFoldRow!, 240);
    expect(scroller.scrollTop).toBe(1_320);
    triggerResize(aboveFoldRow!, 40);
    expect(scroller.scrollTop).toBe(1_320);
  });

  it("compensates above-fold first-time expansion relative to live scrollTop when scrolling up", () => {
    const heights = new Map<number, number>();
    for (let i = 0; i < 45; i++) heights.set(i, 80);
    const scroller = setupList(heights);

    // Move to 1,400 (rows ~11..30 mounted), then scroll up to 1,000 ("backward") so row 8 mounts fresh.
    act(() => {
      scroller.scrollTop = 1_400;
      scroller.dispatchEvent(new Event("scroll"));
      heights.set(8, 240);
      scroller.scrollTop = 1_000;
      scroller.dispatchEvent(new Event("scroll"));
    });
    flushFrames();

    const targetRow = scroller.querySelector<HTMLElement>('[data-index="8"]');
    expect(targetRow).toBeDefined();

    // First measurement expands row 8 from 80 -> 240 (+160) while user is scrolling up.
    triggerResize(targetRow!, 240);
    expect(scroller.scrollTop).toBe(1_160);
  });

  it("caches initial row height immediately while scrolling so unmounting preserves downstream offsets", () => {
    const heights = new Map<number, number>();
    for (let i = 0; i < 45; i++) heights.set(i, 80);
    const scroller = setupList(heights);

    // Move to 1,400 so rows ~10..27 are mounted and row 8 is unmounted.
    act(() => {
      scroller.scrollTop = 1_400;
      scroller.dispatchEvent(new Event("scroll"));
    });
    flushFrames();
    expect(scroller.querySelector('[data-index="8"]')).toBeNull();

    // Give row 8 a 142px height (+62 over the 80px estimate) and scroll up while isScrolling is true.
    act(() => {
      heights.set(8, 142);
      scroller.scrollTop = 1_000;
      scroller.dispatchEvent(new Event("scroll"));
    });
    flushFrames();
    expect(scroller.querySelector('[data-index="8"]')).not.toBeNull();

    // Scroll back down before any ResizeObserver fires so row 8 unmounts again.
    act(() => {
      scroller.scrollTop = 1_500;
      scroller.dispatchEvent(new Event("scroll"));
    });
    flushFrames();
    expect(scroller.querySelector('[data-index="8"]')).toBeNull();

    // The first mounted row after row 8 should keep the +62px offset from row 8's 142px height.
    const firstMounted = scroller.querySelector<HTMLElement>("[data-chat-row]");
    expect(firstMounted).not.toBeNull();
    const firstIndex = Number(firstMounted!.dataset.index);
    expect(firstIndex).toBeGreaterThan(8);
    expect(firstMounted!.style.marginTop).toBe(`${firstIndex * 88 + 62}px`);
  });
});
