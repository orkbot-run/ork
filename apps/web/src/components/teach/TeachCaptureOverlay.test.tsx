// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited scroll coverage is retained. Native input cancellation follows LICENSE.md.
// @vitest-environment jsdom

import type { TaughtSkill } from "@orkbot/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { TeachCaptureOverlay } from "./TeachCaptureOverlay";
import { flushTeachComputerInput, registerComputerStreamInput } from "./teach-computer-input-chain";

const computerInput = vi.hoisted(() => vi.fn(async (_input?: unknown) => ({ ok: true })));
vi.mock("../../lib/rpc", () => ({
  rpc: {
    computer: new Proxy(
      {},
      {
        // Match @orpc/client: each property lookup yields a distinct function identity.
        get: (_target, prop) =>
          prop === "input" ? (input: unknown) => computerInput(input) : undefined,
      },
    ),
  },
}));

const skill = {
  id: "skill-1",
  botId: "bot-1",
  name: "Export",
  goal: "Export weekly CRM list",
  status: "recording",
  playbook: {
    whenToUse: "",
    inputs: [],
    steps: [],
    howToCheck: "",
    whatToReturn: "",
    approvalBoundaries: "",
    failureHandling: "",
  },
  recording: { events: [], snapshots: [] },
  startedAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2026-01-01T00:10:00.000Z",
  stoppedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as unknown as TaughtSkill;

afterEach(() => {
  computerInput.mockClear();
  vi.unstubAllGlobals();
});

it("sends a wheel scroll with the screen point it was made at", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <TeachCaptureOverlay
        botId="bot-1"
        skill={skill}
        enabled
        screenWidth={1280}
        screenHeight={800}
      />,
    );
  });
  const overlay = container.firstElementChild as HTMLElement;
  // The overlay shows the screen at half size.
  overlay.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 640, height: 400, right: 640, bottom: 400 }) as DOMRect;
  await act(async () => {
    overlay.dispatchEvent(
      new WheelEvent("wheel", { clientX: 300, clientY: 210, deltaY: 160, cancelable: true }),
    );
  });
  await vi.waitFor(() => expect(computerInput).toHaveBeenCalled());
  expect(computerInput).toHaveBeenCalledWith({
    botId: "bot-1",
    kind: "scroll",
    payload: { direction: "down", amount: 2, x: 600, y: 420 },
  });
  // A mostly sideways swipe scrolls right, at its own point.
  computerInput.mockClear();
  await act(async () => {
    overlay.dispatchEvent(
      new WheelEvent("wheel", {
        clientX: 100,
        clientY: 50,
        deltaX: 90,
        deltaY: 10,
        cancelable: true,
      }),
    );
  });
  await vi.waitFor(() => expect(computerInput).toHaveBeenCalled());
  expect(computerInput).toHaveBeenCalledWith({
    botId: "bot-1",
    kind: "scroll",
    payload: { direction: "right", amount: 1, x: 200, y: 100 },
  });
  act(() => root.unmount());
  container.remove();
});

it("discards queued native keys when control is released and leaves page shortcuts alone", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let finish!: () => void;
  const send = vi.fn(
    () =>
      new Promise<{ ok: true }>((resolve) => {
        finish = () => resolve({ ok: true });
      }),
  );
  await act(async () =>
    root.render(<TeachCaptureOverlay botId="live-bot" skill={null} enabled live send={send} />),
  );
  const overlay = container.firstElementChild as HTMLElement;
  const shortcut = new KeyboardEvent("keydown", {
    key: "a",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    overlay.dispatchEvent(shortcut);
    overlay.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  });
  expect(shortcut.defaultPrevented).toBe(true);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    botId: "live-bot",
    kind: "key",
    payload: { key: "ctrl+a" },
  });
  await act(async () =>
    root.render(
      <TeachCaptureOverlay botId="live-bot" skill={null} enabled={false} live send={send} />,
    ),
  );
  await act(async () => finish());
  expect(send).toHaveBeenCalledTimes(1);
  const pageShortcut = new KeyboardEvent("keydown", { key: "a", ctrlKey: true, cancelable: true });
  window.dispatchEvent(pageShortcut);
  expect(pageShortcut.defaultPrevented).toBe(false);
  act(() => root.unmount());
  container.remove();
});

