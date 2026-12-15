// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache-2.0 proxy behavior is preserved. Native callback routing is an Ork addition.

import { isIP } from "node:net";
import { COMPUTER_STREAM_PATH } from "@orkbot/contracts/computer-frame";
import { INSTALLATION_TRANSPORT_PATH } from "@orkbot/contracts/installation-transport";
import { USER_DEVICE_CONNECT_PATH } from "@orkbot/contracts/user-devices";
import type { ProxyOptions } from "vite";
import { appendForwardedFor } from "./forwarded-for.js";

/** Vite treats a proxy key starting with `^` as a pattern for the request's path and query. */
export const DEVICE_SOCKET = `^${USER_DEVICE_CONNECT_PATH}(?:\\?|$)`;
export const INSTALLATION_TRANSPORT_SOCKET = `^${INSTALLATION_TRANSPORT_PATH}(?:\\?|$)`;
export const COMPUTER_STREAM_SOCKET = `^${COMPUTER_STREAM_PATH}(?:\\?|$)`;

/**
 * What the Vite development server forwards to the API. Production uses the Node gateway.
 * `allowedHosts` reads the running server's own list: Vite checks it for plain requests but not
 * for the upgrades its proxy forwards.
 */
export function apiProxy(
  target: string,
  allowedHosts: () => readonly string[] | true,
): Record<string, ProxyOptions> {
  const options = (upgrades: boolean): ProxyOptions => ({
    target,
    changeOrigin: true,
    ws: upgrades,
    ...(upgrades
      ? {
          bypass: (req) => {
            const hosts = allowedHosts();
            return hosts === true || hostAllowed(req.headers.host, hosts) ? undefined : false;
          },
        }
      : {}),
    // Append the hop this proxy saw, so the API never mistakes a caller's own header for its
    // address. The API reads past this hop only when it is listed in TRUSTED_PROXIES.
    configure: (proxy) => {
      proxy.on("proxyReq", (proxyReq, req) => {
        proxyReq.setHeader("x-forwarded-for", appendForwardedFor(req));
      });
      if (upgrades) {
        proxy.on("proxyReqWs", (proxyReq, req) => {
          proxyReq.setHeader("x-forwarded-for", appendForwardedFor(req));
        });
      }
    },
  });
  return {
    "/api": options(false),
    "^/callback(?:\\?|$)": options(false),
    // Exact API WebSocket endpoints; Vite matches other keys as prefixes, so these are anchored.
    [DEVICE_SOCKET]: options(true),
    [INSTALLATION_TRANSPORT_SOCKET]: options(true),
    [COMPUTER_STREAM_SOCKET]: options(true),
    "/rpc": options(false),
    // Native app domain association, served by the API from deployment settings.
    "/.well-known/apple-app-site-association": options(false),
    "/.well-known/assetlinks.json": options(false),
  };
}

/** Vite's own Host check for plain requests (isHostAllowedInternal), which it doesn't export. */
export function hostAllowed(host: string | undefined, allowedHosts: readonly string[]): boolean {
  if (host === undefined) return true;
  if (/^(?:file|.+-extension):/i.test(host)) return true;
  const trimmed = host.trim();
  if (trimmed[0] === "[") {
    const end = trimmed.indexOf("]");
    return end >= 0 && isIP(trimmed.slice(1, end)) === 6;
  }
  const colon = trimmed.indexOf(":");
  const hostname = colon === -1 ? trimmed : trimmed.slice(0, colon);
  if (isIP(hostname) === 4) return true;
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
  return allowedHosts.some(
    (allowed) =>
      allowed === hostname ||
      (allowed[0] === "." && (allowed.slice(1) === hostname || hostname.endsWith(allowed))),
  );
}
