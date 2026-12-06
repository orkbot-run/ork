// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectMcpOauth, MCP_OAUTH_CHANNEL, mcpOAuthRedirectUri } from "./mcp-connect";
import { rpc } from "./rpc";

const context = vi.hoisted(() => ({ isCurrent: vi.fn(() => true) }));
vi.mock("./rpc", () => {
  const rpc = { mcp: { oauth: { begin: vi.fn(), complete: vi.fn() } } };
  return { rpc, captureRpcContext: () => ({ client: rpc, isCurrent: context.isCurrent }) };
});

const authorization = "https://identity.example.test/authorize?state=fixture";

function environment(native: "desktop" | "hint" | "browser" = "desktop") {
  const channels: FakeChannel[] = [];
  class FakeChannel {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    close = vi.fn();
    constructor(public name: string) {
      channels.push(this);
    }
  }
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  const popup = { closed: false, opener: {}, close: vi.fn(), location: { href: "about:blank" } };
  const location = { origin: "https://server.example.test", assign: vi.fn() };
  const open = vi.fn(() => popup);
  vi.stubGlobal("window", {
    ...(native === "desktop" ? { orkbotDesktop: {} } : {}),
    ...(native === "hint" ? { orkbotNativeAuth: { ssoPopup: true } } : {}),
    location,
    open,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  vi.stubGlobal("document", { hasFocus: () => true });
  return { popup, location, open, channels };
}

beforeEach(() => {
  vi.useFakeTimers();
  context.isCurrent.mockReset().mockReturnValue(true);
  vi.mocked(rpc.mcp.oauth.complete).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(rpc.mcp.oauth.begin).mockReset().mockResolvedValue({
    status: "authorization_required",
    sessionId: "session-fixture",
    authorizationUrl: authorization,
  });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(["desktop", "hint"] as const)(
  "keeps MCP OAuth in the native shared-session popup (%s)",
  async (native) => {
    const { popup, location, open, channels } = environment(native);
    let navigated = "";
    Object.defineProperty(popup.location, "href", {
      set(url: string) {
        navigated = url;
        expect(popup.opener).toBeNull();
        // A provider with an existing grant may finish during the first navigation.
        channels[0]?.onmessage?.({ data: { type: "mcp-oauth-complete" } });
      },
    });
    await expect(connectMcpOauth("server-fixture")).resolves.toBe("connected");
    expect(rpc.mcp.oauth.begin).toHaveBeenCalledWith({
      serverId: "server-fixture",
    });
    expect(open).toHaveBeenCalledWith("about:blank", MCP_OAUTH_CHANNEL, expect.any(String));
    expect(navigated).toBe(authorization);
    expect(location.assign).not.toHaveBeenCalled();
    expect(channels[0]?.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("keeps the product in place when the native popup is refused", async () => {
  const { open, location } = environment();
  open.mockReturnValue(null as never);
  await expect(connectMcpOauth("server-fixture")).resolves.toBe("cancelled");
  expect(location.assign).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("cleans up a refused native popup navigation without moving the product", async () => {
  const { popup, location, channels } = environment();
  Object.defineProperty(popup.location, "href", {
    set() {
      throw new Error("Popup navigation refused");
    },
  });
  await expect(connectMcpOauth("server-fixture")).resolves.toBe("cancelled");
  expect(popup.close).toHaveBeenCalledOnce();
  expect(channels[0]?.close).toHaveBeenCalledOnce();
  expect(location.assign).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("cleans up native cancellation and ignores unrelated callback messages", async () => {
  const { popup, location, channels } = environment();
  const result = connectMcpOauth("server-fixture");
  await vi.advanceTimersByTimeAsync(0);
  channels[0]?.onmessage?.({ data: { type: "other-oauth-complete" } });
  popup.closed = true;
  await vi.advanceTimersByTimeAsync(500);
  await expect(result).resolves.toBe("cancelled");
  expect(location.assign).not.toHaveBeenCalled();
  expect(channels[0]?.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("preserves the browser fallback when no native session popup is available", async () => {
  const { open, location } = environment("browser");
  open.mockReturnValue(null as never);
  await expect(connectMcpOauth("server-fixture")).resolves.toBe("cancelled");
  expect(open).toHaveBeenCalledWith(authorization, MCP_OAUTH_CHANNEL, expect.any(String));
  expect(location.assign).toHaveBeenCalledWith(authorization);
});

it("does not open an authorization popup when the server is already connected", async () => {
  const { open } = environment();
  vi.mocked(rpc.mcp.oauth.begin).mockResolvedValue({ status: "already_connected" });
  await expect(connectMcpOauth("server-fixture")).resolves.toBe("already_connected");
  expect(open).not.toHaveBeenCalled();
});

it("uses the installation callback address in bundled-renderer setup", () => {
  expect(mcpOAuthRedirectUri("https://installation.example.test")).toBe(
    "https://installation.example.test/mcp/oauth/callback",
  );
  expect(mcpOAuthRedirectUri()).toBe("/mcp/oauth/callback");
});

it("captures the native callback and completes through the initiating workspace session", async () => {
  const { open } = environment();
  const capture = vi.fn().mockResolvedValue({ code: "provider-code", state: "session-fixture" });
  window.orkbotDesktop = { oauth: { capture } } as never;
  await expect(connectMcpOauth("server-fixture")).resolves.toBe("connected");
  expect(capture).toHaveBeenCalledWith(authorization, "session-fixture");
  expect(rpc.mcp.oauth.complete).toHaveBeenCalledWith({
    sessionId: "session-fixture",
    code: "provider-code",
    state: "session-fixture",
  });
  expect(open).not.toHaveBeenCalled();
});

it.each(["session", "state", "failure"])(
  "rejects late or mismatched native completion (%s)",
  async (change) => {
    environment();
    const capture = vi.fn(async () => {
      if (change === "failure") throw new Error("closed");
      if (change === "session") context.isCurrent.mockReturnValue(false);
      return {
        code: "provider-code",
        state: change === "state" ? "other-session" : "session-fixture",
      };
    });
    window.orkbotDesktop = { oauth: { capture } } as never;
    await expect(connectMcpOauth("server-fixture")).resolves.toBe("cancelled");
    expect(rpc.mcp.oauth.complete).not.toHaveBeenCalled();
  },
);

it("reports a failed server-side token exchange instead of treating it as user cancellation", async () => {
  environment();
  window.orkbotDesktop = {
    oauth: {
      capture: vi.fn().mockResolvedValue({ code: "provider-code", state: "session-fixture" }),
    },
  } as never;
  vi.mocked(rpc.mcp.oauth.complete).mockRejectedValue(new Error("Token exchange rejected"));
  await expect(connectMcpOauth("server-fixture")).rejects.toThrow("Token exchange rejected");
});

describe("desktop system-browser loopback OAuth", () => {
  function mockLoopbackBridge() {
    let listener: ((callback: { code: string; state?: string; iss?: string }) => void) | undefined;
    const unsubscribe = vi.fn(() => {
      listener = undefined;
    });
    const onCallback = vi.fn(
      (cb: (callback: { code: string; state?: string; iss?: string }) => void) => {
        listener = cb;
        return unsubscribe;
      },
    );
    const capture = vi.fn();
    const cancel = vi.fn().mockResolvedValue(undefined);
    const open = vi.fn().mockResolvedValue(undefined);
    window.orkbotDesktop = {
      oauth: { capture, open, cancel, onCallback },
    } as never;
    return {
      capture,
      open,
      cancel,
      onCallback,
      unsubscribe,
      emit: (cb: { code: string; state?: string; iss?: string }) => listener?.(cb),
    };
  }

  it("opens regular browser when begin returns a matching loopback redirect URI", async () => {
    const { open: windowOpen } = environment();
    const bridge = mockLoopbackBridge();
    vi.mocked(rpc.mcp.oauth.begin).mockImplementation(async ({ loopbackPort }) => {
      expect(loopbackPort).toBeGreaterThanOrEqual(49_152);
      expect(loopbackPort).toBeLessThanOrEqual(65_535);
      const redirect = `http://127.0.0.1:${loopbackPort}/mcp/oauth/callback`;
      return {
        status: "authorization_required",
        sessionId: "session-loopback",
        authorizationUrl: `https://identity.example.test/authorize?state=session-loopback&redirect_uri=${encodeURIComponent(redirect)}`,
      };
    });

    const pending = connectMcpOauth("server-fixture");
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.open).toHaveBeenCalledTimes(1);
    expect(bridge.capture).not.toHaveBeenCalled();
    expect(windowOpen).not.toHaveBeenCalled();

    // Unrelated OAuth callback state is ignored.
    bridge.emit({ code: "wrong-code", state: "other-session" });
    expect(rpc.mcp.oauth.complete).not.toHaveBeenCalled();

    bridge.emit({ code: "loopback-code", state: "session-loopback" });
    await expect(pending).resolves.toBe("connected");
    expect(rpc.mcp.oauth.complete).toHaveBeenCalledWith({
      sessionId: "session-loopback",
      code: "loopback-code",
      state: "session-loopback",
    });
    expect(bridge.unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("falls back to capture when server returns a non-loopback redirect URI (pre-registered web client)", async () => {
    environment();
    const bridge = mockLoopbackBridge();
    bridge.capture.mockResolvedValue({ code: "web-code", state: "session-fixture" });
    vi.mocked(rpc.mcp.oauth.begin).mockResolvedValue({
      status: "authorization_required",
      sessionId: "session-fixture",
      authorizationUrl: `${authorization}&redirect_uri=${encodeURIComponent("https://server.example.test/mcp/oauth/callback")}`,
    });

    await expect(connectMcpOauth("server-fixture")).resolves.toBe("connected");
    expect(bridge.open).not.toHaveBeenCalled();
    expect(bridge.capture).toHaveBeenCalledOnce();
    expect(rpc.mcp.oauth.complete).toHaveBeenCalledWith({
      sessionId: "session-fixture",
      code: "web-code",
      state: "session-fixture",
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels the native loopback listener and returns cancelled on timeout", async () => {
    environment();
    const bridge = mockLoopbackBridge();
    let expectedAuthUrl = "";
    vi.mocked(rpc.mcp.oauth.begin).mockImplementation(async ({ loopbackPort }) => {
      const redirect = `http://127.0.0.1:${loopbackPort}/mcp/oauth/callback`;
      expectedAuthUrl = `https://identity.example.test/authorize?state=session-timeout&redirect_uri=${encodeURIComponent(redirect)}`;
      return {
        status: "authorization_required",
        sessionId: "session-timeout",
        authorizationUrl: expectedAuthUrl,
      };
    });

    const pending = connectMcpOauth("server-fixture");
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
    await expect(pending).resolves.toBe("cancelled");
    expect(bridge.cancel).toHaveBeenCalledWith(expectedAuthUrl);
    expect(bridge.unsubscribe).toHaveBeenCalledOnce();
    expect(rpc.mcp.oauth.complete).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retries once with a fresh loopback port when binding fails on the first attempt", async () => {
    environment();
    const bridge = mockLoopbackBridge();
    let attempt = 0;
    bridge.open.mockImplementation(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("Could not listen for sign-in.");
    });
    vi.mocked(rpc.mcp.oauth.begin).mockImplementation(async ({ loopbackPort }) => {
      const redirect = `http://127.0.0.1:${loopbackPort}/mcp/oauth/callback`;
      return {
        status: "authorization_required",
        sessionId: `session-try-${loopbackPort}`,
        authorizationUrl: `https://identity.example.test/authorize?state=session-try-${loopbackPort}&redirect_uri=${encodeURIComponent(redirect)}`,
      };
    });

    const pending = connectMcpOauth("server-fixture");
    await vi.advanceTimersByTimeAsync(0);
    expect(rpc.mcp.oauth.begin).toHaveBeenCalledTimes(2);
    expect(bridge.open).toHaveBeenCalledTimes(2);
    const secondCall = vi.mocked(rpc.mcp.oauth.begin).mock.calls[1]?.[0];
    bridge.emit({ code: "retry-code", state: `session-try-${secondCall?.loopbackPort}` });
    await expect(pending).resolves.toBe("connected");
    expect(vi.getTimerCount()).toBe(0);
  });
});