it("forwards Polish AltGr diacritics, macOS Cmd shortcuts, and paste as usable desktop input", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const originalNavigator = window.navigator;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const send = vi.fn(async () => ({ ok: true as const }));
  await act(async () =>
    root.render(<TeachCaptureOverlay botId="live-bot" skill={null} enabled live send={send} />),
  );
  const overlay = container.firstElementChild as HTMLElement;

  const altGrKey = new KeyboardEvent("keydown", {
    key: "ą",
    altKey: true,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    overlay.dispatchEvent(altGrKey);
  });
  expect(send).toHaveBeenLastCalledWith({
    botId: "live-bot",
    kind: "clipboard",
    payload: { text: "ą" },
  });

  const pasteEvent = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(pasteEvent, "clipboardData", {
    value: { getData: (type: string) => (type === "text/plain" ? "zażółć gęślą jaźń" : "") },
  });
  await act(async () => {
    overlay.dispatchEvent(pasteEvent);
  });
  expect(send).toHaveBeenLastCalledWith({
    botId: "live-bot",
    kind: "clipboard",
    payload: { text: "zażółć gęślą jaźń" },
  });

  const compEvent = new CompositionEvent("compositionend", { data: "ł", bubbles: true });
  await act(async () => {
    overlay.dispatchEvent(compEvent);
  });
  expect(send).toHaveBeenLastCalledWith({
    botId: "live-bot",
    kind: "clipboard",
    payload: { text: "ł" },
  });

  Object.defineProperty(window, "navigator", {
    value: { ...originalNavigator, platform: "MacIntel" },
    configurable: true,
  });
  act(() => root.unmount());
  const macRoot = createRoot(container);
  try {
    await act(async () =>
      macRoot.render(
        <TeachCaptureOverlay botId="live-bot" skill={null} enabled live send={send} />,
      ),
    );
    const macOverlay = container.firstElementChild as HTMLElement;
    const cmdA = new KeyboardEvent("keydown", {
      key: "a",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      macOverlay.dispatchEvent(cmdA);
    });
    expect(send).toHaveBeenLastCalledWith({
      botId: "live-bot",
      kind: "key",
      payload: { key: "ctrl+a" },
    });
  } finally {
    Object.defineProperty(window, "navigator", {
      value: originalNavigator,
      configurable: true,
    });
    act(() => macRoot.unmount());
    container.remove();
  }
});

