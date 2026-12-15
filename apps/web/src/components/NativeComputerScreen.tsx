// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { useLingui } from "@lingui/react/macro";
import type { ComputerFrame, RpcInput } from "@orkbot/contracts";
import { startComputerFrames } from "@orkbot/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { authClient } from "../lib/auth";
import type { ComputerStreamFrame, ComputerStreamHandle } from "../lib/computer-stream";
import { openComputerStream } from "../lib/computer-stream";
import { desktopBridge } from "../lib/desktop";
import { captureRpcContext, selectedSpaceId } from "../lib/rpc";
import { errorText } from "../lib/user-error";
import { TeachCaptureOverlay } from "./teach/TeachCaptureOverlay";
import { registerComputerStreamInput } from "./teach/teach-computer-input-chain";

const WS_RETRY_DELAYS_MS = [500, 1000, 2000] as const;
const IGNORE_INPUT_ERROR = () => undefined;

/** Render live computer frames over scoped WebSocket (with HTTP polling fallback). */
export function NativeComputerScreen({
  botId,
  interactive = false,
  onFrameError,
}: {
  botId: string;
  interactive?: boolean;
  onFrameError?: (message: string) => void;
}) {
  const { t } = useLingui();
  const session = authClient.useSession();
  const spaceId = selectedSpaceId();
  const scope = useMemo(() => {
    const { client, isCurrent } = captureRpcContext(spaceId);
    return {
      isCurrent,
      read: (previous: string | undefined, signal: AbortSignal) =>
        client.computer.frame({ botId, previous }, { signal }),
      input: (input: RpcInput<"computer/input">) => client.computer.input(input),
    };
  }, [spaceId, session.data?.session.id, botId]);
  const reading = useRef<{ scope: typeof scope; stop(): void } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pollValue, setPollValue] = useState<{ scope: typeof scope; frame: ComputerFrame } | null>(
    null,
  );
  const [wsDimensions, setWsDimensions] = useState<{
    scope: typeof scope;
    width: number;
    height: number;
  } | null>(null);
  const [wsFallbackFrame, setWsFallbackFrame] = useState<{
    scope: typeof scope;
    url: string;
    width: number;
    height: number;
  } | null>(null);
  const [transportMode, setTransportMode] = useState<{
    scope: typeof scope;
    mode: "ws" | "http";
  } | null>(null);
  const [failure, setFailure] = useState<{ scope: typeof scope; error: unknown } | null>(null);
  const onError = useCallback(
    (error: unknown) => {
      if (!scope.isCurrent()) return;
      if (reading.current?.scope !== scope) return;
      reading.current.stop();
      setPollValue(null);
      setWsDimensions(null);
      setWsFallbackFrame(null);
      setFailure({ scope, error });
    },
    [scope],
  );
  useEffect(() => {
    setPollValue(null);
    setWsDimensions(null);
    setWsFallbackFrame(null);
    setFailure(null);

    const openWebSocket = desktopBridge()?.transport?.openWebSocket;
    let active = true;
    let stopHttp: (() => void) | null = null;
    let streamHandle: ComputerStreamHandle | null = null;
    let unregisterInput: (() => void) | null = null;
    let retryTimer: number | null = null;
    let wsRetries = 0;
    let fallbackObjectUrl: string | null = null;

    const clearFallbackUrl = () => {
      if (fallbackObjectUrl) {
        URL.revokeObjectURL(fallbackObjectUrl);
        fallbackObjectUrl = null;
      }
    };

    const cleanupStream = () => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      unregisterInput?.();
      unregisterInput = null;
      streamHandle?.close();
      streamHandle = null;
    };

    const startHttpPolling = () => {
      if (!active || !scope.isCurrent() || stopHttp) return;
      cleanupStream();
      clearFallbackUrl();
      setWsDimensions(null);
      setWsFallbackFrame(null);
      setTransportMode({ scope, mode: "http" });
      stopHttp = startComputerFrames({
        read: scope.read,
        isCurrent: scope.isCurrent,
        onFrame: (frame) => {
          if (active) setPollValue({ scope, frame });
        },
        onError,
      });
    };

    const drawToCanvas = async (blob: Blob, width: number, height: number): Promise<boolean> => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext?.("2d") ?? null;
      if (!canvas || !ctx || typeof createImageBitmap !== "function") return false;
      try {
        const bitmap = await createImageBitmap(blob);
        try {
          if (!active || !scope.isCurrent()) return true;
          if (canvas.width !== width) canvas.width = width;
          if (canvas.height !== height) canvas.height = height;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(bitmap, 0, 0);
        } finally {
          bitmap.close();
        }
        return true;
      } catch {
        return false;
      }
    };

    const renderWsFrame = async ({ meta, imageBytes }: ComputerStreamFrame) => {
      if (!active || !scope.isCurrent()) return;
      const blob = new Blob([new Uint8Array(imageBytes)], { type: meta.mimeType });
      if (await drawToCanvas(blob, meta.width, meta.height)) {
        clearFallbackUrl();
        setWsFallbackFrame((prev) => (prev?.scope === scope ? null : prev));
        setWsDimensions((prev) =>
          prev?.scope === scope && prev.width === meta.width && prev.height === meta.height
            ? prev
            : { scope, width: meta.width, height: meta.height },
        );
        return;
      }
      if (typeof URL.createObjectURL !== "function") return;
      const url = URL.createObjectURL(blob);
      if (!active || !scope.isCurrent()) {
        URL.revokeObjectURL(url);
        return;
      }
      const previousUrl = fallbackObjectUrl;
      fallbackObjectUrl = url;
      setWsFallbackFrame({ scope, url, width: meta.width, height: meta.height });
      setWsDimensions(null);
      if (previousUrl) URL.revokeObjectURL(previousUrl);
    };

    const connectWs = () => {
      if (!active || !scope.isCurrent() || !openWebSocket) return;
      setTransportMode({ scope, mode: "ws" });
      let sawTerminalServerError = false;
      const handle = openComputerStream({
        botId,
        spaceId,
        openWebSocket,
        isCurrent: () => active && scope.isCurrent(),
        onReady: () => {
          wsRetries = 0;
        },
        onFrame: renderWsFrame,
        onError: (err) => {
          if (!active || !scope.isCurrent()) return;
          if (err.code === "forbidden" || err.code === "unavailable" || err.code === "conflict") {
            sawTerminalServerError = true;
            unregisterInput?.();
            unregisterInput = null;
            if (streamHandle === handle) streamHandle = null;
            handle.close();
            onError(new Error(err.message));
          }
        },
        onClose: (beforeReady) => {
          if (!active || !scope.isCurrent() || sawTerminalServerError) return;
          unregisterInput?.();
          unregisterInput = null;
          if (streamHandle === handle) streamHandle = null;
          if (beforeReady) {
            startHttpPolling();
            return;
          }
          const delay = WS_RETRY_DELAYS_MS[wsRetries];
          if (delay === undefined) {
            startHttpPolling();
            return;
          }
          wsRetries += 1;
          retryTimer = window.setTimeout(() => {
            retryTimer = null;
            connectWs();
          }, delay);
        },
      });
      streamHandle = handle;
      unregisterInput = registerComputerStreamInput(botId, {
        sendInputs: (events) => handle.sendInputs(events),
        flush: () => handle.flush(),
      });
    };

    reading.current = {
      scope,
      stop: () => {
        active = false;
        cleanupStream();
        stopHttp?.();
        clearFallbackUrl();
      },
    };

    if (openWebSocket) {
      connectWs();
    } else {
      startHttpPolling();
    }

    return () => {
      active = false;
      cleanupStream();
      stopHttp?.();
      clearFallbackUrl();
      if (reading.current?.scope === scope) reading.current = null;
    };
  }, [botId, spaceId, scope, onError]);

  const error = failure?.scope === scope ? failure.error : null;
  const message = error ? errorText(error, t`Could not load the desktop.`) : null;
  useEffect(() => {
    if (message && scope.isCurrent()) onFrameError?.(message);
  }, [message, onFrameError, scope]);

  const activeMode = transportMode?.scope === scope ? transportMode.mode : "http";
  const pollFrame = pollValue?.scope === scope && scope.isCurrent() ? pollValue.frame : null;
  const wsSize = wsDimensions?.scope === scope && scope.isCurrent() ? wsDimensions : null;
  const wsFallback = wsFallbackFrame?.scope === scope && scope.isCurrent() ? wsFallbackFrame : null;
  const canvasVisible = !message && activeMode === "ws" && wsSize !== null && wsFallback === null;
  const fallbackSrc = message
    ? null
    : wsFallback
      ? wsFallback.url
      : pollFrame
        ? `data:${pollFrame.mimeType};base64,${pollFrame.data}`
        : null;
  const screenSize = wsSize ?? wsFallback ?? pollFrame;

  return (
    <div
      data-computer-screen="true"
      className="relative flex h-full w-full items-center justify-center overflow-hidden bg-background"
    >
      {!message && activeMode === "ws" ? (
        <canvas
          ref={canvasRef}
          aria-label={t`Bot screen`}
          className={canvasVisible ? "absolute inset-0 h-full w-full object-contain" : "hidden"}
        />
      ) : null}
      {fallbackSrc ? (
        <img
          alt={t`Bot screen`}
          className="absolute inset-0 h-full w-full object-contain"
          draggable={false}
          onError={() => onError(new Error(t`Could not load the desktop.`))}
          src={fallbackSrc}
        />
      ) : null}
      {!canvasVisible && !fallbackSrc ? (
        <span className="px-6 text-center text-sm text-muted-foreground">
          {message ?? t`Connecting…`}
        </span>
      ) : null}
      {screenSize && !message ? (
        <TeachCaptureOverlay
          botId={botId}
          skill={null}
          live
          enabled={interactive}
          screenWidth={screenSize.width}
          screenHeight={screenSize.height}
          send={scope.input}
          useStream={activeMode === "ws"}
          onInputError={IGNORE_INPUT_ERROR}
        />
      ) : null}
    </div>
  );
}
