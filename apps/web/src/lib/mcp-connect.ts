// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited OAuth completion is preserved; native popup session handling is an Ork addition.

import { desktopBridge, supportsNativeSsoPopup } from "./desktop";
import { MCP_OAUTH_CHANNEL } from "./mcp-oauth-channel";
import { captureRpcContext } from "./rpc";

export { MCP_OAUTH_CHANNEL } from "./mcp-oauth-channel";

const MCP_OAUTH_TIMEOUT_MS = 2 * 60 * 1000;
const EPHEMERAL_PORT_MIN = 49_152;
const EPHEMERAL_PORT_MAX = 65_535;
const EPHEMERAL_PORT_RANGE = EPHEMERAL_PORT_MAX - EPHEMERAL_PORT_MIN + 1;

export type McpOauthResult =
  | "connected"
  | "cancelled"
  | "already_connected"
  | "authorization_not_requested";

function pickLoopbackPort(): number {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buffer = new Uint32Array(1);
    crypto.getRandomValues(buffer);
    return EPHEMERAL_PORT_MIN + ((buffer[0] ?? 0) % EPHEMERAL_PORT_RANGE);
  }
  return EPHEMERAL_PORT_MIN + Math.floor(Math.random() * EPHEMERAL_PORT_RANGE);
}

function hasRedirectUri(authorizationUrl: string, expectedRedirectUri: string): boolean {
  try {
    return new URL(authorizationUrl).searchParams.get("redirect_uri") === expectedRedirectUri;
  } catch {
    return false;
  }
}

function isLoopbackListenError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /could not listen|no loopback address/i.test(message);
}

/** Run the browser OAuth popup flow for an MCP server: request an
 * authorization URL, open the popup, and wait until the callback page
 * broadcasts completion or the popup is closed without finishing.
 *
 * The BroadcastChannel (not window.opener) is the completion signal because
 * provider login pages with COOP sever the opener link. */
/** Where providers send the user back; a pre-registered client must allow it. */
export function mcpOAuthRedirectUri(serverOrigin?: string): string {
  return serverOrigin ? new URL("/mcp/oauth/callback", serverOrigin).href : "/mcp/oauth/callback";
}

type SystemBrowserOAuth = {
  open: (authorizationUrl: string) => Promise<void>;
  onCallback: NonNullable<ReturnType<typeof desktopBridge>>["oauth"]["onCallback"];
  cancel?: (authorizationUrl: string) => Promise<void>;
};

async function openInSystemBrowser(
  desktopOAuth: SystemBrowserOAuth,
  authorizationUrl: string,
  sessionId: string,
  isCurrent: () => boolean,
): Promise<{ code: string; state: string } | null> {
  let settleWait: (value: { code: string; state: string } | null) => void = () => undefined;
  const callbackPromise = new Promise<{ code: string; state: string } | null>((resolve) => {
    let settled = false;
    let timer = 0;
    let unsubscribe = () => {};
    settleWait = (value: { code: string; state: string } | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      unsubscribe();
      resolve(value);
    };
    unsubscribe = desktopOAuth.onCallback((callback) => {
      if (callback.state !== sessionId) return;
      settleWait({ code: callback.code, state: callback.state });
    });
    timer = window.setTimeout(() => {
      void desktopOAuth.cancel?.(authorizationUrl).catch(() => undefined);
      settleWait(null);
    }, MCP_OAUTH_TIMEOUT_MS);
  });
  try {
    await desktopOAuth.open(authorizationUrl);
  } catch (error) {
    settleWait(null);
    throw error;
  }
  const callback = await callbackPromise;
  if (!callback || !isCurrent()) {
    void desktopOAuth.cancel?.(authorizationUrl).catch(() => undefined);
    return null;
  }
  return callback;
}

