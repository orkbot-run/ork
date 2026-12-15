// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { OrkDesktopWebSocket, OrkDesktopWebSocketMessage } from "@orkbot/contracts";
import { encodeComputerStreamFrame } from "@orkbot/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});

const frameRpc = vi.hoisted(() => vi.fn());
const inputRpc = vi.hoisted(() => vi.fn(async () => ({ ok: true as const })));
const useSessionMock = vi.hoisted(() => vi.fn(() => ({ data: { session: { id: "session-1" } } })));

vi.mock("../lib/auth", () => ({
  authClient: {
    useSession: useSessionMock,
  },
}));

vi.mock("../lib/rpc", () => ({
  selectedSpaceId: () => "space-1",
  captureRpcContext: () => ({
    isCurrent: () => true,
    client: {
      computer: {
        frame: frameRpc,
        input: inputRpc,
      },
    },
  }),
  rpc: {
    computer: {
      input: inputRpc,
    },
  },
}));

import { NativeComputerScreen } from "./NativeComputerScreen";
import { getComputerStreamInput } from "./teach/teach-computer-input-chain";

function createFakeWs() {
  const incoming: Array<OrkDesktopWebSocketMessage | null> = [];
  const waiters: Array<(msg: OrkDesktopWebSocketMessage | null) => void> = [];
  const sentTexts: string[] = [];
  let closed = false;

  const push = (msg: OrkDesktopWebSocketMessage | null) => {
    const waiter = waiters.shift();
    if (waiter) waiter(msg);
    else incoming.push(msg);
  };

  const socket: OrkDesktopWebSocket = {
    sendText: vi.fn(async (data: string) => {
      sentTexts.push(data);
    }),
    sendBinary: vi.fn(async () => undefined),
    recv: vi.fn(
      () =>
        new Promise<OrkDesktopWebSocketMessage | null>((resolve) => {
          if (incoming.length > 0) {
            resolve(incoming.shift() ?? null);
            return;
          }
          if (closed) {
            resolve(null);
            return;
          }
          waiters.push(resolve);
        }),
    ),
    close: vi.fn(async () => {
      closed = true;
      while (waiters.length > 0) waiters.shift()?.(null);
    }),
  };

  return { socket, sentTexts, push };
}

describe("NativeComputerScreen", () => {
  beforeEach(() => {
    i18n.load("en", {});
    i18n.activate("en");
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    frameRpc.mockReset();
    inputRpc.mockClear();
  });

  afterEach(() => {
    delete (window as { orkbotDesktop?: unknown }).orkbotDesktop;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("streams frames to canvas via WS, acks frames, registers stream input, and cleans up on unmount", async () => {
    const fakeWs = createFakeWs();
    const openWebSocket = vi.fn(async () => fakeWs.socket);
    (window as { orkbotDesktop?: unknown }).orkbotDesktop = {
      transport: { openWebSocket },
    };

    const drawImage = vi.fn();
    const clearRect = vi.fn();
    const closeBitmap = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      clearRect,
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ close: closeBitmap })),
    );

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<NativeComputerScreen botId="bot-ws" interactive />);
    });

    await vi.waitFor(() => {
      expect(openWebSocket).toHaveBeenCalledWith("/api/computer/stream?botId=bot-ws", [
        ["x-orkbot-space-id", "space-1"],
      ]);
    });

    const screenContainer = container.querySelector<HTMLElement>("[data-computer-screen='true']");
    expect(screenContainer).not.toBeNull();
    expect(screenContainer?.className).toContain("flex");
    expect(screenContainer?.className).not.toContain("grid");
    const registeredInput = getComputerStreamInput("bot-ws");
    expect(registeredInput).toBeDefined();

    fakeWs.push({
      kind: "text",
      data: JSON.stringify({
        type: "ready",
        botId: "bot-ws",
        width: 1280,
        height: 800,
        interactive: true,
        recordingSkillId: null,
      }),
    });

    const frameId = "f".repeat(64);
    const payload = encodeComputerStreamFrame(
      {
        id: frameId,
        capturedAt: "2026-12-15T12:00:00.000Z",
        mimeType: "image/jpeg",
        width: 1280,
        height: 800,
      },
      new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    );
    await act(async () => {
      fakeWs.push({ kind: "binary", data: payload });
    });

    await vi.waitFor(() => {
      expect(drawImage).toHaveBeenCalledTimes(1);
      expect(closeBitmap).toHaveBeenCalledTimes(1);
      expect(fakeWs.sentTexts).toContain(JSON.stringify({ type: "ack", id: frameId }));
    });

    const canvas = container.querySelector("canvas");
    expect(canvas).not.toBeNull();
    expect(canvas?.className).toContain("absolute inset-0 h-full w-full object-contain");
    expect(canvas?.className).not.toContain("hidden");

    // Interactive input routes through WS stream input sender.
    const sendPromise = registeredInput!.sendInputs([{ kind: "key", key: "Enter" }]);
    await vi.waitFor(() =>
      expect(fakeWs.sentTexts.some((entry) => entry.includes('"type":"input"'))).toBe(true),
    );
    fakeWs.push({ kind: "text", data: JSON.stringify({ type: "ack", seq: 1, ok: true }) });
    await expect(sendPromise).resolves.toBeUndefined();

    act(() => root.unmount());
    expect(getComputerStreamInput("bot-ws")).toBeUndefined();
    expect(fakeWs.socket.close).toHaveBeenCalled();
    expect(frameRpc).not.toHaveBeenCalled();
  });

  it("falls back to HTTP polling when WebSocket fails before ready", async () => {
    const openWebSocket = vi.fn(async () => {
      throw new Error("404 Upgrade unsupported");
    });
    (window as { orkbotDesktop?: unknown }).orkbotDesktop = {
      transport: { openWebSocket },
    };

    frameRpc.mockResolvedValue({
      id: "0".repeat(64),
      capturedAt: "2026-12-15T12:00:00.000Z",
      mimeType: "image/png",
      data: "iVBORw0KGgo=",
      width: 1024,
      height: 768,
    });

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<NativeComputerScreen botId="bot-fallback" />);
    });

    await vi.waitFor(() => {
      expect(frameRpc).toHaveBeenCalled();
      const img = container.querySelector("img");
      expect(img?.getAttribute("src")).toContain("data:image/png;base64,");
      expect(img?.className).toContain("absolute inset-0 h-full w-full object-contain");
    });
    expect(getComputerStreamInput("bot-fallback")).toBeUndefined();

    act(() => root.unmount());
  });

  it("forwards terminal server errors (forbidden/unavailable/conflict) to onFrameError", async () => {
    const fakeWs = createFakeWs();
    (window as { orkbotDesktop?: unknown }).orkbotDesktop = {
      transport: { openWebSocket: vi.fn(async () => fakeWs.socket) },
    };

    const onFrameError = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<NativeComputerScreen botId="bot-err" onFrameError={onFrameError} />);
    });

    await act(async () => {
      fakeWs.push({
        kind: "text",
        data: JSON.stringify({
          type: "error",
          code: "forbidden",
          message: "Control forbidden",
        }),
      });
    });

    await vi.waitFor(() => {
      expect(onFrameError).toHaveBeenCalledWith("Control forbidden");
    });
    expect(frameRpc).not.toHaveBeenCalled();

    act(() => root.unmount());
  });
});
