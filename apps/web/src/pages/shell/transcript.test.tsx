// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// The response paint regression check is an Ork addition. See LICENSE.md.

// @vitest-environment jsdom
import type { ThreadMessage } from "@orkbot/contracts";
import { foldPeerReplies } from "@orkbot/core";
import type { ComponentProps, ReactNode, RefObject } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markAfterPaint } from "../../lib/performance";
import { rpc } from "../../lib/rpc";
import { Transcript } from "./transcript";

const stableT = (strings: TemplateStringsArray, ...values: unknown[]) =>
  String.raw(strings, ...values);

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: stableT }),
}));

vi.mock("@lingui/core/macro", () => ({
  plural: (count: number, forms: { one: string; other: string }) =>
    (count === 1 ? forms.one : forms.other).replace("#", String(count)),
}));

vi.mock("../../lib/rpc", () => ({ rpc: {} }));
vi.mock("../../lib/performance", () => ({ markAfterPaint: vi.fn() }));

let container: HTMLDivElement;
let root: Root;
let scrollRef: RefObject<HTMLDivElement | null>;

beforeEach(() => {
  vi.mocked(markAfterPaint).mockClear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  HTMLElement.prototype.scrollTo = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  scrollRef = { current: container };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let seq = 0;
function at(minutes: number) {
  return new Date(2026, 0, 1, 10, minutes).toISOString();
}

function textMessage(id: string, role: "user" | "bot", text: string): ThreadMessage {
  seq += 1;
  return {
    id,
    threadId: "thread",
    seq,
    role,
    createdAt: at(seq),
    blocks: [{ kind: "text", text }],
  };
}

function liveMessage(text: string): ThreadMessage {
  return {
    id: "progress:run",
    threadId: "thread",
    seq: 9999,
    role: "bot",
    createdAt: at(120),
    blocks: [{ kind: "progress", text }],
  };
}

function history(): ThreadMessage[] {
  return [
    textMessage("m1", "user", "Book a weekend in the mountains"),
    textMessage("m2", "bot", "Looking at cabins near Zakopane"),
    textMessage("m3", "bot", "Atlas will pick the dates"),
    textMessage("m4", "user", "Sounds good"),
  ];
}

function baseProps(messages: readonly ThreadMessage[]): ComponentProps<typeof Transcript> {
  return {
    scrollRef,
    scrollRequest: null,
    onScrollRequestHandled: vi.fn(),
    followRequest: 0,
    artifactTarget: { botId: "bot" },
    transcript: foldPeerReplies(messages, { includePeerReceipts: true }),
    showToolActivity: false,
    olderCursor: null,
    unreadAfterSeq: null,
    loadingOlder: false,
    answerableAskIds: new Set<string>(),
    dismissableAskIds: new Set<string>(),
    running: true,
    workingBots: [{ botId: "bot", color: "orange", status: "running" }],
    onLoadOlder: vi.fn(),
    onOpenBot: vi.fn(),
    onAnswer: vi.fn(),
    onReply: vi.fn(),
    onMarkUnread: vi.fn(),
    onQuote: vi.fn(),
    onReact: vi.fn(),
    onJumpToMessage: vi.fn(),
    onOpenPeerMessages: vi.fn(),
    peerBot: () => ({ name: "Atlas", color: "orange" }),
    onRefresh: vi.fn(),
    onBotChanged: vi.fn(),
    onAddRoutine: vi.fn(),
    voiceReady: false,
    speakingMessageId: null,
    onSpeak: vi.fn(),
    onOpenComputer: vi.fn(),
    rpc,
  };
}

function render(props: ComponentProps<typeof Transcript>) {
  act(() => root.render(<Transcript {...props} />));
}

it("drops the quote pill when a streaming edit replaces the selected nodes", async () => {
  Range.prototype.getBoundingClientRect = () =>
    ({ top: 0, bottom: 0, left: 0, width: 0 }) as DOMRect;
  const historyMessages = history();
  const props = baseProps([...historyMessages, liveMessage("Drafting")]);
  render(props);
  const row = container.querySelector<HTMLElement>('[data-message-id="m2"]')!;
  const select = (needle: string) => {
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text | null;
    while (node && !node.textContent?.includes(needle)) node = walker.nextNode() as Text | null;
    if (!node) throw new Error(`needle ${needle} not found`);
    const range = document.createRange();
    range.setStart(node, node.textContent!.indexOf(needle));
    range.setEnd(node, node.textContent!.indexOf(needle) + needle.length);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    act(() => {
      document.dispatchEvent(new Event("selectionchange"));
    });
  };

  select("cabins near");
  expect(document.querySelector("[data-quote-selection]")).not.toBeNull();
  const range = window.getSelection()!.getRangeAt(0);
  expect(range.collapsed).toBe(false);

  // The stream rewrites the message with new markdown structure, replacing
  // the nodes the selection covered.
  const rewritten = historyMessages.map((message) =>
    message.id === "m2"
      ? {
          ...message,
          blocks: [{ kind: "text" as const, text: "Looking at **cabins** near Zakopane" }],
        }
      : message,
  );
  render({
    ...props,
    transcript: foldPeerReplies([...rewritten, liveMessage("Drafting")], {
      includePeerReceipts: true,
    }),
  });

  expect(window.getSelection()!.getRangeAt(0).collapsed).toBe(true);
  expect(document.querySelector("[data-quote-selection]")).toBeNull();
});

it("drops the quote pill when an edit removes only one end of the selection", async () => {
  Range.prototype.getBoundingClientRect = () =>
    ({ top: 0, bottom: 0, left: 0, width: 0 }) as DOMRect;
  const messages = history().map((message) =>
    message.id === "m2"
      ? {
          ...message,
          blocks: [{ kind: "text" as const, text: "Looking at **cabins** near Zakopane" }],
        }
      : message,
  );
  const props = baseProps([...messages, liveMessage("Drafting")]);
  render(props);
  const row = container.querySelector<HTMLElement>('[data-message-id="m2"]')!;
  const textNode = (needle: string) => {
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text | null;
    while (node && !node.textContent?.includes(needle)) node = walker.nextNode() as Text | null;
    if (!node) throw new Error(`needle ${needle} not found`);
    return node;
  };
  const start = textNode("Looking at");
  const end = textNode("near Zakopane");
  const range = document.createRange();
  range.setStart(start, start.textContent!.indexOf("at"));
  range.setEnd(end, end.textContent!.indexOf("near") + "near".length);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  act(() => {
    document.dispatchEvent(new Event("selectionchange"));
  });
  expect(document.querySelector("[data-quote-selection]")).not.toBeNull();

  // An edit replaces only the node holding the start: the range moves without collapsing.
  start.remove();
  render({
    ...props,
    transcript: foldPeerReplies([...messages, liveMessage("Drafting more")], {
      includePeerReceipts: true,
    }),
  });

  expect(window.getSelection()!.getRangeAt(0).collapsed).toBe(false);
  expect(document.querySelector("[data-quote-selection]")).toBeNull();
});

it("shows the outgoing bubble and attachment names with a sending state", () => {
  render({
    ...baseProps([]),
    outgoingMessages: [
      {
        clientNonce: "nonce",
        threadKey: "bot",
        spaceId: undefined,
        userId: undefined,
        text: "A message in flight",
        attachments: ["notes.txt"],
        sending: true,
      },
    ],
  });
  const bubble = container.querySelector('[data-testid="outgoing-message"]');
  expect(bubble?.textContent).toContain("A message in flight");
  expect(bubble?.textContent).toContain("notes.txt");
  expect(bubble?.textContent).toContain("Sending…");
  expect(bubble?.querySelector("button")).toBeNull();
});

it("marks local outgoing paint and new agent output without counting loaded history", () => {
  const old = textMessage("history", "bot", "Old reply");
  const props = baseProps([old]);
  render(props);
  expect(markAfterPaint).not.toHaveBeenCalled();
  const outgoingMessages = [
    {
      clientNonce: "nonce",
      threadKey: "bot",
      spaceId: undefined,
      userId: undefined,
      text: "New question",
      attachments: [],
      sending: true,
    },
  ];
  render({ ...props, followRequest: 1, outgoingMessages });
  expect(markAfterPaint).toHaveBeenCalledWith("ork.chat.outgoing-painted");
  expect(markAfterPaint).not.toHaveBeenCalledWith("ork.chat.agent-output-painted");
  expect(markAfterPaint).not.toHaveBeenCalledWith("ork.chat.agent-text-painted");
  render({
    ...baseProps([
      old,
      {
        ...textMessage("progress:run", "bot", ""),
        blocks: [{ kind: "progress", text: "Running", activity: true }],
      },
    ]),
    followRequest: 1,
    outgoingMessages: [],
    showToolActivity: true,
  });
  expect(markAfterPaint).not.toHaveBeenCalledWith("ork.chat.agent-output-painted");
  expect(markAfterPaint).not.toHaveBeenCalledWith("ork.chat.agent-text-painted");
  render({
    ...baseProps([
      old,
      {
        ...textMessage("progress:run", "bot", ""),
        blocks: [{ kind: "progress", text: "New reply", streaming: true }],
      },
    ]),
    followRequest: 1,
    outgoingMessages: [],
  });
  expect(markAfterPaint).toHaveBeenCalledWith("ork.chat.agent-output-painted");
  expect(markAfterPaint).toHaveBeenCalledWith("ork.chat.agent-text-painted");
});

describe("following a newly sent reply", () => {
  function sendFixture() {
    vi.stubGlobal("CSS", { escape: (id: string) => id });
    const old = textMessage("older-reply", "bot", "Old reply");
    render(baseProps([old]));
    const scroller = scrollRef.current!;
    scroller.style.scrollPaddingTop = "64px";
    Object.defineProperties(scroller, {
      clientHeight: { value: 500 },
      scrollHeight: { value: 2_000 },
    });
    vi.mocked(scroller.scrollTo).mockImplementation(
      (options?: ScrollToOptions | number, y?: number) => {
        scroller.scrollTop = Math.min((typeof options === "number" ? y : options?.top) ?? 0, 1_500);
      },
    );
    const sent = { ...textMessage("new-question", "user", "New question"), clientNonce: "sent" };
    let replyHeight = 200;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      const id = this.dataset.messageId;
      if (id === "older-reply") return new DOMRect(0, -300, 300, 900);
      if (id === "background-reply") return new DOMRect(0, 1_200 - scroller.scrollTop, 300, 900);
      if (id === "progress:run" || id === "final-reply")
        return new DOMRect(0, 1_100 - scroller.scrollTop, 300, replyHeight);
      return new DOMRect(0, 0, 700, 500);
    });
    render({
      ...baseProps([old]),
      followRequest: 1,
      outgoingMessages: [
        {
          clientNonce: "sent",
          threadKey: "bot",
          spaceId: undefined,
          userId: undefined,
          text: "New question",
          attachments: [],
          sending: true,
        },
      ],
    });
    const progress: ThreadMessage = {
      ...liveMessage("First part"),
      runId: "run",
      blocks: [{ kind: "progress" as const, text: "First part", streaming: true }],
    };
    return {
      scroller,
      update: (
        height: number,
        messages: ThreadMessage[] = [progress],
        running = true,
        overrides: Partial<ComponentProps<typeof Transcript>> = {},
      ) => {
        replyHeight = height;
        render({
          ...baseProps([old, sent, ...messages]),
          followRequest: 1,
          sendReceipt: { seq: sent.seq, runIds: ["run"] },
          running,
          ...overrides,
        });
      },
      sent,
    };
  }

  it("pins a growing live response and keeps its position when the saved reply replaces it", () => {
    const { scroller, update } = sendFixture();
    update(200);
    expect(scroller.scrollTop).toBe(1_500);
    update(700);
    expect(scroller.scrollTop).toBe(1_036);
    act(() => {
      scroller.dispatchEvent(new Event("scroll"));
      scroller.dispatchEvent(new Event("scrollend"));
    });
    update(1_050);
    expect(scroller.scrollTop).toBe(1_036);
    update(1_050, [{ ...textMessage("final-reply", "bot", "Final text"), runId: "run" }], false);
    expect(scroller.scrollTop).toBe(1_036);
    const button = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Jump to latest"]',
    )!;
    expect(button.getAttribute("aria-hidden")).toBe("false");
    act(() => button.click());
    expect(scroller.scrollTop).toBe(1_500);
  });

  it("disarms after a short reply so later background messages follow normally", () => {
    const { scroller, update } = sendFixture();
    const reply = { ...textMessage("final-reply", "bot", "Short"), runId: "run" };
    update(200, [reply], false);
    expect(scroller.scrollTop).toBe(1_500);
    update(1_000, [reply, textMessage("other-reply", "bot", "Background reply")], false);
    expect(scroller.scrollTop).toBe(1_500);
  });

  it("waits for the send receipt and pins only a reply from an accepted run", () => {
    const { scroller, update } = sendFixture();
    const reply = { ...textMessage("final-reply", "bot", "My reply"), runId: "run" };
    const background = {
      ...textMessage("background-reply", "bot", "Unrelated routine output"),
      runId: "background-run",
    };
    update(200, [reply, background], true, { sendReceipt: undefined });
    expect(scroller.scrollTop).toBe(1_500);
    update(200, [reply, background]);
    expect(scroller.scrollTop).toBe(1_500);
    update(700, [reply, background]);
    expect(scroller.scrollTop).toBe(1_036);
  });

  it("follows a queued message once its own run starts", () => {
    const { scroller, sent, update } = sendFixture();
    const sendReceipt = { seq: sent.seq, runIds: [] };
    const holder = { ...textMessage("background-reply", "bot", "Routine"), runId: "holder" };
    update(900, [holder], true, { sendReceipt });
    expect(scroller.scrollTop).toBe(1_500);

    const currentRuns = [{ id: "continuation", sourceMessageId: sent.id }];
    const progress: ThreadMessage = {
      ...liveMessage("Queued reply"),
      runId: "continuation",
      blocks: [{ kind: "progress", text: "Queued reply", streaming: true }],
    };
    update(900, [holder, progress], true, {
      sendReceipt,
      currentRuns,
    });
    expect(scroller.scrollTop).toBe(1_036);
    const final = { ...textMessage("final-reply", "bot", "Ready"), runId: "continuation" };
    update(900, [holder, final], false, { sendReceipt, currentRuns: [] });
    expect(scroller.scrollTop).toBe(1_036);
  });

  it("does not pull the viewport back after a reader scrolls away from the pinned text", () => {
    const { scroller, update } = sendFixture();
    update(700);
    expect(scroller.scrollTop).toBe(1_036);
    act(() => {
      scroller.scrollTop = 1_140;
      scroller.dispatchEvent(new Event("scroll"));
    });
    update(1_050);
    expect(scroller.scrollTop).toBe(1_140);
  });

  it("clears replyFollow when scrolling up so scrolling down later does not snap back up", () => {
    const { scroller, update } = sendFixture();
    // Reply starts short (follows tail at 1500), then reader wheels up.
    update(200);
    expect(scroller.scrollTop).toBe(1_500);
    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
      scroller.scrollTop = 400;
      scroller.dispatchEvent(new Event("scroll"));
    });
    // Reader scrolls down near the end while the reply has grown taller than the viewport.
    act(() => {
      scroller.scrollTop = 1_450;
      scroller.dispatchEvent(new Event("scroll"));
    });
    update(700);
    expect(scroller.scrollTop).toBe(1_500);
  });

  it("scales upward mouse-wheel steps smoothly on Linux WebKitGTK while ignoring zoom wheels", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
    );
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);

    const { scroller, update } = sendFixture();
    update(200);
    expect(scroller.scrollTop).toBe(1_500);

    const zoomWheel = new WheelEvent("wheel", {
      deltaY: -53,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      scroller.dispatchEvent(zoomWheel);
    });
    expect(zoomWheel.defaultPrevented).toBe(false);
    expect(rafCallbacks).toHaveLength(0);

    const wheelUp = new WheelEvent("wheel", {
      deltaY: -53,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      scroller.dispatchEvent(wheelUp);
    });
    expect(wheelUp.defaultPrevented).toBe(true);

    act(() => {
      for (let i = 0; i < 20 && rafCallbacks.length > 0; i += 1) {
        const next = rafCallbacks.shift()!;
        next(performance.now());
      }
      scroller.dispatchEvent(new Event("scroll"));
    });

    expect(scroller.scrollTop).toBeCloseTo(1_500 - 132.5, 0);
    update(700);
    expect(scroller.scrollTop).toBeCloseTo(1_500 - 132.5, 0);
  });
});
