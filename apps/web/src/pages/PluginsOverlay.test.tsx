// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// SPDX-FileCopyrightText: 2026 Ork contributors
// @vitest-environment jsdom

import type { SourcePreset } from "@orkbot/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PluginsOverlay } from "./PluginsOverlay";

const state = vi.hoisted(() => ({ generation: 0, call: vi.fn(), connectMcpOauth: vi.fn() }));
vi.mock("../lib/mcp-connect", () => ({
  connectMcpOauth: (...args: unknown[]) => state.connectMcpOauth(...args),
}));
vi.mock("../lib/rpc", async () => {
  const { createORPCClient } = await import("@orpc/client");
  const rpc = createORPCClient({ call: (path, input) => state.call(path.join("/"), input) });
  return {
    rpc,
    captureRpcContext: () => {
      const generation = state.generation;
      const isCurrent = () => generation === state.generation;
      const client = createORPCClient({
        call: async (path, input) => {
          if (!isCurrent()) throw new DOMException("Session changed", "AbortError");
          const result = await state.call(path.join("/"), input);
          if (!isCurrent()) throw new DOMException("Session changed", "AbortError");
          return result;
        },
      });
      return { client, isCurrent };
    },
  };
});
vi.mock("../lib/query", async () => {
  const { createTanstackQueryUtils } = await import("@orpc/tanstack-query");
  const { rpc } = await import("../lib/rpc");
  const queries = createTanstackQueryUtils(rpc, { path: ["fixture"] });
  return { useSpaceQueries: () => queries };
});
vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  Plural: ({ value, one, other }: { value: number; one: string; other: string }) =>
    (value === 1 ? one : other).replace("#", String(value)),
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => text + part + String(values[index] ?? ""), ""),
  }),
}));
vi.mock("../components/integrations/space-availability", () => ({
  useOwnSpaces: () => [],
  reachesOtherSpaces: () => false,
  AvailabilityControl: () => null,
  AvailabilityLabel: () => null,
}));
vi.mock("../components/integrations/IntegrationSetup", () => ({ IntegrationSetup: () => null }));
vi.mock("@orkbot/ui-web", async () => {
  const actual = await vi.importActual<typeof import("@orkbot/ui-web")>("@orkbot/ui-web");
  const contents = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    ...actual,
    Dialog: contents,
    DialogContent: ({
      children,
      showCloseButton,
    }: {
      children?: ReactNode;
      showCloseButton?: boolean;
    }) => (
      <div
        data-show-close-button={showCloseButton === undefined ? undefined : String(showCloseButton)}
      >
        {children}
      </div>
    ),
    DialogHeader: contents,
    DialogTitle: contents,
    DialogClose: contents,
    DropdownMenu: contents,
    DropdownMenuContent: contents,
    DropdownMenuSeparator: () => null,
    DropdownMenuTrigger: () => null,
    DropdownMenuItem: ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
      <button type="button" onClick={onClick}>
        {children}
      </button>
    ),
    DropdownMenuCheckboxItem: ({
      children,
      checked,
      onCheckedChange,
    }: {
      children: ReactNode;
      checked?: boolean;
      onCheckedChange?: (checked: boolean) => void;
    }) => (
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={checked}
        onClick={() => onCheckedChange?.(!checked)}
      >
        {children}
      </button>
    ),
  };
});

const item = {
  connectorId: "fixture",
  slug: "fixture-app",
  name: "Fixture app",
  logo: null,
  connected: true,
  noAuth: false,
};
const account = {
  id: "fixture-account",
  connectorId: "fixture",
  provider: item.slug,
  displayName: "Fixture account",
  status: "connected",
  capabilities: [],
  createdAt: "2026-01-01",
};
const preset: SourcePreset = {
  id: "fixture-source",
  label: "Fixture source",
  kind: "mcp",
  endpoint: "fixed",
  credential: "required",
};
let container: HTMLDivElement;
let root: Root;
let client: QueryClient;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  state.generation = 0;
  state.connectMcpOauth.mockReset().mockResolvedValue("connected");
  state.call.mockReset().mockImplementation(async (path: string) => {
    if (path === "connections/catalogSnapshot")
      return { items: [item], providers: [{ id: item.connectorId, status: "ready" }] };
    if (path === "connections/list") return [account];
    if (path === "capabilities/sourcePresets") return [preset];
    if (path === "capabilities/catalogSearch") return { enabled: false, results: [] };
    if (path === "marketplace/catalog")
      return { entries: [], unavailableRegistries: [], skippedEntries: 0 };
    return [];
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
});
async function render(props?: Partial<ComponentProps<typeof PluginsOverlay>>) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <PluginsOverlay onClose={vi.fn()} {...props} />
      </QueryClientProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
async function click(label: string) {
  const button = [...container.querySelectorAll("button")].find(
    (node) => node.textContent === label,
  );
  if (!button) throw new Error(`Missing fixture action ${label}`);
  await act(async () => button.click());
}
async function credential(value: string) {
  const input = container.querySelector("#source-credential");
  if (!(input instanceof HTMLInputElement)) throw new Error("Missing credential field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("shows integrations while the optional catalog feed is still loading", async () => {
  const original = state.call.getMockImplementation()!;
  let finish!: (value: unknown) => void;
  const slowFeed = new Promise((resolve) => {
    finish = resolve;
  });
  state.call.mockImplementation((path: string, input: unknown) =>
    path === "capabilities/catalogSearch" ? slowFeed : original(path, input),
  );
  await render();
  expect(container.textContent).toContain("Fixture app");
  expect(container.querySelector('[aria-label="Loading integrations…"]')).toBeNull();
  await act(async () => finish({ enabled: false, results: [] }));
});

