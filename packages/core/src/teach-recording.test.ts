// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited teaching tests are preserved. Unicode regression coverage follows LICENSE.md.

import { describe, expect, it } from "vitest";
import {
  computerInputForDomKey,
  computerScreenSize,
  mapTeachPointer,
  teachCaptureKey,
} from "./teach-recording.js";

describe("teachCaptureKey", () => {
  it("records printable characters and editing keys", () => {
    expect(teachCaptureKey("a")).toBe("a");
    expect(teachCaptureKey("Enter")).toBe("Enter");
    expect(teachCaptureKey("Backspace")).toBe("Backspace");
    expect(teachCaptureKey("Tab")).toBe("Tab");
    expect(teachCaptureKey("ArrowLeft")).toBe("ArrowLeft");
    expect(teachCaptureKey("PageUp")).toBe("PageUp");
    expect(teachCaptureKey("PageDown")).toBe("PageDown");
    expect(teachCaptureKey("Insert")).toBe("Insert");
    expect(teachCaptureKey("F5")).toBe("F5");
  });

  it("ignores modifiers and unmapped keys", () => {
    expect(teachCaptureKey("a", { metaKey: true })).toBeNull();
    expect(teachCaptureKey("Shift")).toBeNull();
    expect(teachCaptureKey("PrintScreen")).toBeNull();
  });
});

describe("computerInputForDomKey", () => {
  it("types printable characters instead of pressing a keysym", () => {
    expect(computerInputForDomKey("a")).toEqual({ kind: "clipboard", text: "a" });
    expect(computerInputForDomKey(" ")).toEqual({ kind: "clipboard", text: " " });
    expect(computerInputForDomKey("@")).toEqual({ kind: "clipboard", text: "@" });
    expect(computerInputForDomKey(".")).toEqual({ kind: "clipboard", text: "." });
    expect(computerInputForDomKey("👋")).toEqual({ kind: "clipboard", text: "👋" });
  });

  it("translates browser key names to X11 keysyms", () => {
    expect(computerInputForDomKey("Enter")).toEqual({ kind: "key", key: "Return" });
    expect(computerInputForDomKey("Backspace")).toEqual({ kind: "key", key: "BackSpace" });
    expect(computerInputForDomKey("ArrowLeft")).toEqual({ kind: "key", key: "Left" });
    expect(computerInputForDomKey("ArrowDown")).toEqual({ kind: "key", key: "Down" });
    expect(computerInputForDomKey("Escape")).toEqual({ kind: "key", key: "Escape" });
  });

  it("passes through names it does not know and maps chords with punctuation", () => {
    expect(computerInputForDomKey("PageUp")).toEqual({ kind: "key", key: "Page_Up" });
    expect(computerInputForDomKey("PageDown")).toEqual({ kind: "key", key: "Page_Down" });
    expect(computerInputForDomKey("Insert")).toEqual({ kind: "key", key: "Insert" });
    expect(computerInputForDomKey("F5")).toEqual({ kind: "key", key: "F5" });
    expect(computerInputForDomKey("ctrl+-")).toEqual({ kind: "key", key: "ctrl+minus" });
    expect(computerInputForDomKey("ctrl+/")).toEqual({ kind: "key", key: "ctrl+slash" });
    expect(computerInputForDomKey("ctrl+ ")).toEqual({ kind: "key", key: "ctrl+space" });
    expect(computerInputForDomKey("ctrl++")).toEqual({ kind: "key", key: "ctrl+plus" });
    expect(computerInputForDomKey("ctrl+ArrowLeft")).toEqual({ kind: "key", key: "ctrl+Left" });
  });
});

describe("computerScreenSize", () => {
  it("uses boat geometry and the 1280x800 default for other sandboxes", () => {
    expect(computerScreenSize("boat")).toEqual({ width: 1920, height: 1080 });
    expect(computerScreenSize("e2b")).toEqual({ width: 1280, height: 800 });
    expect(computerScreenSize("daytona")).toEqual({ width: 1280, height: 800 });
  });
});

describe("mapTeachPointer", () => {
  it("scales overlay clicks onto the remote screen size", () => {
    const rect = { left: 0, top: 0, width: 640, height: 400 };
    expect(mapTeachPointer(320, 200, rect, { width: 1280, height: 800 })).toEqual({
      x: 640,
      y: 400,
    });
    expect(mapTeachPointer(320, 200, rect, { width: 1920, height: 1080 })).toEqual({
      x: 960,
      y: 540,
    });
  });

  it("maps through the letterbox when the viewer is wider than the screen", () => {
    // 1600x800 viewer, 1280x800 screen: scale 1, 160px bars left and right.
    const rect = { left: 0, top: 0, width: 1600, height: 800 };
    const screen = { width: 1280, height: 800 };
    expect(mapTeachPointer(160, 0, rect, screen)).toEqual({ x: 0, y: 0 });
    expect(mapTeachPointer(800, 400, rect, screen)).toEqual({ x: 640, y: 400 });
    expect(mapTeachPointer(1440, 799, rect, screen)).toEqual({ x: 1279, y: 799 });
  });

  it("clamps clicks that land on the letterbox bars", () => {
    const rect = { left: 0, top: 0, width: 1600, height: 800 };
    const screen = { width: 1280, height: 800 };
    expect(mapTeachPointer(0, 400, rect, screen)).toEqual({ x: 0, y: 400 });
    expect(mapTeachPointer(1600, 400, rect, screen)).toEqual({ x: 1279, y: 400 });
  });

  it("accounts for the rect offset", () => {
    const rect = { left: 100, top: 50, width: 640, height: 400 };
    expect(mapTeachPointer(420, 250, rect, { width: 1280, height: 800 })).toEqual({
      x: 640,
      y: 400,
    });
  });
});