export async function connectMcpOauth(serverId: string): Promise<McpOauthResult> {
  const { client, isCurrent } = captureRpcContext();
  const desktopOAuth = desktopBridge()?.oauth;
  const openSystemBrowser = desktopOAuth?.open;
  const hasCallbackListener =
    typeof (desktopOAuth as { onCallback?: unknown } | undefined)?.onCallback === "function";
  let started: Awaited<ReturnType<typeof client.mcp.oauth.begin>> | undefined;

  if (desktopOAuth && openSystemBrowser && hasCallbackListener) {
    const systemBrowserOAuth: SystemBrowserOAuth = {
      open: openSystemBrowser,
      onCallback: desktopOAuth.onCallback,
      cancel: desktopOAuth.cancel,
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const loopbackPort = pickLoopbackPort();
      const loopbackRedirect = `http://127.0.0.1:${loopbackPort}/mcp/oauth/callback`;
      started = await client.mcp.oauth.begin({ serverId, loopbackPort });
      if (!isCurrent()) return "cancelled";
      if (started.status !== "authorization_required") return started.status;
      if (!hasRedirectUri(started.authorizationUrl, loopbackRedirect)) break;
      try {
        const callback = await openInSystemBrowser(
          systemBrowserOAuth,
          started.authorizationUrl,
          started.sessionId,
          isCurrent,
        );
        if (!callback || !isCurrent()) return "cancelled";
        await client.mcp.oauth.complete({
          sessionId: started.sessionId,
          code: callback.code,
          state: callback.state,
        });
        return isCurrent() ? "connected" : "cancelled";
      } catch (error) {
        if (attempt === 0 && isLoopbackListenError(error)) continue;
        throw error;
      }
    }
  } else {
    started = await client.mcp.oauth.begin({ serverId });
    if (!isCurrent()) return "cancelled";
    if (started.status !== "authorization_required") return started.status;
  }

  if (!started || started.status !== "authorization_required") return "cancelled";
  const capture = desktopOAuth?.capture;
  if (capture) {
    const callback = await capture(started.authorizationUrl, started.sessionId).catch(() => null);
    if (!callback || !isCurrent() || callback.state !== started.sessionId) return "cancelled";
    await client.mcp.oauth.complete({
      sessionId: started.sessionId,
      code: callback.code,
      state: callback.state,
    });
    return isCurrent() ? "connected" : "cancelled";
  }
  const native = supportsNativeSsoPopup();
  const popup = window.open(
    native ? "about:blank" : started.authorizationUrl,
    MCP_OAUTH_CHANNEL,
    "popup,width=560,height=720",
  );
  if (!popup) {
    // A native product must keep its authenticated document and shared-cookie popup.
    if (!native) window.location.assign(started.authorizationUrl);
    return "cancelled";
  }
  return await new Promise<McpOauthResult>((resolve) => {
    const channel = new BroadcastChannel(MCP_OAUTH_CHANNEL);
    let settled = false;
    let pollTimer = 0;
    let timeoutTimer = 0;
    const finish = (result: McpOauthResult) => {
      if (settled) return;
      settled = true;
      window.clearInterval(pollTimer);
      window.clearTimeout(timeoutTimer);
      channel.close();
      resolve(result);
    };
    // COOP makes an open popup read as closed, but it keeps focus until the
    // user really closes it.
    pollTimer = window.setInterval(() => {
      if (popup.closed && document.hasFocus()) finish("cancelled");
    }, 500);
    timeoutTimer = window.setTimeout(() => {
      popup.close();
      finish("cancelled");
    }, MCP_OAUTH_TIMEOUT_MS);
    channel.onmessage = (event: MessageEvent) => {
      if ((event.data as { type?: string } | null)?.type !== "mcp-oauth-complete") return;
      finish("connected");
    };
    if (native) {
      // Tauri can create a related popup only from a trusted same-origin or blank entry.
      // Subscribe first so an already authorized provider cannot outrun completion capture.
      try {
        popup.opener = null;
        popup.location.href = started.authorizationUrl;
      } catch {
        popup.close();
        finish("cancelled");
      }
    }
  });
}
