// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache-2.0 material is preserved. Server update additions follow LICENSE.md.

// @vitest-environment jsdom

import { ORPCError } from "@orpc/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
    i18n: { locale: "en" },
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("@orkbot/ui-web", () => ({
  Button: ({ children, ...props }: React.ComponentProps<"button">) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  Dialog: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogClose: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogContent: ({
    children,
    showCloseButton: _showCloseButton,
    initialFocus: _initialFocus,
    ...props
  }: { children?: ReactNode; showCloseButton?: boolean; initialFocus?: unknown } & Omit<
    React.ComponentProps<"div">,
    "children"
  >) => <div {...props}>{children}</div>,
  DialogTitle: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
  NativeSelect: ({ children, ...props }: React.ComponentProps<"select">) => (
    <select {...props}>{children}</select>
  ),
  NativeSelectOption: ({ children, ...props }: React.ComponentProps<"option">) => (
    <option {...props}>{children}</option>
  ),
}));

vi.mock("./UsageSettingsPanel", () => ({ UsageSettingsPanel: () => null }));

vi.mock("./AccountSettingsOverlay", () => ({
  ComputerSettingsPanel: () => null,
  GeneralSettingsPanels: () => null,
  UpdatesSettingsPanel: () => null,
}));
const {
  memoryConfigs,
  memoryConfigChange,
  providerConfig,
  updaterStatus,
  policyState,
  orgGeneralState,
  updateGeneralSettings,
} = vi.hoisted(() => ({
  memoryConfigs: [] as unknown[],
  memoryConfigChange: { current: (_config: unknown) => {} },
  providerConfig: vi.fn(async (_spaceId: string): Promise<unknown> => null),
  updaterStatus: vi.fn(async (): Promise<unknown> => ({ installKind: "compose" })),
  policyState: { managed: false },
  orgGeneralState: {
    organizationId: "org-1",
    name: "Acme",
    defaultChatLanguage: null as string | null,
    canManage: true,
  },
  updateGeneralSettings: vi.fn(
    async (input: { organizationId?: string; defaultChatLanguage: string | null }) => {
      orgGeneralState.defaultChatLanguage = input.defaultChatLanguage;
      return {
        organizationId: input.organizationId ?? orgGeneralState.organizationId,
        defaultChatLanguage: input.defaultChatLanguage,
      };
    },
  ),
}));
vi.mock("../lib/rpc", () => ({
  rpc: {
    updater: { status: updaterStatus },
    organizations: {
      generalSettings: async () => ({ ...orgGeneralState }),
      updateGeneralSettings,
    },
  },
  createSpaceRpc: () => ({
    audit: {
      events: async () => {
        throw new ORPCError("FORBIDDEN");
      },
    },
    memory: { providerConfig: () => providerConfig("") },
    organizations: {
      generalSettings: async () => ({ ...orgGeneralState }),
      updateGeneralSettings,
    },
    models: {
      workspacePolicy: async () => ({
        canManage: false,
        policy: null,
        managed: policyState.managed,
      }),
    },
  }),
  selectedSpaceId: () => null,
  rpcForSpace: (spaceId: string) => ({
    audit: {
      events: async () => {
        throw new ORPCError("FORBIDDEN");
      },
    },
    memory: { providerConfig: () => providerConfig(spaceId) },
    organizations: {
      generalSettings: async () => ({ ...orgGeneralState }),
      updateGeneralSettings,
    },
    models: {
      workspacePolicy: async () => ({
        canManage: false,
        policy: null,
        managed: policyState.managed,
      }),
    },
  }),
}));
const serverUpdatesVisibility = vi.hoisted(() => ({ available: false }));
vi.mock("../lib/server-updates", () => ({
  useServerUpdates: () => ({
    state: { status: serverUpdatesVisibility.available ? { available: true } : null },
  }),
}));
vi.mock("./BillingSettingsPanel", () => ({ BillingSettingsPanel: () => null }));
vi.mock("./PaymentWalletSettingsPanel", () => ({ PaymentWalletSettingsPanel: () => null }));
vi.mock("./MemorySettingsOverlay", () => ({
  MemorySettingsOverlay: ({
    config,
    onConfigChange,
  }: {
    config: unknown;
    onConfigChange: (config: unknown) => void;
  }) => {
    memoryConfigs.push(config);
    memoryConfigChange.current = onConfigChange;
    return null;
  },
}));
vi.mock("./SpaceSettingsPanel", () => ({
  SpaceSettingsPanel: ({
    space,
    onDelete,
  }: {
    space: { name: string };
    onDelete: () => Promise<void>;
  }) => (
    <button type="button" data-testid="space-settings" onClick={() => void onDelete()}>
      {space.name}
    </button>
  ),
}));
const { scopes, recordScope, mailPanels } = vi.hoisted(() => {
  const scopes: string[] = [];
  const mailPanels: Array<{ scope: string; readOnly: boolean }> = [];
  return {
    scopes,
    mailPanels,
    recordScope:
      (name: string) =>
      ({ scope }: { scope: string }) => {
        scopes.push(`${name}:${scope}`);
        return null;
      },
  };
});
vi.mock("./MailSettingsPanel", () => ({
  MailSettingsPanel: ({
    scope = "personal",
    readOnly = false,
  }: {
    scope?: string;
    readOnly?: boolean;
  }) => {
    mailPanels.push({ scope, readOnly });
    return null;
  },
}));
vi.mock("./ModelSettingsOverlay", () => ({ ModelSettingsOverlay: recordScope("models") }));
vi.mock("./VoiceSettingsOverlay", () => ({ VoiceSettingsOverlay: recordScope("voice") }));
vi.mock("../components/ApprovalRulesSettings", () => ({
  ApprovalRulesSettings: recordScope("confirmations"),
}));
vi.mock("../components/VaultSettings", () => ({ VaultSettings: recordScope("vault") }));
vi.mock("../components/ComputersUnavailableHint", () => ({
  computersAreUnavailable: () => false,
}));

