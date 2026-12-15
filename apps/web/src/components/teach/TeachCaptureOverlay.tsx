// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited teaching gestures are retained. Native HTTP input scoping follows LICENSE.md.

import { t } from "@lingui/core/macro";
import type { ComputerStreamInputEvent, RpcInput, RpcOutput, TaughtSkill } from "@orkbot/contracts";
import {
  computerInputForDomKey,
  DEFAULT_COMPUTER_SCREEN,
  mapTeachPointer,
  teachCaptureKey,
} from "@orkbot/core";
import { useEffect, useRef } from "react";
import { rpc } from "../../lib/rpc";
import {
  enqueueTeachComputerInput,
  getComputerStreamInput,
  registerTeachInputFlusher,
} from "./teach-computer-input-chain";

function toRpcInput(botId: string, event: ComputerStreamInputEvent): RpcInput<"computer/input"> {
  const { kind, ...payload } = event;
  return { botId, kind, payload };
}

export function TeachCaptureOverlay({
  botId,
  skill,
  enabled,
  screenWidth,
  screenHeight,
  live = false,
  send,
  useStream,
  onInputError,
}: {
  botId: string;
  skill: TaughtSkill | null;
  enabled: boolean;
  screenWidth?: number;
  screenHeight?: number;
  live?: boolean;
  send?: (input: RpcInput<"computer/input">) => Promise<RpcOutput<"computer/input">>;
  useStream?: boolean;
  onInputError?: (error: unknown) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const sendRef = useRef(send);
  sendRef.current = send;
  const onInputErrorRef = useRef(onInputError);
  onInputErrorRef.current = onInputError;
  const width = screenWidth ?? DEFAULT_COMPUTER_SCREEN.width;
  const height = screenHeight ?? DEFAULT_COMPUTER_SCREEN.height;
  const skillId = skill?.id ?? null;
  const skillRecording = skill?.status === "recording";
  const overlayActive = enabled && (live || Boolean(skill)) && (!skill || skillRecording);
  const streamAllowed = useStream ?? send === undefined;

  useEffect(() => {
    if (!overlayActive) return;
    const overlay = rootRef.current;
    if (!overlay) return;
    const target: HTMLDivElement = overlay;
    let active = true;
    target.focus({ preventScroll: true });

    function isPageControlTarget(eventTarget: EventTarget | null): boolean {
      return (
        eventTarget instanceof HTMLElement &&
        Boolean(eventTarget.closest("button, input, textarea, select, a, [contenteditable]"))
      );
    }

    function enqueueInput(task: () => Promise<void>): Promise<void> {
      const queued = enqueueTeachComputerInput(botId, async () => {
        if (active) await task();
      });
      void queued.catch((error) => {
        if (active) onInputErrorRef.current?.(error);
      });
      return queued;
    }

    async function dispatchInputs(events: ComputerStreamInputEvent[]) {
      if (events.length === 0) return;
      const stream = streamAllowed ? getComputerStreamInput(botId) : undefined;
      if (stream) {
        try {
          await stream.sendInputs(events);
          return;
        } catch {
          // Fall back to the HTTP RPC channel if the stream closed mid-flight.
        }
      }
      const fallbackSend =
        sendRef.current ?? ((input: RpcInput<"computer/input">) => rpc.computer.input(input));
      for (const event of events) {
        if (!active) return;
        await fallbackSend(toRpcInput(botId, event));
      }
    }

    function pointerAt(event: MouseEvent) {
      return mapTeachPointer(event.clientX, event.clientY, target.getBoundingClientRect(), {
        width,
        height,
      });
    }

    async function sendPointer(
      type: "move" | "down" | "up" | "click",
      x: number,
      y: number,
      button: "left" | "right" = "left",
    ) {
      await dispatchInputs([{ kind: "pointer", x, y, button, type }]);
    }

    async function sendKey(key: string) {
      await dispatchInputs([{ kind: "key", key }]);
    }

    async function sendClipboard(text: string) {
      await dispatchInputs([{ kind: "clipboard", text }]);
    }

    async function sendScroll(
      direction: "up" | "down" | "left" | "right",
      amount: number,
      x: number,
      y: number,
    ) {
      await dispatchInputs([{ kind: "scroll", direction, amount, x, y }]);
    }

    // First printable key dispatches immediately; additional keys typed while an RPC/WS send
    // is in flight buffer here and flush together on completion or before any non-text action.
    let pendingKeys: string[] = [];
    let keyInFlight = false;

    function buildKeyInputs(keys: string[]): ComputerStreamInputEvent[] {
      if (keys.length === 0) return [];
      if (!live) {
        return keys.map((key) => ({ kind: "key", key }));
      }
      if (keys.length === 1) {
        return [{ kind: "key", key: keys[0]! }];
      }
      return [{ kind: "clipboard", text: keys.join("") }];
    }

    function flushPendingKeys(): Promise<void> {
      if (!active || pendingKeys.length === 0) return Promise.resolve();
      const batch = pendingKeys;
      pendingKeys = [];
      const inputs = buildKeyInputs(batch);
      return enqueueInput(() => dispatchInputs(inputs));
    }

    function pumpKeys() {
      if (!active || keyInFlight || pendingKeys.length === 0) return;
      const batch = pendingKeys;
      pendingKeys = [];
      const inputs = buildKeyInputs(batch);
      keyInFlight = true;
      void enqueueInput(async () => {
        try {
          await dispatchInputs(inputs);
        } finally {
          keyInFlight = false;
          pumpKeys();
        }
      });
    }

    function buttonFor(event: PointerEvent): "left" | "right" {
      return event.button === 2 ? "right" : "left";
    }

    function onPointerDown(event: PointerEvent) {
      target.focus({ preventScroll: true });
      event.preventDefault();
      target.setPointerCapture?.(event.pointerId);
      const { x, y } = pointerAt(event);
      void flushPendingKeys();
      void enqueueInput(() => sendPointer("down", x, y, buttonFor(event)));
    }

    // Each input is one request, one recording write and one sandbox action, so a raw pointer
    // stream would queue faster than it drains. Keep only the newest position and send it once
    // the previous one has landed.
    let pendingMove: { x: number; y: number; button: "left" | "right" } | null = null;
    let moveInFlight = false;

    function pumpMove() {
      if (!active || moveInFlight || !pendingMove) return;
      const move = pendingMove;
      pendingMove = null;
      moveInFlight = true;
      enqueueInput(async () => {
        try {
          await sendPointer("move", move.x, move.y, move.button);
        } finally {
          moveInFlight = false;
          pumpMove();
        }
      });
    }

    function onPointerMove(event: PointerEvent) {
      if (!event.buttons) return;
      event.preventDefault();
      const { x, y } = pointerAt(event);
      pendingMove = { x, y, button: event.buttons === 2 ? "right" : "left" };
      pumpMove();
    }

    function onPointerUp(event: PointerEvent) {
      event.preventDefault();
      if (target.hasPointerCapture?.(event.pointerId)) {
        target.releasePointerCapture?.(event.pointerId);
      }
      const { x, y } = pointerAt(event);
      const button = buttonFor(event);
      const dragged = pendingMove !== null;
      pendingMove = null;
      // The final position has to reach the sandbox before the release; dropped intermediate
      // moves are fine, a release at a stale position is not.
      if (dragged) {
        void flushPendingKeys();
        void enqueueInput(() => sendPointer("move", x, y, button));
      } else {
        void flushPendingKeys();
      }
      void enqueueInput(() => sendPointer("up", x, y, button));
    }

    function onWheel(event: WheelEvent) {
      event.preventDefault();
      // A mostly sideways wheel or trackpad swipe scrolls left or right.
      const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      const delta = sideways ? event.deltaX : event.deltaY;
      const direction = sideways ? (delta < 0 ? "left" : "right") : delta < 0 ? "up" : "down";
      const amount = Math.min(20, Math.max(1, Math.round(Math.abs(delta) / 80) || 1));
      // The computer scrolls what is under the same point on its screen.
      const { x, y } = pointerAt(event);
      void flushPendingKeys();
      void enqueueInput(() => sendScroll(direction, amount, x, y));
    }

    const isApple =
      typeof navigator !== "undefined" &&
      /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

    function onKeyDown(event: KeyboardEvent) {
      if (
        event.isComposing ||
        event.key === "Process" ||
        event.key === "Dead" ||
        event.keyCode === 229
      ) {
        return;
      }
      if (live && event.key === "Escape" && event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        target.blur();
        return;
      }
      // Keys aimed at page controls (the Stop teaching button, dialogs) must keep working;
      // only keystrokes with no other target belong to the demo.
      if (isPageControlTarget(event.target)) {
        return;
      }
      const isSingleChar = Array.from(event.key).length === 1;
      // AltGr (Windows/Linux Right Alt) and Option diacritics emit localized printable text.
      // Forward the resolved character via clipboard/type instead of an invalid modifier chord.
      const isAltGrText =
        isSingleChar &&
        !event.metaKey &&
        (event.getModifierState?.("AltGraph") || (event.altKey && /[^\x20-\x7e]/.test(event.key)));
      if (isAltGrText) {
        event.preventDefault();
        event.stopPropagation();
        void flushPendingKeys();
        void enqueueInput(() => sendClipboard(event.key));
        return;
      }
      const pasteShortcut =
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "v" &&
        (isApple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
      if (pasteShortcut) {
        event.preventDefault();
        event.stopPropagation();
        void flushPendingKeys();
        void enqueueInput(async () => {
          const text = await navigator.clipboard?.readText?.().catch(() => "");
          if (text) await sendClipboard(text);
          else await sendKey("ctrl+v");
        });
        return;
      }
      if (isApple && event.metaKey && !event.ctrlKey && !event.altKey) {
        const plain = teachCaptureKey(event.key);
        if (plain) {
          const mapped = computerInputForDomKey(plain);
          const lower = plain.toLowerCase();
          const cmdMapped =
            mapped.kind === "key"
              ? mapped.key
              : [
                    "c",
                    "v",
                    "x",
                    "a",
                    "z",
                    "y",
                    "f",
                    "l",
                    "t",
                    "w",
                    "r",
                    "+",
                    "=",
                    "-",
                    "0",
                  ].includes(lower)
                ? lower
                : null;
          if (cmdMapped) {
            const chord = ["ctrl", event.shiftKey ? "shift" : "", cmdMapped]
              .filter(Boolean)
              .join("+");
            event.preventDefault();
            event.stopPropagation();
            void flushPendingKeys();
            void enqueueInput(() => sendKey(chord));
            return;
          }
        }
      }
      let key = teachCaptureKey(event.key, event);
      if (!event.metaKey) {
        const plain = teachCaptureKey(event.key);
        if (plain) {
          const mapped = computerInputForDomKey(plain);
          const modified =
            event.ctrlKey || event.altKey || (event.shiftKey && mapped.kind === "key");
          if (modified)
            key = [
              event.ctrlKey ? "ctrl" : "",
              event.altKey ? "alt" : "",
              event.shiftKey ? "shift" : "",
              mapped.kind === "key" ? mapped.key : plain.toLowerCase(),
            ]
              .filter(Boolean)
              .join("+");
        }
      }
      if (!key) return;
      event.preventDefault();
      if (live) event.stopPropagation();
      const printableChar =
        !event.ctrlKey && !event.altKey && !event.metaKey && Array.from(key).length === 1;
      if (printableChar) {
        pendingKeys.push(key);
        pumpKeys();
        return;
      }
      void flushPendingKeys();
      void enqueueInput(() => sendKey(key));
    }

    function onPaste(event: ClipboardEvent) {
      if (isPageControlTarget(event.target)) return;
      const text = event.clipboardData?.getData("text/plain");
      if (!text) return;
      event.preventDefault();
      event.stopPropagation();
      void flushPendingKeys();
      void enqueueInput(() => sendClipboard(text));
    }

    function onCompositionEnd(event: CompositionEvent) {
      if (isPageControlTarget(event.target) || !event.data) return;
      void flushPendingKeys();
      void enqueueInput(() => sendClipboard(event.data));
    }

    function onContextMenu(event: Event) {
      event.preventDefault();
    }

    const unregisterFlusher = registerTeachInputFlusher(botId, flushPendingKeys);
    target.addEventListener("pointerdown", onPointerDown);
    target.addEventListener("pointermove", onPointerMove);
    target.addEventListener("pointerup", onPointerUp);
    target.addEventListener("pointercancel", onPointerUp);
    target.addEventListener("wheel", onWheel, { passive: false });
    target.addEventListener("contextmenu", onContextMenu);
    const keyboardTarget = live ? target : window;
    keyboardTarget.addEventListener("keydown", onKeyDown as EventListener);
    target.addEventListener("paste", onPaste as EventListener);
    target.addEventListener("compositionend", onCompositionEnd as EventListener);
    return () => {
      unregisterFlusher();
      active = false;
      pendingKeys = [];
      pendingMove = null;
      target.removeEventListener("pointerdown", onPointerDown);
      target.removeEventListener("pointermove", onPointerMove);
      target.removeEventListener("pointerup", onPointerUp);
      target.removeEventListener("pointercancel", onPointerUp);
      target.removeEventListener("wheel", onWheel);
      target.removeEventListener("contextmenu", onContextMenu);
      keyboardTarget.removeEventListener("keydown", onKeyDown as EventListener);
      target.removeEventListener("paste", onPaste as EventListener);
      target.removeEventListener("compositionend", onCompositionEnd as EventListener);
    };
  }, [botId, overlayActive, skillId, height, width, live, streamAllowed]);

  if (!overlayActive) return null;

  return live ? (
    <div
      ref={rootRef}
      data-testid="teach-capture-overlay"
      role="application"
      tabIndex={-1}
      aria-label={t`Computer controls`}
      aria-description={t`Press Shift+Escape to leave computer controls.`}
      className="absolute inset-0 z-10 cursor-crosshair bg-transparent focus:outline-none"
    />
  ) : (
    <div
      ref={rootRef}
      data-testid="teach-capture-overlay"
      role="presentation"
      tabIndex={-1}
      className="absolute inset-0 z-10 cursor-crosshair bg-transparent focus:outline-none"
    />
  );
}