it("submits fetched fixed preset intent without endpoint or protocol overrides", async () => {
  await render();
  await click("Fixture source");
  expect(container.querySelector("#source-url")).toBeNull();
  expect(container.querySelector("#source-auth")).toBeNull();
  await credential("fake-source-token");
  await act(async () =>
    container
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(state.call).toHaveBeenCalledWith("capabilities/install", {
    presetId: preset.id,
    name: preset.label,
    credential: "fake-source-token",
  });
});
it.each(["error", "revoked"])(
  "uses fresh %s rows over cached connected state when its provider fails",
  async (status) => {
    await render();
    const original = state.call.getMockImplementation()!;
    state.call.mockImplementation((path: string, input: unknown) =>
      path === "connections/catalogSnapshot"
        ? Promise.resolve({
            items: [],
            providers: [{ id: item.connectorId, status: "unavailable" }],
          })
        : path === "connections/list"
          ? Promise.resolve([{ ...account, status }])
          : original(path, input),
    );
    await act(async () => client.refetchQueries({ type: "active" }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.textContent).toContain("Fixture app");
    const buttons = [...container.querySelectorAll("button")].map((node) => node.textContent);
    expect(buttons).toContain(status === "error" ? "Reconnect" : "Add");
    expect(buttons).not.toContain("Added");
    expect(container.textContent).toContain("Could not load integrations");
  },
);
it.each(["resolve", "reject"])(
  "releases canceled source pending and fences a late %s from its replacement",
  async (outcome) => {
    await render();
    const original = state.call.getMockImplementation()!;
    let resolve!: (value: unknown) => void;
    let reject!: (error: Error) => void;
    const pending = new Promise((done, fail) => {
      resolve = done;
      reject = fail;
    });
    state.call.mockImplementation((path: string, input: unknown) =>
      path === "capabilities/install" ? pending : original(path, input),
    );
    await click("Fixture source");
    await credential("fake-first-token");
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const back = container.querySelector('button[aria-label="Back"]');
    if (!(back instanceof HTMLButtonElement)) throw new Error("Missing back action");
    await act(async () => back.click());
    await click("Fixture source");
    expect(
      [...container.querySelectorAll("button")].find(
        (node) => node.textContent === "Verify and add",
      )?.disabled,
    ).toBe(false);
    await credential("fake-second-token");
    state.call.mockImplementation((path: string, input: unknown) =>
      path === "capabilities/install" ? new Promise(() => {}) : original(path, input),
    );
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    await act(async () =>
      outcome === "resolve"
        ? resolve({ id: "retired-source" })
        : reject(new Error("Retired source failure")),
    );
    expect(
      [...container.querySelectorAll("button")].find((node) => node.textContent === "Verifying…")
        ?.disabled,
    ).toBe(true);
    expect((container.querySelector("#source-credential") as HTMLInputElement).value).toBe(
      "fake-second-token",
    );
    expect(container.textContent).not.toContain("Retired source failure");
  },
);
it("clears a removed preset after metadata refresh fails while keeping current accounts", async () => {
  await render();
  await click("Fixture source");
  const original = state.call.getMockImplementation()!;
  state.call.mockImplementation((path: string, input: unknown) =>
    path === "capabilities/sourcePresets"
      ? Promise.reject(new Error("Preset catalog unavailable"))
      : original(path, input),
  );
  await act(async () => client.refetchQueries({ type: "active" }));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(container.querySelector("#source-credential")).toBeNull();
  expect(container.textContent).not.toContain("Fixture source");
  expect(container.textContent).toContain("Fixture app");
  expect(container.textContent).toContain("Retry");
});
it("does not let a retired scope's preset completion refresh or navigate the new scope", async () => {
  await render();
  const original = state.call.getMockImplementation()!;
  let complete!: (value: unknown) => void;
  state.call.mockImplementation((path: string, input: unknown) =>
    path === "capabilities/install"
      ? new Promise((resolve) => {
          complete = resolve;
        })
      : original(path, input),
  );
  await click("Fixture source");
  await credential("fake-retired-token");
  await act(async () =>
    container
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  state.generation += 1;
  await render();
  const calls = state.call.mock.calls.length;
  await act(async () => complete({ id: "retired-source" }));
  expect(state.call).toHaveBeenCalledTimes(calls);
  expect(container.querySelector("#source-credential")).toBeNull();
});

it.each(["resolve", "reject"])(
  "keeps source edits made during an earlier save %s and clears its busy flag",
  async (outcome) => {
    await render();
    const original = state.call.getMockImplementation()!;
    let complete!: (value: unknown) => void;
    let fail!: (error: Error) => void;
    const pending = new Promise((resolve, reject) => {
      complete = resolve;
      fail = reject;
    });
    state.call.mockImplementation((path: string, input: unknown) =>
      path === "capabilities/install" ? pending : original(path, input),
    );
    await click("Fixture source");
    await credential("fake-original-token");
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    await credential("fake-edited-token");
    await act(async () =>
      outcome === "resolve"
        ? complete({ id: "accepted-source" })
        : fail(new Error("Earlier save failure")),
    );
    expect((container.querySelector("#source-credential") as HTMLInputElement).value).toBe(
      "fake-edited-token",
    );
    expect(
      [...container.querySelectorAll("button")].find(
        (node) => node.textContent === "Verify and add",
      )?.disabled,
    ).toBe(false);
    expect(container.textContent).not.toContain("Earlier save failure");
  },
);
it("does not publish late preset metadata after its captured context is replaced", async () => {
  const original = state.call.getMockImplementation()!;
  let complete!: (value: unknown) => void;
  state.call.mockImplementation((path: string, input: unknown) =>
    path === "capabilities/sourcePresets"
      ? new Promise((resolve) => {
          complete = resolve;
        })
      : original(path, input),
  );
  await render();
  state.generation += 1;
  await render();
  await act(async () => complete([preset]));
  expect(container.textContent).not.toContain("Fixture source");
});
it.each(["ready", "unavailable", "unconfigured"])(
  "distinguishes a cold %s managed catalog outcome",
  async (status) => {
    const original = state.call.getMockImplementation()!;
    state.call.mockImplementation((path: string, input: unknown) =>
      path === "connections/catalogSnapshot"
        ? Promise.resolve({
            items: [],
            providers: status === "unconfigured" ? [] : [{ id: "fixture", status }],
          })
        : path === "connections/list"
          ? Promise.resolve([])
          : original(path, input),
    );
    await render();
    expect(container.textContent?.includes("No results")).toBe(status === "ready");
    expect(container.textContent?.includes("Retry")).toBe(status === "unavailable");
  },
);

it.each(["Remove", "Uninstall"])(
  "keeps an accepted %s revoked locally when its refresh fails",
  async (action) => {
    await render();
    await click("Added");
    const original = state.call.getMockImplementation()!;
    state.call.mockImplementation((path: string, input: unknown) =>
      path === "connections/revoke"
        ? Promise.resolve({ ok: true })
        : path === "connections/catalogSnapshot"
          ? Promise.reject(new Error("Refresh unavailable"))
          : original(path, input),
    );
    await click(action);
    if (action === "Remove") {
      const back = container.querySelector('button[aria-label="Back"]');
      if (!(back instanceof HTMLButtonElement)) throw new Error("Missing back action");
      await act(async () => back.click());
    }
    const buttons = [...container.querySelectorAll("button")].map((node) => node.textContent);
    expect(buttons).not.toContain("Added");
    expect(buttons).toContain("Add");
    expect(container.textContent).toContain("Retry");
  },
);

it("keeps fetched preset metadata owned by the session after saving and opening another source form", async () => {
  await render();
  await click("Fixture source");
  await credential("fake-first-token");
  await act(async () =>
    container
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  await click("Fixture source");
  expect(container.querySelector("#source-credential")).not.toBeNull();
  expect((container.querySelector("#source-name") as HTMLInputElement).value).toBe(preset.label);
});

it("shows core Email card and Build or request actions on the main view", async () => {
  const onOpenMail = vi.fn();
  await render({ onOpenMail });
  const core = container.querySelector('[data-testid="core-integrations"]');
  expect(core?.textContent).toContain("Email (IMAP / SMTP)");
  const mailButton = [...(core?.querySelectorAll("button") ?? [])].find(
    (node) => node.textContent === "Configure",
  );
  expect(mailButton).toBeDefined();
  await act(async () => mailButton!.click());
  expect(onOpenMail).toHaveBeenCalledTimes(1);

  const hub = container.querySelector('[data-testid="integrations-hub-actions"]');
  expect(hub?.textContent).toContain("Add your own");
  expect(hub?.textContent).toContain("Request an integration");
  const mcpButton = [...(hub?.querySelectorAll("button") ?? [])].find(
    (node) => node.textContent === "MCP server",
  );
  expect(mcpButton).toBeDefined();
  await act(async () => mcpButton!.click());
  expect(container.querySelector("#source-url")).not.toBeNull();
});

it("submits an integration request through capabilities/requestIntegration", async () => {
  const original = state.call.getMockImplementation()!;
  state.call.mockImplementation((path: string, input: unknown) =>
    path === "capabilities/requestIntegration"
      ? Promise.resolve({ ok: true })
      : original(path, input),
  );
  await render();
  await click("Request integration");
  const nameInput = container.querySelector("#request-integration-name");
  const detailsInput = container.querySelector("#request-integration-details");
  if (!(nameInput instanceof HTMLInputElement) || !(detailsInput instanceof HTMLTextAreaElement)) {
    throw new Error("Missing integration request fields");
  }
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      nameInput,
      "Stripe",
    );
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      detailsInput,
      "Sync invoices",
    );
    detailsInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    container
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(state.call).toHaveBeenCalledWith("capabilities/requestIntegration", {
    name: "Stripe",
    details: "Sync invoices",
  });
  expect(
    container.querySelector('[data-testid="integration-request-sent"]')?.textContent,
  ).toContain("Stripe");
});

it("falls back to an initial badge when a connector logo image fails to load", async () => {
  const brokenItem = {
    ...item,
    logo: "https://invalid.example.test/broken-logo.svg",
  };
  const original = state.call.getMockImplementation()!;
  state.call.mockImplementation((path: string, input: unknown) =>
    path === "connections/catalogSnapshot"
      ? Promise.resolve({
          items: [brokenItem],
          providers: [{ id: brokenItem.connectorId, status: "ready" }],
        })
      : original(path, input),
  );
  await render();
  const brokenImgs = container.querySelectorAll(
    'img[src="https://invalid.example.test/broken-logo.svg"]',
  );
  expect(brokenImgs.length).toBeGreaterThan(0);
  await act(async () => {
    for (const img of brokenImgs) img.dispatchEvent(new Event("error"));
  });
  expect(
    container.querySelector('img[src="https://invalid.example.test/broken-logo.svg"]'),
  ).toBeNull();
  const fallback = [...container.querySelectorAll("#integration-list div")].find(
    (node) => node.textContent === "F",
  );
  expect(fallback).toBeDefined();
});

it("updates standalone MCP server bot access from the Connected view", async () => {
  const botAlpha = {
    id: "bot-1",
    name: "Alpha",
    archivedAt: null,
    color: "blue",
    avatarSet: "default",
    avatarSeed: "alpha",
  };
  const botBeta = {
    id: "bot-2",
    name: "Beta",
    archivedAt: null,
    color: "green",
    avatarSet: "default",
    avatarSeed: "beta",
  };
  const server = {
    id: "srv-1",
    name: "Linear MCP",
    slug: "linear-mcp",
    transport: "streamable_http",
    endpoint: "https://mcp.linear.app/mcp",
    installId: null,
    allBots: true,
    availability: "space",
    enabled: true,
    oauthStatus: "none",
    hasSecret: false,
    hasArgs: false,
    headerKeys: [],
    envKeys: [],
    fileKeys: [],
    verbatimResults: false,
    health: { status: "ok", tools: [], checkedAt: "2026-01-01" },
    createdAt: "2026-01-01",
  };
  const original = state.call.getMockImplementation()!;
  state.call.mockImplementation((path: string, input: unknown) => {
    if (path === "bots/list") return Promise.resolve([botAlpha, botBeta]);
    if (path === "mcp/servers/list") return Promise.resolve([server]);
    if (path === "mcp/assignments/all") {
      return Promise.resolve([
        { botId: "bot-1", serverId: "srv-1" },
        { botId: "bot-2", serverId: "srv-1" },
      ]);
    }
    if (path === "mcp/servers/agents") {
      return Promise.resolve({
        server: { ...server, allBots: false },
        assignments: [{ botId: "bot-1", serverId: "srv-1" }],
      });
    }
    return original(path, input);
  });
  await render();
  const connectedBtn = [...container.querySelectorAll("button")].find((node) =>
    node.textContent?.includes("connected"),
  );
  expect(connectedBtn).toBeDefined();
  await act(async () => connectedBtn!.click());
  const registered = container.querySelector('[data-testid="registered-mcp-server"]');
  expect(registered?.textContent).toContain("Linear MCP");
  const betaToggle = [...(registered?.querySelectorAll('[role="menuitemcheckbox"]') ?? [])].find(
    (node) => node.textContent === "Beta",
  );
  expect(betaToggle).toBeDefined();
  await act(async () => (betaToggle as HTMLButtonElement).click());
  expect(state.call).toHaveBeenCalledWith("mcp/servers/agents", {
    id: "srv-1",
    allBots: false,
    botIds: ["bot-1"],
  });
});

it("uses a contrast-safe accent fallback mark and full-color Email SVG", async () => {
  await render({ onOpenMail: vi.fn() });
  const connectedBtn = [...container.querySelectorAll("button")].find((node) =>
    node.textContent?.includes("connected"),
  );
  const badge = [...(connectedBtn?.querySelectorAll("span") ?? [])].find(
    (node) => node.children.length === 0 && node.textContent === "F",
  );
  expect(badge).toBeDefined();
  expect(badge?.className).toContain("bg-accent");
  expect(badge?.className).not.toContain("bg-favicon-plate");
  const core = container.querySelector('[data-testid="core-integrations"]');
  expect(core?.querySelector('rect[fill="#0284C7"]')).not.toBeNull();
});

it("connects Gmail, updates bot access, and disconnects natively on desktop", async () => {
  const org = "11111111-1111-4111-8111-111111111111";
  const srv = "22222222-2222-4222-8222-222222222222";
  const ws = "33333333-3333-4333-8333-333333333333";
  const conn = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const botAlpha = {
    id: "bot-1",
    name: "Alpha",
    archivedAt: null,
    color: "blue",
    avatarSet: "default",
    avatarSeed: "alpha",
  };
  const botBeta = {
    id: "bot-2",
    name: "Beta",
    archivedAt: null,
    color: "green",
    avatarSet: "default",
    avatarSeed: "beta",
  };
  let connected = false;
  let grantedBotIds = ["bot-1"];
  const overview = vi.fn(async () => ({
    organizationId: org,
    currentWorkspaceId: ws,
    connections: connected ? [{ id: conn, provider: "gmail", connected: true }] : [],
    workspaces: [
      {
        workspaceId: ws,
        workspaceName: "Default",
        state: "ready",
        integrations: connected
          ? [
              {
                connectionId: conn,
                provider: "gmail",
                connected: true,
                bots: grantedBotIds.map((id) => ({ id, name: id === "bot-1" ? "Alpha" : "Beta" })),
              },
            ]
          : [],
      },
    ],
  }));
  const beginGmailConnect = vi.fn(async () => {
    connected = true;
    return {
      connectionId: conn,
      authorizationUrl: "https://api.ork.run/account/api/integrations/gmail/confirm?state=test",
    };
  });
  const setIntegrationBotAccess = vi.fn(
    async (_connectionId: string, _workspaceId: string, botId: string, allowed: boolean) => {
      grantedBotIds = allowed
        ? [...new Set([...grantedBotIds, botId])]
        : grantedBotIds.filter((id) => id !== botId);
    },
  );
  const disconnectGmail = vi.fn(async () => {
    connected = false;
    grantedBotIds = [];
  });
  window.orkbotDesktop = {
    platform: "linux",
    window: {
      close: vi.fn(async () => {}),
      minimize: vi.fn(async () => {}),
      toggleMaximize: vi.fn(async () => {}),
      state: vi.fn(async () => ({ minimized: false, maximized: false, fullScreen: false })),
    },
    update: {
      state: vi.fn(),
      check: vi.fn(),
      download: vi.fn(),
      install: vi.fn(),
    } as never,
    oauth: { onCallback: () => () => {} },
    accounts: {
      signIn: vi.fn(),
      session: vi.fn(),
      logout: vi.fn(),
      workspaceTarget: async () => ({
        organizationId: org,
        serverId: srv,
        workspaceId: ws,
        bindingVersion: 1,
        keyFingerprint: "a".repeat(64),
      }),
      organizationIntegrationsOverview: overview,
      beginGmailConnect,
      disconnectGmail,
      setIntegrationBotAccess,
    } as never,
  };
  try {
    const original = state.call.getMockImplementation()!;
    state.call.mockImplementation((path: string, input: unknown) => {
      if (path === "models/workspacePolicy") return Promise.resolve({ managed: true });
      if (path === "bots/list") return Promise.resolve([botAlpha, botBeta]);
      return original(path, input);
    });
    await render();
    expect(container.querySelector('[data-testid="google-integration-card"]')).toBeNull();
    const mcpGrid = container.querySelector('[data-testid="curated-mcp-integrations"]');
    const card = mcpGrid?.querySelector('[data-testid="managed-integration-card-gmail"]');
    expect(card).not.toBeNull();
    expect(card?.querySelector('path[fill="#4285F4"]')).not.toBeNull();
    const connectBtn = [...(card?.querySelectorAll("button") ?? [])].find(
      (node) => node.textContent === "Connect",
    );
    expect(connectBtn).toBeDefined();
    await act(async () => connectBtn!.click());
    expect(beginGmailConnect).toHaveBeenCalledTimes(1);
    expect(card?.textContent).toContain("Finish signing in to Google in your browser.");

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(card?.textContent).toContain("Connected");
    const openDetailBtn = card?.querySelector("button");
    expect(openDetailBtn).toBeDefined();
    await act(async () => openDetailBtn!.click());
    const detail = container.querySelector('[data-testid="managed-integration-detail-gmail"]');
    expect(detail).not.toBeNull();
    const row = detail?.querySelector(`[data-testid="managed-connection-${conn}"]`);
    expect(row).not.toBeNull();
    const betaToggle = [...(row?.querySelectorAll('[role="menuitemcheckbox"]') ?? [])].find(
      (node) => node.textContent === "Beta",
    );
    expect(betaToggle).toBeDefined();
    await act(async () => (betaToggle as HTMLButtonElement).click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(setIntegrationBotAccess).toHaveBeenCalledWith(conn, ws, "bot-2", true);

    const disconnectBtn = [...(row?.querySelectorAll("button") ?? [])].find(
      (node) => node.textContent === "Disconnect",
    );
    expect(disconnectBtn).toBeDefined();
    await act(async () => disconnectBtn!.click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(disconnectGmail).toHaveBeenCalledWith(conn);
    expect(container.querySelector(`[data-testid="managed-connection-${conn}"]`)).toBeNull();
  } finally {
    delete window.orkbotDesktop;
  }
});

it("falls back to a compact Manage button when native Gmail connect is unavailable", async () => {
  delete window.orkbotDesktop;
  const original = state.call.getMockImplementation()!;
  state.call.mockImplementation((path: string, input: unknown) =>
    path === "models/workspacePolicy" ? Promise.resolve({ managed: true }) : original(path, input),
  );
  await render();
  expect(container.querySelector('[data-testid="google-integration-card"]')).toBeNull();
  const card = container.querySelector('[data-testid="managed-integration-card-gmail"]');
  expect(card?.textContent).toContain("Search and read Gmail threads");
  const manageBtn = [...(card?.querySelectorAll("button") ?? [])].find((node) =>
    node.textContent?.includes("Manage"),
  );
  expect(manageBtn?.textContent).toBe("Manage");
});

it("renders enabled central OAuth providers as priority apps before Notion and manages Slack via generic bridge", async () => {
  const org = "11111111-1111-4111-8111-111111111111";
  const srv = "22222222-2222-4222-8222-222222222222";
  const ws = "33333333-3333-4333-8333-333333333333";
  const slackConn = "55555555-5555-4555-8555-555555555555";
  const botAlpha = {
    id: "bot-1",
    name: "Alpha",
    archivedAt: null,
    color: "blue",
    avatarSet: "default",
    avatarSeed: "alpha",
  };
  let slackConnected = false;
  let grantedBotIds: string[] = [];
  const overview = vi.fn(async () => ({
    organizationId: org,
    currentWorkspaceId: ws,
    enabledProviders: ["gmail", "google-calendar", "google-drive", "slack", "hubspot", "asana"],
    connections: slackConnected ? [{ id: slackConn, provider: "slack", connected: true }] : [],
    workspaces: [
      {
        workspaceId: ws,
        workspaceName: "Default",
        state: "ready",
        integrations: slackConnected
          ? [
              {
                connectionId: slackConn,
                provider: "slack",
                connected: true,
                bots: grantedBotIds.map((id) => ({ id, name: "Alpha" })),
              },
            ]
          : [],
      },
    ],
  }));
  const beginIntegrationConnect = vi.fn(async (provider: string) => {
    if (provider === "slack") slackConnected = true;
    return {
      connectionId: slackConn,
      authorizationUrl: `https://api.ork.run/account/api/integrations/${provider}/confirm?state=test`,
    };
  });
  const disconnectIntegration = vi.fn(async () => {
    slackConnected = false;
    grantedBotIds = [];
  });
  const setIntegrationBotAccess = vi.fn(
    async (_c: string, _w: string, botId: string, allowed: boolean) => {
      grantedBotIds = allowed ? [botId] : [];
    },
  );
  window.orkbotDesktop = {
    platform: "linux",
    window: {
      close: vi.fn(async () => {}),
      minimize: vi.fn(async () => {}),
      toggleMaximize: vi.fn(async () => {}),
      state: vi.fn(async () => ({ minimized: false, maximized: false, fullScreen: false })),
    },
    update: { state: vi.fn(), check: vi.fn(), download: vi.fn(), install: vi.fn() } as never,
    oauth: { onCallback: () => () => {} },
    accounts: {
      signIn: vi.fn(),
      session: vi.fn(),
      logout: vi.fn(),
      workspaceTarget: async () => ({
        organizationId: org,
        serverId: srv,
        workspaceId: ws,
        bindingVersion: 1,
        keyFingerprint: "a".repeat(64),
      }),
      organizationIntegrationsOverview: overview,
      beginIntegrationConnect,
      disconnectIntegration,
      setIntegrationBotAccess,
    } as never,
  };
  try {
    const original = state.call.getMockImplementation()!;
    state.call.mockImplementation((path: string, input: unknown) => {
      if (path === "models/workspacePolicy") return Promise.resolve({ managed: true });
      if (path === "bots/list") return Promise.resolve([botAlpha]);
      return original(path, input);
    });
    await render();
    const mcpGrid = container.querySelector('[data-testid="curated-mcp-integrations"]');
    const cards = [...(mcpGrid?.querySelectorAll("[data-testid]") ?? [])].map((el) =>
      el.getAttribute("data-testid"),
    );
    expect(cards.slice(0, 7)).toEqual([
      "managed-integration-card-gmail",
      "managed-integration-card-google-calendar",
      "managed-integration-card-google-drive",
      "managed-integration-card-slack",
      "managed-integration-card-hubspot",
      "managed-integration-card-asana",
      "curated-mcp-card-notion",
    ]);

    const slackCard = mcpGrid?.querySelector('[data-testid="managed-integration-card-slack"]');
    const connectBtn = [...(slackCard?.querySelectorAll("button") ?? [])].find(
      (node) => node.textContent === "Connect",
    );
    await act(async () => connectBtn!.click());
    expect(beginIntegrationConnect).toHaveBeenCalledWith("slack");

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const openDetail = slackCard?.querySelector("button");
    await act(async () => openDetail!.click());
    const row = container.querySelector(`[data-testid="managed-connection-${slackConn}"]`);
    expect(row).not.toBeNull();
    const disconnectBtn = [...(row?.querySelectorAll("button") ?? [])].find(
      (node) => node.textContent === "Disconnect",
    );
    await act(async () => disconnectBtn!.click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(disconnectIntegration).toHaveBeenCalledWith("slack", slackConn);
  } finally {
    delete window.orkbotDesktop;
  }
});

it("renders all 6 curated remote MCP cards with colored icons", async () => {
  await render();
  const section = container.querySelector('[data-testid="curated-mcp-integrations"]');
  expect(section).not.toBeNull();
  for (const id of ["notion", "figma", "linear", "sentry", "stripe", "supabase"]) {
    const card = section?.querySelector(`[data-testid="curated-mcp-card-${id}"]`);
    expect(card).not.toBeNull();
    expect(card?.querySelector("svg")).not.toBeNull();
  }
  expect(section?.querySelector('path[fill="#F24E1E"]')).not.toBeNull();
  expect(section?.querySelector('path[fill="#3ECF8E"]')).not.toBeNull();
});

it("creates a remote MCP server on Notion Connect click and starts OAuth", async () => {
  const createdNotion = {
    id: "srv-notion-1",
    name: "Notion",
    slug: "notion",
    transport: "streamable_http",
    endpoint: "https://mcp.notion.com/mcp",
    installId: null,
    allBots: true,
    availability: "space",
    enabled: true,
    oauthStatus: "connected",
    hasSecret: true,
    hasArgs: false,
    headerKeys: [],
    envKeys: [],
    fileKeys: [],
    verbatimResults: false,
    health: { status: "ok", tools: [], checkedAt: "2026-01-01" },
    createdAt: "2026-01-01",
  };
  let servers: unknown[] = [];
  const original = state.call.getMockImplementation()!;
  state.call.mockImplementation(async (path: string, input: unknown) => {
    if (path === "mcp/servers/list") return servers;
    if (path === "mcp/servers/create") {
      servers = [createdNotion];
      return createdNotion;
    }
    return original(path, input);
  });
  await render();
  const card = container.querySelector('[data-testid="curated-mcp-card-notion"]');
  const connectBtn = [...(card?.querySelectorAll("button") ?? [])].find(
    (node) => node.textContent === "Connect",
  );
  expect(connectBtn).toBeDefined();
  await act(async () => connectBtn!.click());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(state.call).toHaveBeenCalledWith("mcp/servers/create", {
    slug: "notion",
    name: "Notion",
    description: "Search, read, and update Notion pages and databases.",
    transport: "streamable_http",
    endpoint: "https://mcp.notion.com/mcp",
    enabled: true,
    headers: {},
  });
  expect(state.connectMcpOauth).toHaveBeenCalledWith("srv-notion-1");
  expect(container.querySelector('[data-testid="curated-mcp-card-notion"]')?.textContent).toContain(
    "Connected",
  );
});

it("reuses an existing unconnected Figma server instead of creating a duplicate", async () => {
  const existingFigma = {
    id: "srv-figma-existing",
    name: "Figma",
    slug: "figma",
    transport: "streamable_http",
    endpoint: "https://mcp.figma.com/mcp",
    installId: null,
    allBots: true,
    availability: "space",
    enabled: true,
    oauthStatus: "none",
    hasSecret: false,
    hasArgs: false,
    headerKeys: [],
    envKeys: [],
    fileKeys: [],
    verbatimResults: false,
    health: { status: "error", code: "MCP_OAUTH_REQUIRED", message: "Sign in needed" },
    createdAt: "2026-01-01",
  };
  const original = state.call.getMockImplementation()!;
  state.call.mockImplementation(async (path: string, input: unknown) => {
    if (path === "mcp/servers/list") return [existingFigma];
    return original(path, input);
  });
  await render();
  const card = container.querySelector('[data-testid="curated-mcp-card-figma"]');
  const connectBtn = [...(card?.querySelectorAll("button") ?? [])].find(
    (node) => node.textContent === "Connect",
  );
  expect(connectBtn).toBeDefined();
  await act(async () => connectBtn!.click());
  expect(state.call).not.toHaveBeenCalledWith("mcp/servers/create", expect.anything());
  expect(state.connectMcpOauth).toHaveBeenCalledWith("srv-figma-existing");
});

it("shows Connected, bot access control, and Manage on an authenticated curated preset", async () => {
  const onOpenMcp = vi.fn();
  const connectedSentry = {
    id: "srv-sentry-1",
    name: "Sentry",
    slug: "sentry",
    transport: "streamable_http",
    endpoint: "https://mcp.sentry.dev/mcp",
    installId: null,
    allBots: true,
    availability: "space",
    enabled: true,
    oauthStatus: "connected",
    hasSecret: true,
    hasArgs: false,
    headerKeys: [],
    envKeys: [],
    fileKeys: [],
    verbatimResults: false,
    health: { status: "ok", tools: [], checkedAt: "2026-01-01" },
    createdAt: "2026-01-01",
  };
  const original = state.call.getMockImplementation()!;
  state.call.mockImplementation(async (path: string, input: unknown) => {
    if (path === "mcp/servers/list") return [connectedSentry];
    return original(path, input);
  });
  await render({ onOpenMcp });
  const card = container.querySelector('[data-testid="curated-mcp-card-sentry"]');
  expect(card?.textContent).toContain("Connected");
  const manageBtn = [...(card?.querySelectorAll("button") ?? [])].find(
    (node) => node.textContent === "Manage",
  );
  expect(manageBtn).toBeDefined();
  await act(async () => manageBtn!.click());
  expect(onOpenMcp).toHaveBeenCalledWith("srv-sentry-1");
});

it("filters curated MCP presets when searching by keyword and shows inline Configure on client required error", async () => {
  const onOpenMcp = vi.fn();
  const createdStripe = {
    id: "srv-stripe-1",
    name: "Stripe",
    slug: "stripe",
    transport: "streamable_http",
    endpoint: "https://mcp.stripe.com",
    installId: null,
    allBots: true,
    availability: "space",
    enabled: true,
    oauthStatus: "none",
    hasSecret: false,
    hasArgs: false,
    headerKeys: [],
    envKeys: [],
    fileKeys: [],
    verbatimResults: false,
    health: { status: "error", code: "MCP_OAUTH_CLIENT_REQUIRED", message: "Client ID required" },
    createdAt: "2026-01-01",
  };
  const original = state.call.getMockImplementation()!;
  state.call.mockImplementation(async (path: string, input: unknown) => {
    if (path === "mcp/servers/list") return [createdStripe];
    return original(path, input);
  });
  state.connectMcpOauth.mockRejectedValueOnce(
    Object.assign(new Error("Needs OAuth client"), { code: "MCP_OAUTH_CLIENT_REQUIRED" }),
  );
  await render({ onOpenMcp });

  const searchInput = container.querySelector('input[aria-label="Search apps"]');
  expect(searchInput).toBeInstanceOf(HTMLInputElement);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      searchInput,
      "design",
    );
    searchInput!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const searchSection = container.querySelector('[data-testid="curated-mcp-search-results"]');
  expect(searchSection?.querySelector('[data-testid="curated-mcp-card-figma"]')).not.toBeNull();
  expect(searchSection?.querySelector('[data-testid="curated-mcp-card-notion"]')).toBeNull();
  expect(container.textContent).not.toContain("No apps match your search.");

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      searchInput,
      "stripe",
    );
    searchInput!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const stripeCard = container.querySelector('[data-testid="curated-mcp-card-stripe"]');
  const connectBtn = [...(stripeCard?.querySelectorAll("button") ?? [])].find(
    (node) => node.textContent === "Connect",
  );
  await act(async () => connectBtn!.click());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(stripeCard?.querySelector('[role="alert"]')?.textContent).toContain(
    "This server requires an OAuth client ID or API key. Click Configure to finish setup.",
  );
  const configureBtn = [...(stripeCard?.querySelectorAll("button") ?? [])].find(
    (node) => node.textContent === "Configure",
  );
  expect(configureBtn).toBeDefined();
  await act(async () => configureBtn!.click());
  expect(onOpenMcp).toHaveBeenCalledWith("srv-stripe-1");
});

it("shows brand icons for standalone MCP servers and opens the detail page with available tools", async () => {
  const connectedNotion = {
    id: "srv-notion-1",
    name: "Notion",
    slug: "notion",
    transport: "streamable_http",
    endpoint: "https://mcp.notion.com/mcp",
    installId: null,
    allBots: true,
    availability: "space",
    enabled: true,
    oauthStatus: "connected",
    hasSecret: true,
    hasArgs: false,
    headerKeys: [],
    envKeys: [],
    fileKeys: [],
    verbatimResults: false,
    health: { status: "ok", message: null, toolCount: 15, checkedAt: "2026-01-01" },
    createdAt: "2026-01-01",
  };
  const notionTools = Array.from({ length: 14 }, (_, index) => ({
    name: index === 0 ? "notion_search" : `notion_action_${index}`,
    description: index === 0 ? "Search Notion workspace pages" : `Run action ${index}`,
    readOnly: index === 0,
  }));
  const original = state.call.getMockImplementation()!;
  state.call.mockImplementation(async (path: string, input: unknown) => {
    if (path === "mcp/servers/list") return [connectedNotion];
    if (path === "mcp/servers/tools") return notionTools;
    return original(path, input);
  });

  await render({ onOpenMcp: vi.fn() });

  const connectedBtn = [...container.querySelectorAll("button")].find((node) =>
    node.textContent?.includes("connected"),
  );
  expect(connectedBtn).toBeDefined();
  await act(async () => connectedBtn!.click());

  const row = container.querySelector('[data-testid="registered-mcp-server"]');
  expect(row?.querySelector("svg")).not.toBeNull();
  const rowButton = row?.querySelector("button");
  expect(rowButton).toBeDefined();

  await act(async () => rowButton!.click());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  const detail = container.querySelector('[data-testid="mcp-detail"]');
  expect(detail).not.toBeNull();
  expect(detail?.textContent).toContain("Search, read, and update Notion pages and databases.");
  expect(state.call).toHaveBeenCalledWith("mcp/servers/tools", { id: "srv-notion-1" });

  const toolsSection = container.querySelector('[data-testid="mcp-detail-tools"]');
  expect(toolsSection?.textContent).toContain("Available tools");
  expect(toolsSection?.textContent).toContain("14");
  expect(toolsSection?.textContent).toContain("Search Notion workspace pages");
  expect(toolsSection?.textContent).toContain("Read-only");

  const filterInput = container.querySelector('input[aria-label="Filter tools"]');
  expect(filterInput).toBeInstanceOf(HTMLInputElement);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      filterInput,
      "search",
    );
    filterInput!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(toolsSection?.textContent).toContain("notion_search");
  expect(toolsSection?.textContent).not.toContain("notion_action_13");

  const backBtn = detail?.querySelector('button[aria-label="Back"]');
  expect(backBtn).toBeInstanceOf(HTMLButtonElement);
  await act(async () => (backBtn as HTMLButtonElement).click());
  expect(container.querySelector('[data-testid="integrations-manage"]')).not.toBeNull();
});

it("opens the MCP detail page when clicking a curated MCP card body on browse", async () => {
  await render();
  const card = container.querySelector('[data-testid="curated-mcp-card-linear"]');
  const cardBtn = card?.querySelector("button");
  expect(cardBtn).toBeDefined();
  await act(async () => cardBtn!.click());

  const detail = container.querySelector('[data-testid="mcp-detail"]');
  expect(detail).not.toBeNull();
  expect(detail?.textContent).toContain("Track and update Linear issues, projects, and cycles.");
  expect(detail?.textContent).toContain("Connect this integration to inspect its available tools.");

  const backBtn = detail?.querySelector('button[aria-label="Back"]');
  await act(async () => (backBtn as HTMLButtonElement).click());
  expect(container.querySelector('[data-testid="curated-mcp-integrations"]')).not.toBeNull();
});

it("expands all MCP apps, connects zero-auth docs via test, and saves bearer keys", async () => {
  const createdDocs = {
    id: "srv-context7-1",
    name: "Context7 Docs",
    slug: "context7",
    transport: "streamable_http",
    endpoint: "https://mcp.context7.com/mcp",
    installId: null,
    allBots: true,
    availability: "space",
    enabled: true,
    oauthStatus: "none",
    hasSecret: false,
    hasArgs: false,
    headerKeys: [],
    envKeys: [],
    fileKeys: [],
    verbatimResults: false,
    health: { status: "ok", message: null, toolCount: 2, checkedAt: "2026-01-01" },
    createdAt: "2026-01-01",
  };
  const createdGithub = {
    id: "srv-github-1",
    name: "GitHub (PAT)",
    slug: "github",
    transport: "streamable_http",
    endpoint: "https://api.githubcopilot.com/mcp/",
    installId: null,
    allBots: true,
    availability: "space",
    enabled: true,
    oauthStatus: "none",
    hasSecret: true,
    hasArgs: false,
    headerKeys: [],
    envKeys: [],
    fileKeys: [],
    verbatimResults: false,
    health: { status: "ok", message: null, toolCount: 10, checkedAt: "2026-01-01" },
    createdAt: "2026-01-01",
  };
  let servers: unknown[] = [];
  const original = state.call.getMockImplementation()!;
  state.call.mockImplementation(async (path: string, input: unknown) => {
    if (path === "mcp/servers/list") return servers;
    if (path === "mcp/servers/create") {
      const payload = input as { slug?: string };
      const created = payload.slug === "context7" ? createdDocs : createdGithub;
      servers = [...servers, created];
      return created;
    }
    if (path === "mcp/servers/test") {
      const { id } = input as { id: string };
      return id === createdDocs.id ? createdDocs : createdGithub;
    }
    if (path === "mcp/servers/tools") return [];
    return original(path, input);
  });

  await render();
  expect(container.querySelector('[data-testid="curated-mcp-card-monday"]')).toBeNull();
  const showAllBtn = [...container.querySelectorAll("button")].find((node) =>
    node.textContent?.startsWith("Show all"),
  );
  expect(showAllBtn).toBeDefined();
  await act(async () => showAllBtn!.click());
  expect(container.querySelector('[data-testid="curated-mcp-card-monday"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="curated-mcp-card-aws-knowledge"]')).not.toBeNull();

  const docsCard = container.querySelector('[data-testid="curated-mcp-card-context7"]');
  const docsConnect = [...(docsCard?.querySelectorAll("button") ?? [])].find(
    (node) => node.textContent === "Connect",
  );
  expect(docsConnect).toBeDefined();
  await act(async () => docsConnect!.click());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(state.call).toHaveBeenCalledWith("mcp/servers/test", { id: "srv-context7-1" });
  expect(state.connectMcpOauth).not.toHaveBeenCalled();

  const keySection = container.querySelector('[data-testid="curated-key-mcp-integrations"]');
  const githubCard = keySection?.querySelector('[data-testid="curated-mcp-card-github"]');
  const addKeyBtn = [...(githubCard?.querySelectorAll("button") ?? [])].find(
    (node) => node.textContent === "Add key",
  );
  expect(addKeyBtn).toBeDefined();
  await act(async () => addKeyBtn!.click());

  const keyForm = container.querySelector<HTMLFormElement>('[data-testid="mcp-detail-key-form"]');
  expect(keyForm).not.toBeNull();
  const secretInput = keyForm!.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      secretInput,
      "github_pat_secret",
    );
    secretInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const saveBtn = [...keyForm!.querySelectorAll("button")].find((node) =>
    node.textContent?.includes("Save"),
  );
  expect(saveBtn).toBeDefined();
  await act(async () => saveBtn!.click());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(state.call).toHaveBeenCalledWith(
    "mcp/servers/create",
    expect.objectContaining({
      slug: "github",
      endpoint: "https://api.githubcopilot.com/mcp/",
      secret: "github_pat_secret",
    }),
  );
  expect(state.call).toHaveBeenCalledWith("mcp/servers/test", { id: "srv-github-1" });
  expect(state.connectMcpOauth).not.toHaveBeenCalled();
});

it("splits personal and organization Email cards in shared workspaces and lets members configure personal mail", async () => {
  const onOpenMail = vi.fn();
  const onOpenOrgMail = vi.fn();
  await render({
    sharedWorkspace: true,
    canManageWorkspace: false,
    onOpenMail,
    onOpenOrgMail,
  });

  const personalCard = container.querySelector('[data-testid="personal-mail-card"]');
  const orgCard = container.querySelector('[data-testid="organization-mail-card"]');
  expect(personalCard?.textContent).toContain("Personal Email (IMAP / SMTP)");
  const personalBtn = [...(personalCard?.querySelectorAll("button") ?? [])].find(
    (node) => node.textContent === "Configure",
  );
  expect(personalBtn).toBeDefined();
  await act(async () => personalBtn!.click());
  expect(onOpenMail).toHaveBeenCalledTimes(1);

  expect(orgCard?.textContent).toContain("Organization Email (IMAP / SMTP)");
  expect(orgCard?.textContent).toContain("Admin only");
  expect(orgCard?.querySelectorAll("button")).toHaveLength(0);
  expect(onOpenOrgMail).not.toHaveBeenCalled();

  const original = state.call.getMockImplementation()!;
  state.call.mockImplementation((path: string, input: unknown) => {
    if (path === "mail/accounts/list") {
      return Promise.resolve([
        { id: "p-1", scope: "personal", email: "me@example.com" },
        { id: "o-1", scope: "organization", email: "team@example.com" },
        { id: "o-2", scope: "organization", email: "billing@example.com" },
      ]);
    }
    return original(path, input);
  });

  client.clear();
  await render({
    sharedWorkspace: true,
    canManageWorkspace: true,
    onOpenMail,
    onOpenOrgMail,
  });

  const adminPersonalCard = container.querySelector('[data-testid="personal-mail-card"]');
  const adminOrgCard = container.querySelector('[data-testid="organization-mail-card"]');
  expect(adminPersonalCard?.textContent).toContain("1 account configured");
  expect(adminOrgCard?.textContent).toContain("2 shared accounts configured");
  const orgManageBtn = [...(adminOrgCard?.querySelectorAll("button") ?? [])].find(
    (node) => node.textContent === "Manage",
  );
  expect(orgManageBtn).toBeDefined();
  await act(async () => orgManageBtn!.click());
  expect(onOpenOrgMail).toHaveBeenCalledTimes(1);
});

it("supports multiple accounts per curated MCP preset with renaming, independent bot access, and removal", async () => {
  const bots = [
    { id: "bot-1", name: "Researcher", color: "#000000", archivedAt: null },
    { id: "bot-2", name: "Ops", color: "#111111", archivedAt: null },
  ];
  const notion1 = {
    id: "srv-notion-1",
    name: "Notion — Personal",
    slug: "notion",
    transport: "streamable_http",
    endpoint: "https://mcp.notion.com/mcp",
    installId: null,
    allBots: false,
    availability: "space",
    enabled: true,
    oauthStatus: "connected",
    hasSecret: true,
    hasArgs: false,
    headerKeys: [],
    envKeys: [],
    fileKeys: [],
    verbatimResults: false,
    health: { status: "ok", message: null, toolCount: 2, checkedAt: "2026-01-01" },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  let servers = [notion1];
  let assignments = [
    { id: "a-1", botId: "bot-1", serverId: "srv-notion-1", allowAllTools: true, allowedTools: [] },
  ];
  const original = state.call.getMockImplementation()!;
  state.call.mockImplementation(async (path: string, input: unknown) => {
    if (path === "bots/list") return bots;
    if (path === "mcp/servers/list") return servers;
    if (path === "mcp/assignments/all") return assignments;
    if (path === "mcp/servers/tools") return [];
    if (path === "mcp/servers/create") {
      const payload = input as { slug: string; name: string; endpoint: string };
      const created = {
        ...notion1,
        id: "srv-notion-2",
        slug: payload.slug,
        name: payload.name,
        endpoint: payload.endpoint,
        allBots: true,
        oauthStatus: "none",
        hasSecret: false,
        createdAt: "2026-01-02T00:00:00Z",
      };
      servers = [...servers, created];
      return created;
    }
    if (path === "mcp/servers/update") {
      const payload = input as { id: string; name?: string };
      servers = servers.map((row) =>
        row.id === payload.id && payload.name ? { ...row, name: payload.name } : row,
      );
      return servers.find((row) => row.id === payload.id);
    }
    if (path === "mcp/servers/agents") {
      const payload = input as { id: string; allBots: boolean; botIds: string[] };
      servers = servers.map((row) =>
        row.id === payload.id ? { ...row, allBots: payload.allBots } : row,
      );
      if (!payload.allBots) {
        assignments = [
          ...assignments.filter((row) => row.serverId !== payload.id),
          ...payload.botIds.map((botId, idx) => ({
            id: `a-${payload.id}-${idx}`,
            botId,
            serverId: payload.id,
            allowAllTools: true,
            allowedTools: [],
          })),
        ];
      }
      return {
        server: servers.find((row) => row.id === payload.id),
        assignments: assignments.filter((row) => row.serverId === payload.id),
      };
    }
    if (path === "mcp/servers/remove") {
      const payload = input as { id: string };
      servers = servers.filter((row) => row.id !== payload.id);
      assignments = assignments.filter((row) => row.serverId !== payload.id);
      return { ok: true };
    }
    return original(path, input);
  });

  await render();
  const card = container.querySelector('[data-testid="curated-mcp-card-notion"]')!;
  const addAccountBtn = [...card.querySelectorAll("button")].find(
    (node) => node.textContent === "Add account",
  );
  expect(addAccountBtn).toBeDefined();
  await act(async () => addAccountBtn!.click());

  const addForm = container.querySelector<HTMLFormElement>('[data-testid="mcp-add-account-form"]');
  expect(addForm).not.toBeNull();
  const nameInput = addForm!.querySelector<HTMLInputElement>('input[aria-label="Account name"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      nameInput,
      "Notion — Work",
    );
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const submitBtn = [...addForm!.querySelectorAll("button")].find(
    (node) => node.textContent === "Connect account",
  )!;
  await act(async () => submitBtn.click());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(state.call).toHaveBeenCalledWith(
    "mcp/servers/create",
    expect.objectContaining({
      slug: "notion-work",
      name: "Notion — Work",
      endpoint: "https://mcp.notion.com/mcp",
    }),
  );
  expect(state.connectMcpOauth).toHaveBeenCalledWith("srv-notion-2");

  await vi.waitFor(() => {
    expect(container.querySelector('[data-testid="mcp-account-srv-notion-1"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="mcp-account-srv-notion-2"]')).not.toBeNull();
  });

  // Rename second account losslessly via name-only update.
  const acc2 = container.querySelector('[data-testid="mcp-account-srv-notion-2"]')!;
  const acc2NameInput = acc2.querySelector<HTMLInputElement>('input[aria-label="Account name"]')!;
  await act(async () => {
    acc2NameInput.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      acc2NameInput,
      "Notion — Team",
    );
    acc2NameInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    acc2NameInput.blur();
  });
  await vi.waitFor(() =>
    expect(state.call).toHaveBeenCalledWith("mcp/servers/update", {
      id: "srv-notion-2",
      name: "Notion — Team",
    }),
  );

  // Toggle bot access independently on account 2 without touching account 1.
  const opsCheckbox = [...acc2.querySelectorAll('[role="menuitemcheckbox"]')].find((node) =>
    node.textContent?.includes("Ops"),
  ) as HTMLButtonElement | undefined;
  expect(opsCheckbox).toBeDefined();
  await act(async () => opsCheckbox!.click());
  await vi.waitFor(() =>
    expect(state.call).toHaveBeenCalledWith("mcp/servers/agents", {
      id: "srv-notion-2",
      allBots: false,
      botIds: ["bot-1"],
    }),
  );

  // Remove account 2 while keeping account 1 and remaining on the detail view.
  const removeBtn = [...acc2.querySelectorAll("button")].find(
    (node) => node.textContent === "Remove",
  )!;
  await act(async () => removeBtn.click());
  const confirmBtn = [...acc2.querySelectorAll("button")].find(
    (node) => node.textContent === "Confirm removal",
  )!;
  await act(async () => confirmBtn.click());
  await vi.waitFor(() => {
    expect(container.querySelector('[data-testid="mcp-account-srv-notion-2"]')).toBeNull();
    expect(container.querySelector('[data-testid="mcp-detail"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="mcp-account-srv-notion-1"]')).not.toBeNull();
  });
});

it("configures Read-only and Custom per-account permissions on managed and MCP accounts", async () => {
  const org = "11111111-1111-4111-8111-111111111111";
  const srv = "22222222-2222-4222-8222-222222222222";
  const ws = "33333333-3333-4333-8333-333333333333";
  const conn = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  let managedMode = "everything";
  let managedAllowed: string[] = [];
  const listIntegrationTools = vi.fn(async () => ({
    permissionMode: managedMode,
    allowedTools: managedAllowed,
    tools: [
      { name: "gmail_list_messages", description: "List messages", readOnly: true },
      { name: "gmail_send_message", description: "Send messages", readOnly: false },
    ],
  }));
  const setIntegrationPermissions = vi.fn(
    async (_connectionId: string, permissionMode: string, allowedTools: string[]) => {
      managedMode = permissionMode;
      managedAllowed = allowedTools;
      return {
        id: conn,
        provider: "gmail",
        connected: true,
        permissionMode,
        allowedTools,
      };
    },
  );
  const overview = vi.fn(async () => ({
    organizationId: org,
    currentWorkspaceId: ws,
    connections: [
      {
        id: conn,
        provider: "gmail",
        connected: true,
        permissionMode: managedMode,
        allowedTools: managedAllowed,
      },
    ],
    workspaces: [
      {
        workspaceId: ws,
        workspaceName: "Default",
        state: "ready",
        integrations: [
          {
            connectionId: conn,
            provider: "gmail",
            connected: true,
            bots: [{ id: "bot-1", name: "Alpha" }],
          },
        ],
      },
    ],
  }));

  const notionServer = {
    id: "srv-notion-1",
    name: "Notion — Work",
    slug: "notion",
    transport: "streamable_http",
    endpoint: "https://mcp.notion.com/mcp",
    installId: null,
    allBots: true,
    availability: "space",
    enabled: true,
    oauthStatus: "connected",
    permissionMode: "everything",
    allowedTools: [] as string[],
    hasSecret: true,
    hasArgs: false,
    headerKeys: [],
    envKeys: [],
    fileKeys: [],
    verbatimResults: false,
    health: { status: "ok", message: null, toolCount: 2, checkedAt: "2026-01-01" },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  let servers = [notionServer];

  const original = state.call.getMockImplementation()!;
  state.call.mockImplementation(async (path: string, input: unknown) => {
    if (path === "models/workspacePolicy") return { managed: true };
    if (path === "bots/list") return [{ id: "bot-1", name: "Alpha", archivedAt: null }];
    if (path === "mcp/servers/list") return servers;
    if (path === "mcp/assignments/all") return [];
    if (path === "mcp/servers/tools") {
      return [
        { name: "notion_search", description: "Search pages", readOnly: true },
        {
          name: "notion_create_page",
          description:
            "Read `notion://docs/notion-flavored-markdown-spec-very-long-unbroken-segment` before editing",
          readOnly: false,
        },
      ];
    }
    if (path === "mcp/servers/permissions") {
      const payload = input as { id: string; permissionMode: string; allowedTools: string[] };
      servers = servers.map((row) =>
        row.id === payload.id
          ? {
              ...row,
              permissionMode: payload.permissionMode,
              allowedTools: payload.allowedTools,
            }
          : row,
      );
      return servers.find((row) => row.id === payload.id);
    }
    return original(path, input);
  });

  window.orkbotDesktop = {
    platform: "linux",
    window: {
      close: vi.fn(async () => {}),
      minimize: vi.fn(async () => {}),
      toggleMaximize: vi.fn(async () => {}),
      state: vi.fn(async () => ({ minimized: false, maximized: false, fullScreen: false })),
    },
    update: {
      state: vi.fn(),
      check: vi.fn(),
      download: vi.fn(),
      install: vi.fn(),
    } as never,
    oauth: { onCallback: () => () => {} },
    accounts: {
      signIn: vi.fn(),
      session: vi.fn(),
      logout: vi.fn(),
      workspaceTarget: async () => ({
        organizationId: org,
        serverId: srv,
        workspaceId: ws,
        bindingVersion: 1,
        keyFingerprint: "a".repeat(64),
      }),
      organizationIntegrationsOverview: overview,
      beginGmailConnect: vi.fn(),
      listIntegrationTools,
      setIntegrationPermissions,
    } as never,
  };

  try {
    await render();

    // 1. Managed integration account -> Read-only
    const gmailCard = container.querySelector('[data-testid="managed-integration-card-gmail"]')!;
    await vi.waitFor(() => expect(gmailCard.textContent).toContain("Connected"));
    await act(async () => gmailCard.querySelector("button")!.click());
    await vi.waitFor(() =>
      expect(container.querySelector(`[data-testid="managed-connection-${conn}"]`)).not.toBeNull(),
    );
    const gmailRow = container.querySelector(`[data-testid="managed-connection-${conn}"]`)!;
    const openManagedPerm = [...gmailRow.querySelectorAll("button")].find(
      (node) => node.textContent === "Everything",
    )!;
    await act(async () => openManagedPerm.click());
    const readOnlyRadio = gmailRow.querySelector<HTMLInputElement>('input[value="read_only"]')!;
    await act(async () => readOnlyRadio.click());
    const saveManagedBtn = [...gmailRow.querySelectorAll("button")].find(
      (node) => node.textContent === "Save permissions",
    )!;
    await act(async () => saveManagedBtn.click());
    await vi.waitFor(() =>
      expect(setIntegrationPermissions).toHaveBeenCalledWith(conn, "read_only", []),
    );
    await vi.waitFor(() => expect(gmailRow.textContent).toContain("Read-only"));

    // Return to main view, open Notion MCP detail -> Custom skill toggle
    const backBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!;
    await act(async () => backBtn.click());
    await vi.waitFor(() =>
      expect(container.querySelector('[data-testid="curated-mcp-card-notion"]')).not.toBeNull(),
    );
    const notionCard = container.querySelector('[data-testid="curated-mcp-card-notion"]')!;
    await act(async () => notionCard.querySelector("button")!.click());
    await vi.waitFor(() =>
      expect(container.querySelector('[data-testid="mcp-account-srv-notion-1"]')).not.toBeNull(),
    );
    const notionRow = container.querySelector('[data-testid="mcp-account-srv-notion-1"]')!;
    const openMcpPerm = [...notionRow.querySelectorAll("button")].find(
      (node) => node.textContent === "Everything",
    )!;
    await act(async () => openMcpPerm.click());
    const customRadio = notionRow.querySelector<HTMLInputElement>('input[value="custom"]')!;
    await act(async () => customRadio.click());
    await vi.waitFor(() => expect(notionRow.textContent).toContain("notion_create_page"));
    expect(notionRow.querySelector('[data-show-close-button="false"]')).not.toBeNull();
    const fieldset = notionRow.querySelector("fieldset");
    expect(fieldset?.className).toContain("min-w-0");
    expect(fieldset?.parentElement?.className).toContain("overflow-x-hidden");
    expect(fieldset?.parentElement?.className).toContain("min-w-0");
    const skillsList = notionRow.querySelector("ul");
    expect(skillsList?.className).toContain("overflow-x-hidden");
    expect(skillsList?.className).toContain("min-w-0");
    const switches = [...notionRow.querySelectorAll<HTMLElement>('[role="switch"]')];
    expect(switches).toHaveLength(2);
    // Toggle off the write tool (notion_create_page)
    await act(async () => switches[1]!.click());
    const saveMcpBtn = [...notionRow.querySelectorAll("button")].find(
      (node) => node.textContent === "Save permissions",
    )!;
    await act(async () => saveMcpBtn.click());
    await vi.waitFor(() =>
      expect(state.call).toHaveBeenCalledWith("mcp/servers/permissions", {
        id: "srv-notion-1",
        permissionMode: "custom",
        allowedTools: ["notion_search"],
      }),
    );
    await vi.waitFor(() => expect(notionRow.textContent).toContain("Custom (1)"));
  } finally {
    delete window.orkbotDesktop;
  }
});