import { SettingsOverlay } from "./SettingsOverlay";

const acme = { id: "space-a", name: "Acme" };
const spaces = [acme, { id: "space-b", name: "Beta" }];

async function render(props: Partial<React.ComponentProps<typeof SettingsOverlay>>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rerender = async (next: Partial<React.ComponentProps<typeof SettingsOverlay>>) => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <SettingsOverlay
            name="Jamie"
            timezone={null}
            onTimezoneChange={async () => undefined}
            memoryConfig={null}
            onMemoryConfigChange={() => undefined}
            onClose={() => undefined}
            section="general"
            onSectionChange={() => undefined}
            {...next}
          />
        </QueryClientProvider>,
      );
    });
  };
  await rerender(props);
  return {
    container,
    rerender,
    cleanup: async () => {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    },
  };
}

function button(container: HTMLElement, label: string) {
  const match = [...container.querySelectorAll("button")].find(
    (item) => item.getAttribute("aria-label") === label,
  );
  if (!match) throw new Error(`Missing ${label}`);
  return match;
}

it("separates organization and personal settings in a managed workspace", async () => {
  policyState.managed = true;
  const onSectionChange = vi.fn();
  const { container, rerender, cleanup } = await render({ onSectionChange });
  try {
    await vi.waitFor(() => expect(container.textContent).toContain("Organization settings"));
    expect(container.querySelector('[data-testid="settings-nav-organization"]')).toBeNull();
    expect(container.querySelector('[data-testid="settings-nav-models"]')).not.toBeNull();
    await rerender({ section: "organization", onSectionChange });
    await vi.waitFor(() =>
      expect(
        container.querySelector('[data-testid="settings-nav-organization-models"]'),
      ).not.toBeNull(),
    );
    expect(
      container.querySelector('[data-testid="settings-nav-organization-workspaces"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-testid="settings-nav-models"]')).toBeNull();
    expect(container.textContent).toContain("Your settings");
    const workspacesButton = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Workspaces" && !item.hasAttribute("data-testid"),
    );
    await act(async () => workspacesButton?.click());
    expect(onSectionChange).toHaveBeenCalledWith("organization-workspaces");
    const modelsButton = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Organization models" && !item.hasAttribute("data-testid"),
    );
    await act(async () => modelsButton?.click());
    expect(onSectionChange).toHaveBeenCalledWith("organization-models");
    expect(container.querySelector('[data-testid="organization-general-settings"]')).not.toBeNull();
  } finally {
    policyState.managed = false;
    await cleanup();
  }
});

