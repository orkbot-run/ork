// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache material; native revocation retry integration is PolyForm-covered. See LICENSE.md.

import { createRpcLink } from "@orkbot/client-transport";
import type { AiConsentStatus, AppContract, ProductEvent } from "@orkbot/contracts";
import {
  CLIENT_BUILD_HEADER,
  CLIENT_PROTOCOL_HEADER,
  CLIENT_PROTOCOL_VERSION,
  formatClientBuild,
  isServerUpdateRecoveryRequest,
  SERVER_UPDATE_RECOVERY_PROTOCOL,
} from "@orkbot/contracts";
import {
  AiConsentBlocked,
  aiConsentTarget,
  aiDataUsesForProcedure,
  cancelResponseBody,
  displayIdentityEvent,
  displayIdentityResult,
  ensureAiDataConsent,
} from "@orkbot/core";
import { clientCorrelationHeaders, responseCorrelation } from "@orkbot/logging/monitoring";
import { createORPCClient } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { cancelAiConsentPrompts, promptAiConsent } from "./ai-consent";
import { authClient } from "./auth";
import { isLeavingSession, sessionChangedUnderPage } from "./call-session";
import { CLIENT_BUILD } from "./client-build";
import { desktopBridge } from "./desktop";
import { i18n } from "./i18n";
import { identityLabels } from "./identity-display";
import { reportClientError } from "./monitoring";

const SPACE_STORAGE_KEY = "orkbot:space-id";
export const SPACE_UNAVAILABLE_NOTICE_KEY = "orkbot:space-unavailable-notice";
export const ORGANIZATION_SPACES_STORAGE_KEY = "orkbot:org-spaces";
export const RPC_AUTHENTICATED_OK_EVENT = "orkbot:rpc-authenticated-ok";

let spaceSelectionGeneration = 0;

type RpcClientContext = {
  spaceId?: string | null;
  isCurrent?: () => boolean;
  priority?: RequestInit["priority"];
};

export function selectedSpaceId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(SPACE_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Fired after the selected Space changes, so per-organization state (billing) can reload. */
export const SPACE_SELECTED_EVENT = "orkbot:space-selected";

/** The authenticated shell can provide its effective default when no selection is saved yet. */
export function selectSpace(id: string, defaultSpaceId?: string): boolean {
  const previous = selectedSpaceId();
  if (previous === id) return true;
  let selected: boolean;
  try {
    window.localStorage.setItem(SPACE_STORAGE_KEY, id);
    selected = true;
  } catch {
    try {
      // Write failed but the desired selection is already durable — treat as success.
      selected = window.localStorage.getItem(SPACE_STORAGE_KEY) === id;
    } catch {
      selected = false;
    }
  }
  if (selected && (previous ?? defaultSpaceId) !== id) {
    spaceSelectionGeneration += 1;
    cancelAiConsentPrompts();
    window.dispatchEvent(new Event(SPACE_SELECTED_EVENT));
  }
  return selected;
}

export function clearSpaceSelection(): void {
  spaceSelectionGeneration += 1;
  cancelAiConsentPrompts();
  try {
    window.localStorage.removeItem(SPACE_STORAGE_KEY);
    window.localStorage.removeItem(ORGANIZATION_SPACES_STORAGE_KEY);
  } catch {
    // Ignore storage failures on sign-out / reset paths.
  }
}

/** Retire in-flight work without discarding remembered choices for other organizations. */
export function forgetSelectedSpace(): void {
  spaceSelectionGeneration += 1;
  cancelAiConsentPrompts();
  try {
    window.localStorage.removeItem(SPACE_STORAGE_KEY);
  } catch {
    // Without storage the next request will recheck the selection.
  }
}

/** Adds `x-orkbot-space-id` when a space is selected. */
export function withSpaceHeaders(
  init?: HeadersInit,
  spaceId: string | null = selectedSpaceId(),
): Headers {
  const headers = new Headers(init);
  if (spaceId) headers.set("x-orkbot-space-id", spaceId);
  else headers.delete("x-orkbot-space-id");
  return headers;
}

const responseListeners = new Set<(response: Response) => void>();

/** Every API reply, for the build handshake; RPC callers still get their own result. */
export function onRpcResponse(listener: (response: Response) => void): () => void {
  responseListeners.add(listener);
  return () => {
    responseListeners.delete(listener);
  };
}

const link = createRpcLink<RpcClientContext>({
  url: () =>
    typeof window === "undefined" ? "http://127.0.0.1:5173/rpc" : `${window.location.origin}/rpc`,
  headers: (options) => {
    const spaceId =
      options.context.spaceId === undefined ? selectedSpaceId() : options.context.spaceId;
    const correlation = clientCorrelationHeaders();
    const headers = withSpaceHeaders(undefined, spaceId);
    headers.set(CLIENT_PROTOCOL_HEADER, String(CLIENT_PROTOCOL_VERSION));
    if (CLIENT_BUILD) headers.set(CLIENT_BUILD_HEADER, formatClientBuild("web", CLIENT_BUILD));
    for (const [key, value] of Object.entries(correlation)) headers.set(key, value);
    return headers;
  },
  fetch: async (input, init, options) => {
    const assertCurrent = (response?: Response) => {
      if (options.context.isCurrent && !options.context.isCurrent()) {
        if (response) cancelResponseBody(response);
        throw new DOMException("Session changed", "AbortError");
      }
    };
    assertCurrent();
    const request = new Request(input, init);
    if (
      isServerUpdateRecoveryRequest(
        new URL(request.url).pathname,
        request.method,
        String(SERVER_UPDATE_RECOVERY_PROTOCOL),
      )
    )
      request.headers.set(CLIENT_PROTOCOL_HEADER, String(SERVER_UPDATE_RECOVERY_PROTOCOL));
    const spaceId = request.headers.get("x-orkbot-space-id");
    let response: Response;
    try {
      response = await fetch(request, {
        ...init,
        headers: request.headers,
        credentials: "include",
        // Keep cancellation attached directly to fetch rather than only a cloned Request.
        signal: options.signal,
        ...(options.context.priority ? { priority: options.context.priority } : {}),
      });
    } catch (error) {
      assertCurrent();
      if (!options.signal?.aborted)
        reportClientError(error, "rpc.transport", responseCorrelation(request.headers));
      throw error;
    }
    assertCurrent(response);
    // Server exceptions are reported by the API; do not report every HTTP failure twice.
    recheckSessionOnUnauthorized(response.status);
    if (response.status === 401 && spaceId && spaceId === selectedSpaceId())
      void leaveUnavailableSpace(spaceId, options.context.isCurrent);
    return response;
  },
  onResponse: (response, call) => {
    const current = () => !call.context.isCurrent || call.context.isCurrent();
    if (!current()) throw new DOMException("Session changed", "AbortError");
    if (response.ok) {
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(new Event(RPC_AUTHENTICATED_OK_EVENT));
      }
      void Promise.resolve()
        .then(() => (current() ? desktopBridge()?.accounts?.retryRevocations?.() : undefined))
        .catch(() => undefined);
    }
    for (const listener of responseListeners) {
      if (!current()) break;
      listener(response);
    }
  },
});