it("dispatches first printable key immediately, coalesces in-flight keys, and flushes FIFO before Enter/pointer", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const sent: Array<unknown> = [];
  let callIndex = 0;
  const send = vi.fn(async (input: unknown) => {
    callIndex += 1;
    sent.push(input);
    if (callIndex === 1) await firstGate;
    return { ok: true as const };
  });

  await act(async () => {
    root.render(
      <TeachCaptureOverlay
        botId="coalesce-bot"
        skill={null}
        enabled
        live
        screenWidth={1280}
        screenHeight={800}
        send={send}
      />,
    );
  });
  const overlay = container.firstElementChild as HTMLElement;
  overlay.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 640, height: 400, right: 640, bottom: 400 }) as DOMRect;

  // First key fires immediately without timer delay.
  await act(async () => {
    overlay.dispatchEvent(
      new KeyboardEvent("keydown", { key: "h", bubbles: true, cancelable: true }),
    );
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenNthCalledWith(1, {
    botId: "coalesce-bot",
    kind: "key",
    payload: { key: "h" },
  });

  // Subsequent printable keys buffer while 'h' is in flight, then flush together before Enter.
  await act(async () => {
    overlay.dispatchEvent(
      new KeyboardEvent("keydown", { key: "e", bubbles: true, cancelable: true }),
    );
    overlay.dispatchEvent(
      new KeyboardEvent("keydown", { key: "l", bubbles: true, cancelable: true }),
    );
    overlay.dispatchEvent(
      new KeyboardEvent("keydown", { key: "o", bubbles: true, cancelable: true }),
    );
    overlay.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  expect(send).toHaveBeenCalledTimes(1);

  await act(async () => {
    releaseFirst();
  });
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
  expect(sent).toEqual([
    { botId: "coalesce-bot", kind: "key", payload: { key: "h" } },
    { botId: "coalesce-bot", kind: "clipboard", payload: { text: "elo" } },
    { botId: "coalesce-bot", kind: "key", payload: { key: "Enter" } },
  ]);

  act(() => root.unmount());
  container.remove();
});

it("batches teaching keys through registered WS stream and drains on flushTeachComputerInput", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const batches: Array<unknown> = [];
  let sendCount = 0;
  const sender = {
    sendInputs: vi.fn(async (events: readonly unknown[]) => {
      sendCount += 1;
      batches.push(events);
      if (sendCount === 1) await firstGate;
    }),
    flush: vi.fn(async () => undefined),
  };
  const unregister = registerComputerStreamInput("bot-1", sender);

  try {
    await act(async () => {
      root.render(
        <TeachCaptureOverlay
          botId="bot-1"
          skill={skill}
          enabled
          screenWidth={1280}
          screenHeight={800}
        />,
      );
    });

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }),
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "b", bubbles: true, cancelable: true }),
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "c", bubbles: true, cancelable: true }),
      );
    });
    expect(sender.sendInputs).toHaveBeenCalledTimes(1);

    const flushed = flushTeachComputerInput("bot-1");
    await act(async () => {
      releaseFirst();
      await flushed;
    });

    expect(batches).toEqual([
      [{ kind: "key", key: "a" }],
      [
        { kind: "key", key: "b" },
        { kind: "key", key: "c" },
      ],
    ]);
    expect(sender.flush).toHaveBeenCalledTimes(1);
    expect(computerInput).not.toHaveBeenCalled();
  } finally {
    unregister();
    act(() => root.unmount());
    container.remove();
  }
});