it("opens the current central organization's dashboard", async () => {
  policyState.managed = true;
  const organizationId = "00000000-0000-4000-8000-000000000001";
  Object.defineProperty(window, "orkbotDesktop", {
    configurable: true,
    value: { accounts: { workspaceTarget: async () => ({ organizationId }) } },
  });
  const open = vi.spyOn(window, "open").mockImplementation(() => null);
  const { container, cleanup } = await render({ section: "organization" });
  try {
    await vi.waitFor(() => {
      const item = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Open Ork Accounts",
      );
      expect(item?.disabled).toBe(false);
    });
    const item = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Open Ork Accounts",
    )!;
    await act(async () => item.click());
    expect(open).toHaveBeenCalledWith(
      `https://app.ork.run/workspace/${organizationId}/overview`,
      "_blank",
      "noopener,noreferrer",
    );
    const integrations = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Organization integrations",
    )!;
    await act(async () => integrations.click());
    expect(open).toHaveBeenCalledWith(
      `https://app.ork.run/workspace/${organizationId}/integrations`,
      "_blank",
      "noopener,noreferrer",
    );
  } finally {
    open.mockRestore();
    Reflect.deleteProperty(window, "orkbotDesktop");
    policyState.managed = false;
    await cleanup();
  }
});

it("offers Connect apps in managed organization settings", async () => {
  policyState.managed = true;
  const onOpenIntegrations = vi.fn();
  const { container, cleanup } = await render({ section: "organization", onOpenIntegrations });
  try {
    await vi.waitFor(() => {
      const btn = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Connect apps",
      );
      expect(btn).toBeDefined();
    });
    const btn = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Connect apps",
    )!;
    await act(async () => btn.click());
    expect(onOpenIntegrations).toHaveBeenCalledOnce();
  } finally {
    policyState.managed = false;
    await cleanup();
  }
});

it("lists the spaces under General and opens the one picked", async () => {
  const onOpenSpace = vi.fn();
  const { container, cleanup } = await render({ spaces, onOpenSpace });
  try {
    const list = container.querySelector('[data-testid="settings-spaces"]');
    expect(list?.textContent).toContain("Acme");
    expect(list?.textContent).toContain("Beta");
    await act(async () => button(container, "Manage Beta").click());
    expect(onOpenSpace).toHaveBeenCalledWith("space-b");
    // Spaces live under General, not in the nav.
    expect(container.querySelector('[data-testid="settings-nav-space"]')).toBeNull();
  } finally {
    await cleanup();
  }
});

it("lists no spaces when there is only one", async () => {
  const { container, cleanup } = await render({ spaces: [acme], onOpenSpace: vi.fn() });
  try {
    expect(container.querySelector('[data-testid="settings-spaces"]')).toBeNull();
  } finally {
    await cleanup();
  }
});