/**
 * A 401 means the session behind the app's last known user may be gone, but Better Auth only
 * rechecks it on focus or a timer, so a backgrounded window would keep its stale user (and every
 * screen that polls) indefinitely. Recheck now: a signed-out answer routes to sign-in.
 */
export function recheckSessionOnUnauthorized(status: number): void {
  if (status === 401) authClient.$store.notify("$sessionSignal");
}

let leavingSpace: Promise<void> | null = null;

/**
 * The server answers 401 when the selected space is no longer one of the user's, for instance
 * after they are removed from it, and every request would keep failing. Managed sessions require
 * explicit proof of removal: their unscoped organization list omits other authorized workspaces.
 */
export function leaveUnavailableSpace(spaceId: string, isCurrent?: () => boolean): Promise<void> {
  if (isCurrent && !isCurrent()) return Promise.resolve();
  const generation = spaceSelectionGeneration;
  leavingSpace ??= (async () => {
    try {
      const context = { spaceId: null, ...(isCurrent ? { isCurrent } : {}) };
      const desktop = desktopBridge();
      if (desktop && !desktop.accounts?.workspaceTarget) return;
      const target = await desktop?.accounts?.workspaceTarget?.();
      if (target) {
        // Managed organization lists only cover the session's admission, not its peers.
        // Missing from that list is not evidence that a selected peer lost access.
        if ((await rpc.spaces.accessStatus({ spaceId }, { context })) !== "removed") return;
      } else {
        const { organizations } = await rpc.organizations.list(undefined, { context });
        if (organizations.some((organization) => organization.spaceIds.includes(spaceId))) return;
      }
      if (
        (isCurrent && !isCurrent()) ||
        generation !== spaceSelectionGeneration ||
        selectedSpaceId() !== spaceId
      )
        return;
      forgetSelectedSpace();
      if (desktopBridge()?.server?.change) {
        try {
          window.sessionStorage.setItem(SPACE_UNAVAILABLE_NOTICE_KEY, "1");
        } catch {
          // The app can still leave the inaccessible space without a saved notice.
        }
      }
      window.location.reload();
    } catch {
      // Signed out or unreachable: leave the selection for the next request to try again.
    } finally {
      leavingSpace = null;
    }
  })();
  return leavingSpace;
}

export type RpcClient = ContractRouterClient<AppContract, RpcClientContext>;