it("keeps WS teaching input alive across parent re-renders with cloned skill and reclaimable focus", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const button = document.createElement("button");
  button.type = "button";
  const protectedInput = document.createElement("input");
  const overlayHost = document.createElement("div");
  container.append(button, protectedInput, overlayHost);
  const root = createRoot(overlayHost);

  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const batches: Array<unknown> = [];
  let sendCount = 0;
  const sender = {
    sendInputs: vi.fn(async (events: readonly unknown[]) => {
      sendCount += 1;
      batches.push(events);
      if (sendCount === 1) await firstGate;
    }),
    flush: vi.fn(async () => undefined),
  };
  const unregister = registerComputerStreamInput("bot-1", sender);

  try {
    await act(async () => {
      root.render(
        <TeachCaptureOverlay
          botId="bot-1"
          skill={{ ...skill }}
          enabled
          screenWidth={1280}
          screenHeight={800}
        />,
      );
    });
    const overlay = overlayHost.firstElementChild as HTMLElement;
    overlay.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 640, height: 400, right: 640, bottom: 400 }) as DOMRect;

    // While user intentionally types in Protected input, keys do not leak to the remote screen.
    protectedInput.focus();
    expect(document.activeElement).toBe(protectedInput);
    await act(async () => {
      protectedInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "p", bubbles: true, cancelable: true }),
      );
    });
    expect(sender.sendInputs).not.toHaveBeenCalled();

    // Clicking the overlay moves focus off the button/input back onto the remote screen.
    button.focus();
    expect(document.activeElement).toBe(button);
    const PointerOrMouse = window.PointerEvent ?? MouseEvent;
    await act(async () => {
      overlay.dispatchEvent(
        new PointerOrMouse("pointerdown", {
          clientX: 100,
          clientY: 100,
          button: 0,
          bubbles: true,
          cancelable: true,
        }),
      );
      overlay.dispatchEvent(
        new PointerOrMouse("pointerup", {
          clientX: 100,
          clientY: 100,
          button: 0,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(document.activeElement).toBe(overlay);

    // Queue printable keys while first key is in flight, then re-render with a cloned skill
    // object (simulating polling/timer re-renders); queued keys must not be discarded!
    await act(async () => {
      overlay.dispatchEvent(
        new KeyboardEvent("keydown", { key: "x", bubbles: true, cancelable: true }),
      );
      overlay.dispatchEvent(
        new KeyboardEvent("keydown", { key: "y", bubbles: true, cancelable: true }),
      );
    });
    await act(async () => {
      root.render(
        <TeachCaptureOverlay
          botId="bot-1"
          skill={{ ...skill }}
          enabled
          screenWidth={1280}
          screenHeight={800}
        />,
      );
    });
    await act(async () => {
      overlay.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", bubbles: true, cancelable: true }),
      );
    });

    await act(async () => {
      releaseFirst();
      await flushTeachComputerInput("bot-1");
    });

    expect(batches).toEqual([
      [{ kind: "pointer", x: 200, y: 200, button: "left", type: "down" }],
      [{ kind: "pointer", x: 200, y: 200, button: "left", type: "up" }],
      [{ kind: "key", key: "x" }],
      [
        { kind: "key", key: "y" },
        { kind: "key", key: "z" },
      ],
    ]);
    expect(computerInput).not.toHaveBeenCalled();
  } finally {
    unregister();
    act(() => root.unmount());
    container.remove();
  }
});

it("forwards AltGr diacritics, Ctrl shortcuts, and paste in Teach mode while keeping Protected input safe", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const protectedInput = document.createElement("input");
  const overlayHost = document.createElement("div");
  container.append(protectedInput, overlayHost);
  const root = createRoot(overlayHost);

  const batches: Array<unknown> = [];
  const sender = {
    sendInputs: vi.fn(async (events: readonly unknown[]) => {
      batches.push(events);
    }),
    flush: vi.fn(async () => undefined),
  };
  const unregister = registerComputerStreamInput("bot-1", sender);

  try {
    await act(async () => {
      root.render(
        <TeachCaptureOverlay
          botId="bot-1"
          skill={skill}
          enabled
          screenWidth={1280}
          screenHeight={800}
        />,
      );
    });
    const overlay = overlayHost.firstElementChild as HTMLElement;
    expect(document.activeElement).toBe(overlay);

    await act(async () => {
      overlay.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ą",
          altKey: true,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      overlay.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "a",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      const pasteEvent = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: { getData: (type: string) => (type === "text/plain" ? "zażółć" : "") },
      });
      overlay.dispatchEvent(pasteEvent);
    });

    // Paste targeted at Protected input must not be intercepted by the overlay.
    const protectedPaste = new Event("paste", {
      bubbles: true,
      cancelable: true,
    }) as ClipboardEvent;
    Object.defineProperty(protectedPaste, "clipboardData", {
      value: { getData: () => "secret" },
    });
    protectedInput.focus();
    protectedInput.dispatchEvent(protectedPaste);
    expect(protectedPaste.defaultPrevented).toBe(false);

    await flushTeachComputerInput("bot-1");
    expect(batches).toEqual([
      [{ kind: "clipboard", text: "ą" }],
      [{ kind: "key", key: "ctrl+a" }],
      [{ kind: "clipboard", text: "zażółć" }],
    ]);
    expect(computerInput).not.toHaveBeenCalled();
  } finally {
    unregister();
    act(() => root.unmount());
    container.remove();
  }
});