it("titles a space's page with its name and leads back to General", async () => {
  const onDeleteSpace = vi.fn(async () => undefined);
  const onSectionChange = vi.fn();
  const { container, cleanup } = await render({
    space: { ...acme, canDelete: true },
    spaces,
    onDeleteSpace,
    onSectionChange,
    section: "space",
  });
  try {
    expect(container.querySelector("h2")?.textContent).toBe("Acme");
    expect(
      container.querySelector('[data-testid="settings-nav-general"]')?.getAttribute("aria-current"),
    ).toBe("page");
    const panel = container.querySelector<HTMLButtonElement>('[data-testid="space-settings"]');
    await act(async () => panel?.click());
    expect(onDeleteSpace).toHaveBeenCalledWith("space-a");
    await act(async () => button(container, "Back").click());
    expect(onSectionChange).toHaveBeenCalledWith("general");
  } finally {
    await cleanup();
  }
});

it("reports a section picked in the nav so the shell can keep it in the URL", async () => {
  const onSectionChange = vi.fn();
  const { container, cleanup } = await render({ onSectionChange });
  try {
    const usage = container.querySelector<HTMLButtonElement>('[data-testid="settings-nav-usage"]');
    if (!usage) throw new Error("Missing Usage nav item");
    await act(async () => usage.click());
    expect(onSectionChange).toHaveBeenCalledWith("usage");
  } finally {
    await cleanup();
  }
});

it("opens a linked billing section once billing turns out to be on", async () => {
  const { container, rerender, cleanup } = await render({
    section: "billing",
    billingEnabled: false,
  });
  const shown = () =>
    container.querySelector("[data-settings-section]")?.getAttribute("data-settings-section");
  try {
    expect(shown()).toBe("general");
    await rerender({ section: "billing", billingEnabled: true });
    expect(shown()).toBe("billing");
  } finally {
    await cleanup();
  }
});

it("edits the account's models, voice, confirmations, and vault", async () => {
  scopes.length = 0;
  const props = { space: acme, spaces };
  const { container, rerender, cleanup } = await render({ ...props, section: "models" });
  try {
    for (const section of ["models", "voice", "confirmations", "vault"] as const) {
      await rerender({ ...props, section });
    }
    const vaultNav = container.querySelector('[data-testid="settings-nav-vault"]');
    expect(vaultNav?.textContent).toBe("Vault");
    expect(vaultNav?.getAttribute("aria-current")).toBe("page");
    expect(container.querySelector("h2")?.textContent).toBe("Vault");
    expect(new Set(scopes)).toEqual(
      new Set(["models:account", "voice:account", "confirmations:account", "vault:account"]),
    );
  } finally {
    await cleanup();
  }
});