const displayLink = {
  call: async (...args: Parameters<typeof link.call>) => {
    const [path, input, options] = args;
    const uses = aiDataUsesForProcedure(path.join("/"), input);
    const target = aiConsentTarget(input);
    const spaceId =
      options.context.spaceId === undefined ? selectedSpaceId() : options.context.spaceId;
    const generation = spaceSelectionGeneration;
    const session = () => authClient.$store.atoms.session?.get().data;
    const originalSession = uses.length ? session() : undefined;
    const userId = originalSession?.user?.id;
    let identity = originalSession?.session?.id;
    const origin = typeof window === "undefined" ? "" : window.location.origin;
    const sameScope = () =>
      generation === spaceSelectionGeneration &&
      origin === window.location.origin &&
      !isLeavingSession() &&
      !sessionChangedUnderPage();
    const assertContext = () => {
      const current = session();
      if (
        !identity ||
        current?.session?.id !== identity ||
        current?.user?.id !== userId ||
        !sameScope()
      )
        throw new AiConsentBlocked();
    };
    const boundOptions = { ...options, context: { ...options.context, spaceId } };
    if (uses.length) {
      assertContext();
      const readStatus = () =>
        link.call(
          ["aiConsent", "status"],
          { ...target, uses },
          boundOptions,
        ) as Promise<AiConsentStatus>;
      await ensureAiDataConsent({
        uses,
        get coalesceKey() {
          return JSON.stringify([origin, identity, generation, spaceId]);
        },
        status: async () => {
          let status = await readStatus();
          const refreshed = session();
          // A replacement session for the same account can arrive while this read is pending.
          // Discard the old result and check again before any prompt, grant or message dispatch.
          if (
            userId &&
            refreshed?.user?.id === userId &&
            refreshed.session?.id &&
            refreshed.session.id !== identity &&
            sameScope() &&
            !options.context.isCurrent
          ) {
            identity = refreshed.session.id;
            status = await readStatus();
          }
          assertContext();
          return status;
        },
        prompt: async (recipient, privacyUrl) => {
          assertContext();
          const answer = await promptAiConsent(recipient, privacyUrl);
          assertContext();
          return answer;
        },
        allow: (grant) => {
          assertContext();
          return link.call(["aiConsent", "allow"], { ...target, ...grant }, boundOptions);
        },
      });
      assertContext();
    }
    const result = await link.call(path, input, uses.length ? boundOptions : options);
    if (path.join("/") === "threads/subscribe") {
      return (async function* () {
        for await (const event of result as AsyncIterable<ProductEvent>) {
          yield displayIdentityEvent(event, identityLabels());
        }
      })();
    }
    // Bootstrap can be prefetched before the locale catalog is ready. Its consumer projects it.
    return i18n.locale ? displayIdentityResult(path, result, identityLabels()) : result;
  },
};

export const rpc: RpcClient = createORPCClient(displayLink);

/** A multi-step native-renderer intent keeps its original session, server and Space. */
export function captureRpcContext(spaceId = selectedSpaceId()) {
  const identity = authClient.$store.atoms.session?.get().data?.session?.id;
  const generation = spaceSelectionGeneration;
  const origin = window.location.origin;
  const isCurrent = () =>
    Boolean(
      identity &&
        identity === authClient.$store.atoms.session?.get().data?.session?.id &&
        generation === spaceSelectionGeneration &&
        origin === window.location.origin &&
        !isLeavingSession() &&
        !sessionChangedUnderPage(),
    );
  const client: RpcClient = createORPCClient({
    call: async (path, input, options) => {
      if (!isCurrent()) throw new DOMException("Session changed", "AbortError");
      try {
        const result = await displayLink.call(path, input, {
          ...options,
          context: { ...options.context, spaceId, isCurrent },
        });
        if (!isCurrent()) throw new DOMException("Session changed", "AbortError");
        return result;
      } catch (error) {
        if (!isCurrent()) throw new DOMException("Session changed", "AbortError");
        throw error;
      }
    },
  });
  return { client, isCurrent };
}

/** Keep late async follow-up requests in the shell's original auth boundary. */
export function createSpaceRpc(spaceId: string | null): typeof rpc {
  return createORPCClient({
    call: (path, input, options) =>
      displayLink.call(path, input, {
        ...options,
        // A call that names its own space (e.g. renaming another space's section) keeps it.
        context: {
          ...options.context,
          spaceId: options.context.spaceId === undefined ? spaceId : options.context.spaceId,
        },
      }),
  });
}

const spaceClients = new Map<string, RpcClient>();

/** Reuse a client for settings without changing the selected space. */
export function rpcForSpace(spaceId: string): RpcClient {
  let client = spaceClients.get(spaceId);
  if (!client) {
    client = createSpaceRpc(spaceId);
    spaceClients.set(spaceId, client);
  }
  return client;
}