it("edits the memory of the space the app is showing, even after another space's page", async () => {
  memoryConfigs.length = 0;
  providerConfig.mockReset();
  const shown = {
    provider: "mem0",
    settings: {},
    defaultMemoryScope: "shared" as const,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const onMemoryConfigChange = vi.fn();
  const { cleanup } = await render({
    space: spaces[1],
    spaces,
    section: "memory",
    memoryConfig: shown,
    onMemoryConfigChange,
  });
  try {
    expect(memoryConfigs.at(-1)).toBe(shown);
    await act(async () => memoryConfigChange.current(null));
    expect(onMemoryConfigChange).toHaveBeenCalledWith(null);
    expect(providerConfig).not.toHaveBeenCalled();
  } finally {
    await cleanup();
  }
});

const updatesNav = (container: HTMLElement) =>
  container.querySelector('[data-testid="settings-nav-updates"]');

it("hides server updates and never requests server authority", async () => {
  const { container, cleanup } = await render({});
  try {
    expect(updatesNav(container)).toBeNull();
    expect(updaterStatus).not.toHaveBeenCalled();
  } finally {
    await cleanup();
  }
});

it("shows Updates in the desktop app", async () => {
  vi.stubGlobal("orkbotDesktop", { update: {} });
  const { container, cleanup } = await render({});
  try {
    expect(updatesNav(container)).not.toBeNull();
  } finally {
    await cleanup();
  }
});

it("offers Wallet only when the deployment has a wallet provider", async () => {
  const { container, rerender, cleanup } = await render({ section: "wallet" });
  const shown = () =>
    container.querySelector("[data-settings-section]")?.getAttribute("data-settings-section");
  try {
    expect(container.querySelector('[data-testid="settings-nav-wallet"]')).toBeNull();
    expect(shown()).toBe("general");
    await rerender({ section: "wallet", paymentWalletProvider: { id: "link", name: "Link" } });
    expect(container.querySelector('[data-testid="settings-nav-wallet"]')).not.toBeNull();
    expect(shown()).toBe("wallet");
  } finally {
    await cleanup();
  }
});

it("offers Updates for an authorized supported server without a desktop updater", async () => {
  serverUpdatesVisibility.available = true;
  const { container, cleanup } = await render({ section: "updates" });
  try {
    expect(updatesNav(container)).not.toBeNull();
    expect(updaterStatus).not.toHaveBeenCalled();
  } finally {
    serverUpdatesVisibility.available = false;
    await cleanup();
  }
});

it("wires organization-mail in managed organization view and mail in personal view", async () => {
  policyState.managed = true;
  mailPanels.length = 0;
  const onSectionChange = vi.fn();
  const { container, rerender, cleanup } = await render({
    section: "organization",
    onSectionChange,
    canManageWorkspace: false,
  });
  try {
    await vi.waitFor(() =>
      expect(
        container.querySelector('[data-testid="settings-nav-organization-mail"]'),
      ).not.toBeNull(),
    );
    const orgMailBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Organization email",
    );
    expect(orgMailBtn).toBeDefined();
    await act(async () => orgMailBtn!.click());
    expect(onSectionChange).toHaveBeenCalledWith("organization-mail");

    await rerender({
      section: "organization-mail",
      onSectionChange,
      canManageWorkspace: false,
    });
    expect(mailPanels.at(-1)).toEqual({ scope: "organization", readOnly: true });

    await rerender({
      section: "organization-mail",
      onSectionChange,
      canManageWorkspace: true,
    });
    expect(mailPanels.at(-1)).toEqual({ scope: "organization", readOnly: false });

    await rerender({
      section: "mail",
      onSectionChange,
      canManageWorkspace: false,
    });
    expect(mailPanels.at(-1)).toEqual({ scope: "personal", readOnly: false });
  } finally {
    policyState.managed = false;
    await cleanup();
  }
});

it("renders and saves default chat language in managed organization settings and shows read-only for members", async () => {
  policyState.managed = true;
  orgGeneralState.defaultChatLanguage = "en";
  orgGeneralState.canManage = true;
  updateGeneralSettings.mockClear();

  const { container, rerender, cleanup } = await render({
    section: "organization",
    onSectionChange: () => undefined,
  });
  try {
    await vi.waitFor(() =>
      expect(
        container.querySelector('[data-testid="organization-general-settings"] select'),
      ).not.toBeNull(),
    );
    const select = container.querySelector<HTMLSelectElement>(
      '[data-testid="organization-general-settings"] select',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(
        select,
        "pl",
      );
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await vi.waitFor(() =>
      expect(updateGeneralSettings).toHaveBeenCalledWith({
        organizationId: "org-1",
        defaultChatLanguage: "pl",
      }),
    );

    orgGeneralState.canManage = false;
    orgGeneralState.defaultChatLanguage = "pl";
    await rerender({ section: "general", onSectionChange: () => undefined });
    await rerender({ section: "organization", onSectionChange: () => undefined });
    await vi.waitFor(() => {
      const text =
        container.querySelector('[data-testid="organization-general-settings"]')?.textContent ?? "";
      expect(text).toContain("Polski");
      expect(text).toContain("Only organization admins can change these settings.");
    });
  } finally {
    policyState.managed = false;
    orgGeneralState.defaultChatLanguage = null;
    orgGeneralState.canManage = true;
    await cleanup();
  }
});
