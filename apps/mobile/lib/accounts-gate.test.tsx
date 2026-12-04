// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { IdentityCatalog, WorkspaceTarget } from "@orkbot/contracts";
import { tokensForAppearance } from "@orkbot/ui-tokens";
import * as Clipboard from "expo-clipboard";
import type { ReactNode } from "react";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Alert } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { redirectSystemPath } from "../app/+native-intent";
import { AccountsGate } from "../components/accounts-gate";
import { accountServers, addAccountServer, setDefaultAccountOrganization } from "./account-servers";
import { accountsIdentity, continueWithAccounts, signOutAccounts } from "./accounts";
import { continueWithAccountsServer } from "./accounts-login";
import { AccountsUnavailable } from "./accounts-network";
import {
  clearProductAccountSession,
  currentApiBase,
  loadApiBase,
  probeApiBase,
  rpc,
  saveApiBase,
} from "./api";
import type * as Endpoint from "./endpoint";
import { requireAccountsSignIn, serverInitializationRequired } from "./endpoint";
import { selectInstallationTransport } from "./installation-transport";
import type { PersonalCredential } from "./personal-device";
import { continueWithPersonalServer, personalLoginSelection } from "./personal-login";
import type * as SelectedWorkspace from "./selected-workspace";
import { saveSelectedWorkspace, selectedWorkspace } from "./selected-workspace";
import {
  clearServerConnect,
  clearWorkspaceConnect,
  pendingServerConnect,
  pendingWorkspaceConnect,
  receiveServerConnect,
} from "./server-connect";
import type { MobileServerPairing } from "./server-pairing";
import { beginServerPairing } from "./server-pairing";
import { currentSessionGeneration } from "./session";
import { continueWithSso } from "./sso";
import { useWorkspacePickerScreen } from "./workspace-picker";

vi.mock("../app/(settings)/updates", () => ({ default: () => <div>Server updates</div> }));
vi.mock("./personal-login", () => ({
  personalLoginSelection: vi.fn(async () => null),
  continueWithPersonalServer: vi.fn(async () => false),
}));

const state = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  catalog: null as IdentityCatalog | null,
  version: 0,
  listeners: new Set<() => void>(),
  appListeners: new Set<(state: string) => void>(),
  sessionListeners: new Set<() => void>(),
  unavailableSpaceListeners: new Set<() => void>(),
  transportScope: null as { account: string; target: WorkspaceTarget } | null,
  selectedSpace: null as string | null,
  selectedSequence: 0,
  closePickerScreen: null as (() => void) | null,
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => state.storage.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    state.storage.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    state.storage.delete(key);
  },
}));
vi.mock("expo-splash-screen", () => ({ hideAsync: vi.fn().mockResolvedValue(undefined) }));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn().mockResolvedValue(true) }));
vi.mock("../components/logo-avatar", () => ({
  LogoAvatar: ({ identity }: { identity: string }) => <span data-welcome-avatar={identity} />,
}));
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  AppState: {
    addEventListener: (_event: string, listener: (value: string) => void) => {
      state.appListeners.add(listener);
      return { remove: () => state.appListeners.delete(listener) };
    },
  },
  ActivityIndicator: () => <span>Loading</span>,
  Keyboard: { dismiss: vi.fn() },
  Linking: { openURL: vi.fn().mockResolvedValue(undefined) },
  View: ({
    children,
    testID,
    pointerEvents,
    accessibilityElementsHidden,
    importantForAccessibility,
  }: {
    children: ReactNode;
    testID?: string;
    pointerEvents?: string;
    accessibilityElementsHidden?: boolean;
    importantForAccessibility?: string;
  }) => (
    <div
      data-testid={testID}
      data-pointer-events={pointerEvents}
      data-accessibility={importantForAccessibility}
      aria-hidden={accessibilityElementsHidden}
      hidden={accessibilityElementsHidden}
    >
      {children}
    </div>
  ),
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  TextInput: ({
    value,
    onChangeText,
    accessibilityLabel,
  }: {
    value: string;
    onChangeText: (value: string) => void;
    accessibilityLabel: string;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../components/native-action-button", () => ({
  NativeActionButton: ({
    label,
    onPress,
    disabled,
    busy,
  }: {
    label: string;
    onPress: () => void;
    disabled: boolean;
    busy: boolean;
  }) => (
    <button type="button" disabled={disabled || busy} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../components/settings-group", () => ({
  SettingsGroup: ({ label, children }: { label?: string; children: ReactNode }) => (
    <section aria-label={label}>{children}</section>
  ),
  SettingsRow: ({
    title,
    value,
    disabled,
    onPress,
  }: {
    title: string;
    value?: string;
    disabled?: boolean;
    onPress?: () => void;
  }) =>
    onPress ? (
      <button type="button" disabled={disabled} onClick={onPress}>
        {title}
        {value}
      </button>
    ) : (
      <div>
        {title}
        {value}
      </div>
    ),
}));
vi.mock("../components/menu-picker", () => ({
  MenuPickerMenu: ({
    label,
    choices,
    value,
    disabled,
    onChange,
  }: {
    label: string;
    choices: { key: string; label: string }[];
    value: string;
    disabled?: boolean;
    onChange(key: string): void;
  }) => (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="" />
      {choices.map((choice) => (
        <option key={choice.key} value={choice.key}>
          {choice.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("./native", () => ({ useMobileTokens: () => tokensForAppearance("light") }));
vi.mock("./appearance", () => ({ loadAppearancePreference: vi.fn().mockResolvedValue(undefined) }));
vi.mock("./i18n", () => ({
  bootstrapI18n: vi.fn().mockResolvedValue(undefined),
  useI18n: () => ({
    t: (value: string, values?: Record<string, string>) =>
      value.replace(/\{(\w+)\}/g, (_, key: string) => values?.[key] ?? key),
  }),
  t: (value: string) => value,
}));
vi.mock("./user-error", () => ({ errorText: (error: Error) => error.message }));
vi.mock("./server-headers", () => ({ serverHeaders: () => ({}) }));
vi.mock("./endpoint", async (original) => ({
  ...(await original<typeof Endpoint>()),
  requireAccountsSignIn: vi.fn().mockResolvedValue({ accountsLogin: false }),
  serverInitializationRequired: vi.fn().mockResolvedValue(true),
}));
vi.mock("./accounts", () => ({
  welcomeAccountsOrk: () => "64cf5621-3144-4810-97f5-148acdc29c35",
  accountsIdentity: vi.fn(),
  continueWithAccounts: vi.fn(),
  signOutAccounts: vi.fn(),
  accountsVersion: () => state.version,
  subscribeAccounts: (listener: () => void) => {
    state.listeners.add(listener);
    return () => state.listeners.delete(listener);
  },
}));
vi.mock("./account-servers", () => {
  const accountServers = vi.fn();
  return {
    accountServers,
    addAccountServer: vi.fn(),
    setDefaultAccountOrganization: vi.fn(async () => {}),
    accountDirectory: async (owner: string) => {
      const entries = await accountServers(owner);
      return {
        entries,
        catalog: state.catalog ?? {
          version: 2,
          defaultOrganizationId: "00000000-0000-4000-8000-000000000010",
          organizations: [
            {
              id: "00000000-0000-4000-8000-000000000010",
              name: "Personal",
              type: "personal",
              role: "admin",
              servers: entries.map((entry: { id: string; url: string; name?: string }) => ({
                id: entry.id,
                name: entry.name ?? new URL(entry.url).host,
                state: "ready",
                bindingVersion: 1,
                keyFingerprint: "a".repeat(64),
                routes: [],
                workspaces: [
                  {
                    id: entry.id,
                    name: entry.name ?? new URL(entry.url).host,
                    canOpen: true,
                    state: "ready",
                    role: "admin",
                  },
                  {
                    id: "00000000-0000-4000-8000-000000000099",
                    name: "Another workspace",
                    canOpen: true,
                    state: "ready",
                    role: "admin",
                  },
                ],
              })),
            },
          ],
        },
      };
    },
  };
});
vi.mock("./incoming-share", () => ({ receiveIncomingShare: vi.fn() }));
vi.mock("./session", () => ({
  currentSessionGeneration: vi.fn(() => 1),
  subscribeSessionGeneration: (listener: () => void) => {
    state.sessionListeners.add(listener);
    return () => state.sessionListeners.delete(listener);
  },
}));
vi.mock("./sso", () => ({ continueWithSso: vi.fn() }));
vi.mock("./accounts-login", () => ({ continueWithAccountsServer: vi.fn() }));
vi.mock("./server-pairing", () => ({ beginServerPairing: vi.fn() }));
vi.mock("./api", () => ({
  captureApiRequestContext: vi.fn(async () => ({ apiBase: remote.url, headers: {} })),
  selectedSpaceId: () => state.selectedSpace,
  spaceSelectionSeq: () => state.selectedSequence,
  forgetUnavailableSpace: vi.fn(async (selected: string, sequence: number) => {
    if (state.selectedSpace === selected && state.selectedSequence === sequence)
      state.selectedSpace = null;
  }),
  subscribeUnavailableSpace: (listener: () => void) => {
    state.unavailableSpaceListeners.add(listener);
    return () => state.unavailableSpaceListeners.delete(listener);
  },
  currentApiBase: vi.fn(),
  rpc: vi.fn(),
  clearProductAccountSession: vi.fn(),
  loadApiBase: vi.fn(),
  probeApiBase: vi.fn(),
  saveApiBase: vi.fn(),
}));

const identity = { issuer: "https://api.ork.run", subject: "subject-a" };
const remote = {
  id: "00000000-0000-4000-8000-000000000001",
  url: "https://server.example.test",
  kind: "selfhosted" as const,
  deviceId: null,
};
let pairing: MobileServerPairing;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  pairing = {
    ticket: {
      id: "a".repeat(64),
      code: "AB23CD",
      expiresAt: Date.now() / 1000 + 300,
    },
    state: vi.fn().mockResolvedValue({
      status: "pending",
      origin: null,
      expiresAt: Date.now() / 1000 + 300,
    }),
    approve: vi.fn().mockImplementation(async (origin: string) => {
      vi.mocked(pairing.state).mockResolvedValue({
        status: "ready",
        origin,
        expiresAt: pairing.ticket.expiresAt,
      });
      return { status: "approved", origin, expiresAt: pairing.ticket.expiresAt };
    }),
    cancel: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(beginServerPairing).mockReset().mockResolvedValue(pairing);
  const workspace = pendingWorkspaceConnect();
  if (workspace) clearWorkspaceConnect(workspace);
  const linked = pendingServerConnect();
  if (linked) clearServerConnect(linked);
  state.storage.clear();
  state.catalog = null;
  state.version = 0;
  state.listeners.clear();
  state.appListeners.clear();
  state.sessionListeners.clear();
  state.unavailableSpaceListeners.clear();
  state.transportScope = null;
  state.selectedSpace = null;
  state.selectedSequence = 0;
  state.closePickerScreen = null;
  vi.mocked(accountsIdentity).mockResolvedValue(null);
  vi.mocked(personalLoginSelection).mockReset().mockResolvedValue(null);
  vi.mocked(continueWithPersonalServer).mockReset().mockResolvedValue(false);
  vi.mocked(currentSessionGeneration).mockReset().mockReturnValue(1);
  vi.mocked(currentApiBase).mockReturnValue(remote.url);
  vi.mocked(continueWithSso).mockResolvedValue(true);
  vi.mocked(continueWithAccountsServer).mockResolvedValue(true);
  vi.mocked(rpc).mockResolvedValue({ userId: "product-user" } as never);
  vi.mocked(addAccountServer).mockResolvedValue(remote);
  vi.mocked(accountServers).mockResolvedValue([remote]);
  vi.mocked(clearProductAccountSession).mockResolvedValue(undefined);
  vi.mocked(saveApiBase).mockResolvedValue({ ok: true, url: remote.url });
  vi.mocked(probeApiBase).mockResolvedValue({ ok: true, url: remote.url });
  vi.mocked(requireAccountsSignIn).mockResolvedValue({ accountsLogin: false });
  vi.mocked(serverInitializationRequired).mockReset().mockResolvedValue(true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  host.remove();
  vi.unstubAllGlobals();
});

it("mounts only the update screen when the selected server needs an update", async () => {
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  const account = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", account);
  state.storage.set("orkbot.accounts.selected-server", `${account}:${remote.id}`);
  vi.mocked(requireAccountsSignIn).mockResolvedValue({
    accountsLogin: true,
    needsServerUpdate: true,
  });
  await render();
  expect(host.textContent).toContain("Server updates");
  expect(host.textContent).not.toContain("Product screen");
  expect(host.textContent).toContain("Check again");
});

it("offers newly authorized servers without changing the active server", async () => {
  vi.useFakeTimers();
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  const account = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", account);
  state.storage.set("orkbot.accounts.selected-server", `${account}:${remote.id}`);
  await render();
  const next = {
    ...remote,
    id: "00000000-0000-4000-8000-000000000002",
    url: "https://new.example.test",
  };
  vi.mocked(accountServers).mockResolvedValue([remote, next]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(Alert.alert).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("Product screen");
  expect(saveApiBase).toHaveBeenCalledTimes(1);
  const buttons = vi.mocked(Alert.alert).mock.calls[0]![2]!;
  await act(async () => {
    buttons.find((button) => button.text === "Open servers")?.onPress?.();
  });
  expect(host.textContent).toContain("new.example.test");
  expect(saveApiBase).toHaveBeenCalledTimes(1);
});

it("ignores a directory response after the account changes", async () => {
  vi.useFakeTimers();
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  const account = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", account);
  state.storage.set("orkbot.accounts.selected-server", `${account}:${remote.id}`);
  await render();
  let release!: (entries: (typeof remote)[]) => void;
  vi.mocked(accountServers).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  vi.mocked(accountsIdentity).mockResolvedValue(null);
  await act(async () => {
    state.version++;
    for (const listener of state.listeners) listener();
  });
  await act(async () => {
    release([remote, { ...remote, id: "00000000-0000-4000-8000-000000000002" }]);
  });
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("Product screen");
});

it("pauses discovery while the application is in the background", async () => {
  vi.useFakeTimers();
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  const account = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", account);
  state.storage.set("orkbot.accounts.selected-server", `${account}:${remote.id}`);
  await render();
  await act(async () => {
    for (const listener of state.appListeners) listener("background");
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(accountServers).toHaveBeenCalledTimes(1);
  expect(Alert.alert).not.toHaveBeenCalled();
});

it("updates the server chooser when a server is authorized", async () => {
  vi.useFakeTimers();
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  vi.mocked(accountServers).mockResolvedValue([]);
  await render();
  expect(host.textContent).toContain("curl -fsSL https://install.ork.run | sudo -H sh");
  vi.mocked(accountServers).mockResolvedValue([remote]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(host.textContent).toContain("server.example.test");
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(saveApiBase).not.toHaveBeenCalled();
});

it("does not notify for the active server or stack multiple alerts", async () => {
  vi.useFakeTimers();
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  const account = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", account);
  state.storage.set("orkbot.accounts.selected-server", `${account}:${remote.id}`);
  await render();
  const duplicate = { ...remote, id: "00000000-0000-4000-8000-000000000002" };
  vi.mocked(accountServers).mockResolvedValue([remote, duplicate]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(Alert.alert).not.toHaveBeenCalled();
  const first = { ...duplicate, url: "https://new.example.test" };
  const second = { ...first, id: "00000000-0000-4000-8000-000000000003" };
  vi.mocked(accountServers).mockResolvedValue([remote, first]);
  // A replacement keeps the UUID, so it is not a newly registered directory entry.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(Alert.alert).not.toHaveBeenCalled();
  vi.mocked(accountServers).mockResolvedValue([remote, first, second]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(Alert.alert).toHaveBeenCalledOnce();
  const third = { ...second, id: "00000000-0000-4000-8000-000000000004" };
  vi.mocked(accountServers).mockResolvedValue([remote, first, second, third]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(Alert.alert).toHaveBeenCalledOnce();
});

it("ignores an alert action after the account changes", async () => {
  vi.useFakeTimers();
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  const account = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", account);
  state.storage.set("orkbot.accounts.selected-server", `${account}:${remote.id}`);
  await render();
  const next = {
    ...remote,
    id: "00000000-0000-4000-8000-000000000002",
    url: "https://new.example.test",
  };
  vi.mocked(accountServers).mockResolvedValue([remote, next]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  const open = vi
    .mocked(Alert.alert)
    .mock.calls[0]![2]!.find((button) => button.text === "Open servers")!.onPress!;
  vi.mocked(accountsIdentity).mockResolvedValue(null);
  await act(async () => {
    state.version++;
    for (const listener of state.listeners) listener();
  });
  await act(async () => {
    open();
  });
  expect(host.textContent).not.toContain("new.example.test");
  expect(host.textContent).toContain("Get started");
});
function PickerControl({ inScreen = false }: { inScreen?: boolean }) {
  const picker = useWorkspacePickerScreen();
  state.closePickerScreen = picker?.dismissScreen ?? null;
  if (inScreen && picker?.screen) return picker.screen;
  return (
    <button type="button" onClick={inScreen ? picker?.openInScreen : picker?.open}>
      Pick workspace
    </button>
  );
}

async function render(onWorkspaceSelected?: () => void) {
  await act(async () =>
    root.render(
      <AccountsGate onWorkspaceSelected={onWorkspaceSelected}>
        <span>
          Product screen
          <PickerControl />
        </span>
      </AccountsGate>,
    ),
  );
}

function offlineCredential(): PersonalCredential {
  return {
    version: 1,
    account: JSON.stringify([identity.issuer, identity.subject]),
    origin: remote.url,
    scope: "public-scope",
    deviceId: "00000000-0000-4000-8000-000000000004",
    target: {
      organizationId: "00000000-0000-4000-8000-000000000010",
      serverId: remote.id,
      workspaceId: "00000000-0000-4000-8000-000000000003",
      bindingVersion: 1,
      keyFingerprint: "a".repeat(64),
    },
  };
}
it("opens the exact activated personal workspace after an Accounts transport outage", async () => {
  const credential = offlineCredential();
  vi.mocked(accountsIdentity).mockRejectedValue(new AccountsUnavailable());
  vi.mocked(personalLoginSelection).mockResolvedValue(credential);
  vi.mocked(continueWithPersonalServer).mockResolvedValue(true);
  await render();
  expect(host.textContent).toContain("Product screen");
  expect(continueWithPersonalServer).toHaveBeenCalledWith(credential, expect.any(Function));
  expect(accountServers).not.toHaveBeenCalled();
});
it("can renew a personal credential when the rotating Accounts token was already retired", async () => {
  vi.mocked(personalLoginSelection).mockResolvedValue(offlineCredential());
  vi.mocked(continueWithPersonalServer).mockResolvedValue(true);
  await render();
  expect(host.textContent).toContain("Product screen");
  expect(accountServers).not.toHaveBeenCalled();
});
it("does not use personal fallback after an authoritative Accounts refusal", async () => {
  vi.mocked(accountsIdentity).mockRejectedValue(new Error("Access refused"));
  vi.mocked(personalLoginSelection).mockResolvedValue(offlineCredential());
  await render();
  expect(host.textContent).not.toContain("Product screen");
  expect(personalLoginSelection).not.toHaveBeenCalled();
  expect(continueWithPersonalServer).not.toHaveBeenCalled();
});
it("does not open a remembered personal workspace from a different current route", async () => {
  vi.mocked(accountsIdentity).mockRejectedValue(new AccountsUnavailable());
  vi.mocked(personalLoginSelection).mockResolvedValue({
    ...offlineCredential(),
    origin: "https://other.example.test",
  });
  await render();
  expect(host.textContent).not.toContain("Product screen");
  expect(continueWithPersonalServer).not.toHaveBeenCalled();
});
it("keeps a deep link explicit instead of falling back to the remembered workspace", async () => {
  receiveServerConnect(
    "orkbot://workspace?organization=00000000-0000-4000-8000-000000000010&server=00000000-0000-4000-8000-000000000001&workspace=00000000-0000-4000-8000-000000000003",
  );
  vi.mocked(accountsIdentity).mockRejectedValue(new AccountsUnavailable());
  vi.mocked(personalLoginSelection).mockResolvedValue(offlineCredential());
  await render();
  expect(host.textContent).not.toContain("Product screen");
  expect(continueWithPersonalServer).not.toHaveBeenCalled();
});

it("requires Accounts before product screens, directory lookup or product requests", async () => {
  await render();
  expect(host.textContent).toContain("Get started");
  expect(host.textContent).not.toContain("Product screen");
  expect(host.querySelector("input")).toBeNull();
  expect(accountServers).not.toHaveBeenCalled();
  expect(loadApiBase).not.toHaveBeenCalled();
  expect(probeApiBase).not.toHaveBeenCalled();
  expect(saveApiBase).not.toHaveBeenCalled();
  await act(async () => host.querySelector("button")!.click());
  expect(continueWithAccounts).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Continue with Accounts");
  await act(async () => host.querySelector("button")!.click());
  expect(continueWithAccounts).toHaveBeenCalledTimes(1);
});
it("clears the previous product account and shows only centrally listed servers", async () => {
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  state.storage.set("orkbot.accounts.product-owner", "different-account");
  await render();
  expect(clearProductAccountSession).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("server.example.test");
  expect(host.textContent).not.toContain("Product screen");
  await act(async () =>
    [...host.querySelectorAll("button")]
      .find((item) => item.textContent === "server.example.test")!
      .click(),
  );
  expect(probeApiBase).toHaveBeenCalledWith(remote.url);
  expect(saveApiBase).toHaveBeenCalledWith(remote.url, {});
  expect(host.textContent).toContain("Product screen");
});
it("cannot restore a deleted directory entry from device storage", async () => {
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  state.storage.set(
    "orkbot.accounts.product-owner",
    JSON.stringify([identity.issuer, identity.subject]),
  );
  state.storage.set(
    "orkbot.accounts.selected-server",
    `${JSON.stringify([identity.issuer, identity.subject])}:deleted`,
  );
  await render();
  expect(host.textContent).not.toContain("Product screen");
  expect(saveApiBase).not.toHaveBeenCalled();
});
it("unmounts product screens when the central session is lost", async () => {
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  const account = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", account);
  state.storage.set("orkbot.accounts.selected-server", `${account}:${remote.id}`);
  await render();
  expect(host.textContent).toContain("Product screen");
  vi.mocked(accountsIdentity).mockResolvedValue(null);
  await act(async () => {
    state.version++;
    for (const listener of state.listeners) listener();
  });
  expect(host.textContent).not.toContain("Product screen");
  expect(host.textContent).toContain("Get started");
  expect(clearProductAccountSession).toHaveBeenCalledTimes(1);
});

it("stops before mounting any product when the previous account cannot be cleared", async () => {
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  vi.mocked(clearProductAccountSession).mockRejectedValueOnce(
    new Error("Could not clear previous account"),
  );
  await render();
  expect(host.textContent).not.toContain("Product screen");
  expect(host.textContent).toContain("Could not clear previous account");
  expect(accountServers).not.toHaveBeenCalled();
  expect(saveApiBase).not.toHaveBeenCalled();
});

it("cannot adopt an old account after its async cleanup was superseded", async () => {
  let release: () => void = () => undefined;
  vi.mocked(clearProductAccountSession).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  await render();
  expect(clearProductAccountSession).toHaveBeenCalledTimes(1);
  const next = { ...identity, subject: "subject-b" };
  vi.mocked(accountsIdentity).mockResolvedValue(next);
  await act(async () => {
    state.version++;
    for (const listener of state.listeners) listener();
    release();
  });
  const owner = JSON.stringify([next.issuer, next.subject]);
  expect(state.storage.get("orkbot.accounts.product-owner")).toBe(owner);
  expect(accountServers).toHaveBeenCalledTimes(1);
  expect(accountServers).toHaveBeenCalledWith(owner);
  expect(host.textContent).not.toContain("Product screen");
});

it("cannot activate an old account's server after a pending endpoint load is superseded", async () => {
  let release: () => void = () => undefined;
  vi.mocked(loadApiBase).mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        release = () => resolve(remote.url);
      }),
  );
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  const account = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", account);
  state.storage.set("orkbot.accounts.selected-server", `${account}:${remote.id}`);
  await render();
  expect(loadApiBase).toHaveBeenCalledTimes(1);
  const next = { ...identity, subject: "subject-b" };
  vi.mocked(accountsIdentity).mockResolvedValue(next);
  await act(async () => {
    state.version++;
    for (const listener of state.listeners) listener();
    release();
  });
  expect(saveApiBase).not.toHaveBeenCalled();
  expect(state.storage.get("orkbot.accounts.product-owner")).toBe(
    JSON.stringify([next.issuer, next.subject]),
  );
  expect(state.storage.has("orkbot.accounts.selected-server")).toBe(false);
  expect(host.textContent).not.toContain("Product screen");
});

it("keeps a verified account at server recovery when the directory is unavailable", async () => {
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  vi.mocked(accountServers).mockRejectedValueOnce(new Error("Directory unavailable"));
  await render();
  expect(host.textContent).toContain("Server");
  expect(host.textContent).toContain("Directory unavailable");
  expect(host.textContent).not.toContain("Continue with Accounts");
  expect(host.textContent).not.toContain("Get started");
  expect(host.textContent).not.toContain("Product screen");
  expect(saveApiBase).not.toHaveBeenCalled();
  await act(async () =>
    [...host.querySelectorAll("button")].find((item) => item.textContent === "Retry")!.click(),
  );
  expect(host.textContent).toContain("server.example.test");
  expect(host.querySelector("input")).toBeNull();
  await act(async () =>
    [...host.querySelectorAll("button")]
      .find((item) => item.textContent === "Self-hosted")!
      .click(),
  );
  expect(host.querySelector("input")).toBeNull();
  expect(host.textContent).toContain("curl -fsSL https://install.ork.run | sudo -H sh");
  expect(host.textContent).not.toContain("Pairing code");
});

it("offers other servers after the remembered server fails verification without mounting product", async () => {
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  const account = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", account);
  state.storage.set("orkbot.accounts.selected-server", `${account}:${remote.id}`);
  vi.mocked(requireAccountsSignIn).mockRejectedValueOnce(new Error("Server unavailable"));
  await render();
  expect(host.textContent).toContain("server.example.test");
  expect(host.textContent).toContain("Server unavailable");
  expect(host.textContent).not.toContain("Get started");
  expect(host.textContent).not.toContain("Product screen");
  expect(saveApiBase).not.toHaveBeenCalled();
});

it("keeps the welcome Ork through signup and restores the account Ork for an existing user", async () => {
  vi.mocked(accountsIdentity).mockResolvedValue(null);
  await render();
  const preview = host.querySelector("[data-welcome-avatar]")?.getAttribute("data-welcome-avatar");
  expect(preview).toBe("64cf5621-3144-4810-97f5-148acdc29c35");
  await act(async () => {
    (host.querySelector("button") as HTMLButtonElement).click();
  });
  await act(async () => {
    (host.querySelector("button") as HTMLButtonElement).click();
  });
  expect(continueWithAccounts).toHaveBeenCalledWith(preview);
  const saved = "f4c2f322-7b3b-4a53-a44c-47647614fdc0";
  vi.mocked(accountsIdentity).mockResolvedValue({ ...identity, orkAvatar: saved });
  await act(async () => {
    state.version++;
    for (const listener of state.listeners) listener();
  });
  expect(host.querySelector("[data-welcome-avatar]")?.getAttribute("data-welcome-avatar")).toBe(
    saved,
  );
});

async function click(label: string) {
  await act(async () =>
    [...host.querySelectorAll("button")].find((item) => item.textContent === label)!.click(),
  );
}
function setupPairing(status = "pending") {
  vi.mocked(accountServers).mockResolvedValueOnce([]);
  receiveServerConnect(`orkbot://connect?server=${encodeURIComponent(remote.url)}`);
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  vi.mocked(requireAccountsSignIn).mockResolvedValue({ accountsLogin: true });
  vi.mocked(pairing.state).mockResolvedValue({
    status: status as "pending" | "approval-required" | "ready",
    origin: status === "pending" ? null : remote.url,
    expiresAt: pairing.ticket.expiresAt,
  });
}

it("opens a listed workspace by name without creating a personal server connection", async () => {
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  vi.mocked(accountServers).mockResolvedValue([{ ...remote, name: "Team workspace" }]);
  await render();
  expect(host.textContent).toContain("Team workspace");
  expect(host.textContent).not.toContain("Pairing code");
  await click("Team workspace");
  expect(saveApiBase).toHaveBeenCalledWith(remote.url, {});
  expect(host.textContent).toContain("Product screen");
  expect(addAccountServer).not.toHaveBeenCalled();
  expect(beginServerPairing).not.toHaveBeenCalled();
});

it("does not create an account pairing from a direct server link", async () => {
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  vi.mocked(accountServers).mockResolvedValue([{ ...remote, name: "Team workspace" }]);
  receiveServerConnect(`orkbot://connect?server=${encodeURIComponent(remote.url)}`);
  await render();
  expect(host.textContent).toContain("Team workspace");
  expect(serverInitializationRequired).not.toHaveBeenCalled();
  expect(addAccountServer).not.toHaveBeenCalled();
  expect(beginServerPairing).not.toHaveBeenCalled();
});

// These cases cover personal account pairing, which is temporarily disabled.
const xit = it.skip;

xit("retains a connection link through Accounts login and requires a pairing code before product login", async () => {
  const destination = redirectSystemPath({
    path: `orkbot://connect?server=${encodeURIComponent(remote.url)}`,
    initial: false,
  });
  expect(destination).toBe("/");
  await render();
  vi.mocked(accountServers).mockResolvedValueOnce([]);
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  await act(async () => {
    state.version++;
    for (const listener of state.listeners) listener();
  });
  expect(host.querySelector("input")).toBeNull();
  expect(host.textContent).not.toContain("Product screen");
  expect(beginServerPairing).not.toHaveBeenCalled();
  await click("Pairing code");
  expect(beginServerPairing).toHaveBeenCalledWith(
    JSON.stringify([identity.issuer, identity.subject]),
    expect.any(AbortSignal),
  );
  expect(host.textContent).toContain("AB2 3CD");
  expect(probeApiBase).not.toHaveBeenCalled();
  expect(saveApiBase).not.toHaveBeenCalled();
  expect(continueWithSso).not.toHaveBeenCalled();
  expect(continueWithAccountsServer).not.toHaveBeenCalled();
  expect(addAccountServer).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
});

xit("automatically refreshes the directory and enters the paired server when ready", async () => {
  setupPairing("approval-required");
  await render();
  await click("Pairing code");
  await click("Approve server");
  expect(accountServers).toHaveBeenNthCalledWith(
    2,
    JSON.stringify([identity.issuer, identity.subject]),
  );
  expect(continueWithAccountsServer).toHaveBeenCalledOnce();
  expect(continueWithSso).not.toHaveBeenCalled();
  expect(addAccountServer).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledWith("me");
  expect(pendingServerConnect()).toBeNull();
  expect(host.textContent).toContain("Product screen");
});

xit.each(["cancel", "rejected", "session-change"])(
  "never enters an unverified paired product session (%s)",
  async (outcome) => {
    setupPairing("approval-required");
    if (outcome === "cancel") vi.mocked(continueWithAccountsServer).mockResolvedValue(false);
    if (outcome === "rejected") vi.mocked(rpc).mockRejectedValue(new Error("Not admitted"));
    if (outcome === "session-change")
      vi.mocked(rpc).mockImplementationOnce(async () => {
        vi.mocked(currentSessionGeneration).mockReturnValue(2);
        return { userId: "product-user" } as never;
      });
    await render();
    await click("Pairing code");
    await click("Approve server");
    expect(addAccountServer).not.toHaveBeenCalled();
    expect(pendingServerConnect()).toBe(remote.url);
    expect(host.textContent).not.toContain("Product screen");
  },
);

xit("never logs in before Accounts lists the paired origin", async () => {
  setupPairing("approval-required");
  vi.mocked(accountServers).mockResolvedValue([]);
  await render();
  await click("Pairing code");
  await click("Approve server");
  expect(continueWithAccountsServer).not.toHaveBeenCalled();
  expect(saveApiBase).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("Product screen");
});

xit("uses a native proof to add a server without an OIDC client", async () => {
  receiveServerConnect(
    `orkbot://initialize?server=${encodeURIComponent(remote.url)}&secret=${"s".repeat(43)}`,
  );
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  vi.mocked(requireAccountsSignIn).mockResolvedValue({ accountsLogin: true });
  await render();
  await act(async () =>
    [...host.querySelectorAll("button")].find((item) => item.textContent === "Add")!.click(),
  );
  expect(continueWithAccountsServer).toHaveBeenCalledOnce();
  expect(continueWithSso).not.toHaveBeenCalled();
  expect(addAccountServer).toHaveBeenCalledWith(
    remote.url,
    JSON.stringify([identity.issuer, identity.subject]),
  );
});

xit("keeps the code while backgrounded and resumes polling when the server browser returns", async () => {
  setupPairing();
  await render();
  await click("Pairing code");
  await act(async () => {
    for (const listener of state.appListeners) listener("background");
  });
  const polls = vi.mocked(pairing.state).mock.calls.length;
  vi.mocked(pairing.state).mockResolvedValue({
    status: "approval-required",
    origin: remote.url,
    expiresAt: pairing.ticket.expiresAt,
  });
  expect(pairing.cancel).not.toHaveBeenCalled();
  expect(host.textContent).toContain("AB2 3CD");
  expect(vi.mocked(pairing.state).mock.calls.length).toBe(polls);
  await act(async () => {
    for (const listener of state.appListeners) listener("active");
  });
  expect(continueWithAccountsServer).not.toHaveBeenCalled();
  expect(host.textContent).toContain(remote.url);
  await click("Approve server");
  expect(continueWithAccountsServer).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("Product screen");
});

xit("cancels the pending code when another central account becomes active", async () => {
  setupPairing();
  await render();
  await click("Pairing code");
  await act(async () => {
    vi.mocked(accountServers).mockResolvedValue([]);
    vi.mocked(accountsIdentity).mockResolvedValue({ ...identity, subject: "subject-b" });
    state.version++;
    for (const listener of state.listeners) listener();
  });
  expect(pairing.cancel).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain("AB2 3CD");
  expect(continueWithAccountsServer).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("Product screen");
});

xit("cancels a creation that finishes after the account changes", async () => {
  setupPairing();
  let finish!: (value: MobileServerPairing) => void;
  vi.mocked(beginServerPairing).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await click("Pairing code");
  const signal = vi.mocked(beginServerPairing).mock.calls[0]![1]!;
  await act(async () => {
    vi.mocked(accountServers).mockResolvedValue([]);
    vi.mocked(accountsIdentity).mockResolvedValue({ ...identity, subject: "subject-b" });
    state.version++;
    for (const listener of state.listeners) listener();
  });
  expect(signal.aborted).toBe(true);
  await act(async () => finish(pairing));
  expect(pairing.cancel).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain("AB2 3CD");
  expect(saveApiBase).not.toHaveBeenCalled();
});

xit.each(["cancel", "unmount", "expired", "server-change"])(
  "clears and revokes the code on %s",
  async (reason) => {
    setupPairing();
    if (reason === "expired")
      vi.mocked(pairing.state).mockResolvedValue({
        status: "expired",
        origin: remote.url,
        expiresAt: pairing.ticket.expiresAt,
      });
    await render();
    await click("Pairing code");
    if (reason === "cancel") await click("Cancel");
    if (reason === "unmount") await act(async () => root.render(null));
    if (reason === "server-change") {
      await act(async () => {
        for (const listener of state.appListeners) listener("background");
      });
      vi.mocked(currentApiBase).mockReturnValue("https://different.example.test");
      await act(async () => {
        for (const listener of state.appListeners) listener("active");
      });
    }
    expect(pairing.cancel).toHaveBeenCalledOnce();
    expect(host.textContent).not.toContain("AB2 3CD");
    expect(continueWithAccountsServer).not.toHaveBeenCalled();
    if (reason === "expired") expect(host.textContent).toContain("Pairing code expired");
  },
);

xit("interrupts a mounted product for a warm link and restores the saved server after cancelled login", async () => {
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  const account = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", account);
  state.storage.set("orkbot.accounts.selected-server", `${account}:${remote.id}`);
  vi.mocked(saveApiBase).mockImplementation(async (url) => {
    vi.mocked(currentApiBase).mockReturnValue(url);
    return { ok: true, url };
  });
  await render();
  expect(host.textContent).toContain("Product screen");
  const incoming = "https://other.example.test";
  await act(async () => {
    expect(
      redirectSystemPath({
        path: `orkbot://initialize?server=${encodeURIComponent(incoming)}&secret=${"s".repeat(43)}`,
        initial: false,
      }),
    ).toBe("/");
  });
  expect(host.textContent).not.toContain("Product screen");
  expect((host.querySelector("input") as HTMLInputElement).value).toBe(incoming);
  vi.mocked(continueWithSso).mockResolvedValue(false);
  await act(async () =>
    [...host.querySelectorAll("button")].find((item) => item.textContent === "Add")!.click(),
  );
  expect(addAccountServer).not.toHaveBeenCalled();
  expect(state.storage.get("orkbot.accounts.selected-server")).toBe(`${account}:${remote.id}`);
  expect(host.textContent).not.toContain("Product screen");
  await act(async () =>
    [...host.querySelectorAll("button")]
      .find((item) => item.textContent === "server.example.test")!
      .click(),
  );
  expect(currentApiBase()).toBe(remote.url);
  expect(pendingServerConnect()).toBeNull();
  expect(host.textContent).toContain("Product screen");
});

xit("revokes the pairing before signing out", async () => {
  setupPairing();
  await render();
  await click("Pairing code");
  await click("Sign out");
  expect(pairing.cancel).toHaveBeenCalledOnce();
  expect(signOutAccounts).toHaveBeenCalledOnce();
  expect(vi.mocked(pairing.cancel).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(signOutAccounts).mock.invocationCallOrder[0]!,
  );
  expect(host.textContent).not.toContain("AB2 3CD");
});

xit("ignores ready from a cancelled status request", async () => {
  setupPairing();
  let finish!: (value: Awaited<ReturnType<MobileServerPairing["state"]>>) => void;
  vi.mocked(pairing.state).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await click("Pairing code");
  const signal = vi.mocked(pairing.state).mock.calls[0]![0]!;
  await click("Cancel");
  expect(signal.aborted).toBe(true);
  await act(async () =>
    finish({ status: "ready", origin: remote.url, expiresAt: pairing.ticket.expiresAt }),
  );
  expect(continueWithAccountsServer).not.toHaveBeenCalled();
  expect(saveApiBase).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("Product screen");
});

xit("does not create a product session on an older server after pairing", async () => {
  setupPairing("approval-required");
  vi.mocked(requireAccountsSignIn).mockResolvedValue({ accountsLogin: false });
  await render();
  await click("Pairing code");
  await click("Approve server");
  expect(continueWithSso).not.toHaveBeenCalled();
  expect(continueWithAccountsServer).not.toHaveBeenCalled();
  expect(saveApiBase).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Update it and try again");
});

xit.each(["server", "product-session"])(
  "revokes late code creation after %s changes",
  async (kind) => {
    setupPairing();
    let finish!: (value: MobileServerPairing) => void;
    vi.mocked(beginServerPairing).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await render();
    await click("Pairing code");
    if (kind === "server") vi.mocked(currentApiBase).mockReturnValue("https://other.example.test");
    else vi.mocked(currentSessionGeneration).mockReturnValue(2);
    await act(async () => finish(pairing));
    expect(pairing.cancel).toHaveBeenCalledOnce();
    expect(pairing.state).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("AB2 3CD");
  },
);

it("shows the install command without creating a pairing code", async () => {
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  vi.mocked(accountServers).mockResolvedValue([]);
  await render();
  expect(host.querySelector("input")).toBeNull();
  expect(beginServerPairing).not.toHaveBeenCalled();
  expect(host.textContent).toContain("curl -fsSL https://install.ork.run | sudo -H sh");
  expect(host.textContent).toContain("Copy command");
  await click("Copy command");
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith(
    "curl -fsSL https://install.ork.run | sudo -H sh",
  );
  expect(host.textContent).not.toContain("Approve server");
  expect(saveApiBase).not.toHaveBeenCalled();
});

xit("shows the complete claimed origin and waits for explicit approval", async () => {
  setupPairing("approval-required");
  await render();
  await click("Pairing code");
  expect(host.textContent).toContain(remote.url);
  expect(host.textContent).not.toContain("AB2 3CD");
  expect(pairing.approve).not.toHaveBeenCalled();
  expect(continueWithAccountsServer).not.toHaveBeenCalled();
  expect(saveApiBase).not.toHaveBeenCalled();
  await click("Approve server");
  expect(pairing.approve).toHaveBeenCalledWith(remote.url, expect.any(AbortSignal));
  expect(continueWithAccountsServer).toHaveBeenCalledOnce();
});

xit.each(["approved", "ready"])(
  "rejects an unsolicited %s without product requests",
  async (value) => {
    setupPairing();
    vi.mocked(pairing.state).mockResolvedValue({
      status: value as "ready" | "approved",
      origin: remote.url,
      expiresAt: pairing.ticket.expiresAt,
    });
    await render();
    await click("Pairing code");
    expect(pairing.cancel).toHaveBeenCalledOnce();
    expect(pairing.approve).not.toHaveBeenCalled();
    expect(continueWithAccountsServer).not.toHaveBeenCalled();
    expect(saveApiBase).not.toHaveBeenCalled();
  },
);

xit("rejects a replacement domain instead of asking to approve another server", async () => {
  setupPairing("approval-required");
  vi.mocked(pairing.state)
    .mockResolvedValueOnce({
      status: "approval-required",
      origin: remote.url,
      expiresAt: pairing.ticket.expiresAt,
    })
    .mockResolvedValue({
      status: "approval-required",
      origin: "https://other.example.test",
      expiresAt: pairing.ticket.expiresAt,
    });
  await render();
  await click("Pairing code");
  expect(pairing.cancel).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain("https://other.example.test");
  expect(pairing.approve).not.toHaveBeenCalled();
  expect(saveApiBase).not.toHaveBeenCalled();
});

xit("rejects ready for a domain other than the approved origin", async () => {
  setupPairing("approval-required");
  vi.mocked(pairing.approve).mockImplementation(async (origin) => {
    vi.mocked(pairing.state).mockResolvedValue({
      status: "ready",
      origin: "https://other.example.test",
      expiresAt: pairing.ticket.expiresAt,
    });
    return { status: "approved", origin, expiresAt: pairing.ticket.expiresAt };
  });
  await render();
  await click("Pairing code");
  await click("Approve server");
  expect(pairing.cancel).toHaveBeenCalledOnce();
  expect(continueWithAccountsServer).not.toHaveBeenCalled();
  expect(saveApiBase).not.toHaveBeenCalled();
});

xit.each(["account-change", "cancel", "unmount"])(
  "ignores a late approval after %s",
  async (reason) => {
    setupPairing("approval-required");
    let finish!: (value: Awaited<ReturnType<MobileServerPairing["approve"]>>) => void;
    vi.mocked(pairing.approve).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await render();
    await click("Pairing code");
    await click("Approve server");
    const signal = vi.mocked(pairing.approve).mock.calls[0]![1]!;
    if (reason === "account-change")
      await act(async () => {
        vi.mocked(accountServers).mockResolvedValue([]);
        vi.mocked(accountsIdentity).mockResolvedValue({ ...identity, subject: "subject-b" });
        state.version++;
        for (const listener of state.listeners) listener();
      });
    else if (reason === "cancel") await click("Cancel");
    else await act(async () => root.render(null));
    expect(signal.aborted).toBe(true);
    await act(async () =>
      finish({ status: "approved", origin: remote.url, expiresAt: pairing.ticket.expiresAt }),
    );
    expect(pairing.cancel).toHaveBeenCalledOnce();
    expect(continueWithAccountsServer).not.toHaveBeenCalled();
    expect(saveApiBase).not.toHaveBeenCalled();
  },
);

xit("waits for ready after approval without repeating the approval prompt", async () => {
  setupPairing("approval-required");
  vi.mocked(pairing.approve).mockImplementation(async (origin) => {
    vi.mocked(pairing.state).mockResolvedValue({
      status: "approved",
      origin,
      expiresAt: pairing.ticket.expiresAt,
    });
    return { status: "approved", origin, expiresAt: pairing.ticket.expiresAt };
  });
  await render();
  await click("Pairing code");
  await click("Approve server");
  expect(host.textContent).not.toContain("Approve server");
  expect(host.textContent).toContain(remote.url);
  expect(continueWithAccountsServer).not.toHaveBeenCalled();
  await act(async () => {
    for (const listener of state.appListeners) listener("background");
  });
  vi.mocked(pairing.state).mockResolvedValue({
    status: "ready",
    origin: remote.url,
    expiresAt: pairing.ticket.expiresAt,
  });
  await act(async () => {
    for (const listener of state.appListeners) listener("active");
  });
  expect(continueWithAccountsServer).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("Product screen");
});

xit("does not replace a new code with a cancelled approval result", async () => {
  setupPairing("approval-required");
  const previous = pairing;
  const replacement: MobileServerPairing = {
    ticket: { ...pairing.ticket, id: "b".repeat(64), code: "EF45GH" },
    state: vi
      .fn()
      .mockResolvedValue({ status: "pending", origin: null, expiresAt: pairing.ticket.expiresAt }),
    approve: vi.fn(),
    cancel: vi.fn().mockResolvedValue(undefined),
  };
  let finish!: (value: Awaited<ReturnType<MobileServerPairing["approve"]>>) => void;
  vi.mocked(previous.approve).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  vi.mocked(beginServerPairing).mockResolvedValueOnce(previous).mockResolvedValueOnce(replacement);
  await render();
  await click("Pairing code");
  await click("Approve server");
  await click("Cancel");
  await click("Pairing code");
  await act(async () =>
    finish({ status: "approved", origin: remote.url, expiresAt: previous.ticket.expiresAt }),
  );
  expect(host.textContent).toContain("EF4 5GH");
  expect(previous.cancel).toHaveBeenCalledOnce();
  expect(replacement.cancel).not.toHaveBeenCalled();
  expect(continueWithAccountsServer).not.toHaveBeenCalled();
});

xit("shows an approval failure without allowing product login", async () => {
  setupPairing("approval-required");
  vi.mocked(pairing.approve).mockRejectedValueOnce(
    new Error("Could not pair this server. Try again."),
  );
  await render();
  await click("Pairing code");
  await click("Approve server");
  expect(host.textContent).toContain("Could not pair this server. Try again.");
  expect(pairing.cancel).toHaveBeenCalledOnce();
  expect(continueWithAccountsServer).not.toHaveBeenCalled();
  expect(saveApiBase).not.toHaveBeenCalled();
});

xit("opens an ordinary link using the current account's existing directory entry", async () => {
  receiveServerConnect(`orkbot://connect?server=${encodeURIComponent(remote.url)}`);
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  await render();
  expect(accountServers).toHaveBeenCalledWith(JSON.stringify([identity.issuer, identity.subject]));
  expect(probeApiBase).toHaveBeenCalledWith(remote.url);
  expect(saveApiBase).toHaveBeenCalledWith(remote.url, {});
  expect(state.storage.get("orkbot.accounts.selected-server")).toBe(
    `${JSON.stringify([identity.issuer, identity.subject])}:${remote.id}`,
  );
  expect(pendingServerConnect()).toBeNull();
  expect(host.textContent).toContain("Product screen");
  expect(beginServerPairing).not.toHaveBeenCalled();
  expect(addAccountServer).not.toHaveBeenCalled();
});

xit("waits for Accounts login before handing off a known server link", async () => {
  receiveServerConnect(`orkbot://connect?server=${encodeURIComponent(remote.url)}`);
  await render();
  expect(accountServers).not.toHaveBeenCalled();
  expect(saveApiBase).not.toHaveBeenCalled();
  await act(async () => {
    vi.mocked(accountsIdentity).mockResolvedValue(identity);
    state.version++;
    for (const listener of state.listeners) listener();
  });
  expect(saveApiBase).toHaveBeenCalledWith(remote.url, {});
  expect(pendingServerConnect()).toBeNull();
  expect(host.textContent).toContain("Product screen");
  expect(beginServerPairing).not.toHaveBeenCalled();
});

xit("switches a running app to another known server without rejecting its own session reset", async () => {
  const next = {
    ...remote,
    id: "00000000-0000-4000-8000-000000000002",
    url: "https://other.example.test",
  };
  const account = JSON.stringify([identity.issuer, identity.subject]);
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  vi.mocked(accountServers).mockResolvedValue([remote, next]);
  state.storage.set("orkbot.accounts.product-owner", account);
  state.storage.set("orkbot.accounts.selected-server", `${account}:${remote.id}`);
  vi.mocked(saveApiBase).mockImplementation(async (url) => {
    if (url !== currentApiBase()) vi.mocked(currentSessionGeneration).mockReturnValue(2);
    vi.mocked(currentApiBase).mockReturnValue(url);
    return { ok: true, url };
  });
  await render();
  expect(host.textContent).toContain("Product screen");
  await act(async () => {
    receiveServerConnect(`orkbot://connect?server=${encodeURIComponent(next.url)}`);
  });
  expect(currentApiBase()).toBe(next.url);
  expect(state.storage.get("orkbot.accounts.selected-server")).toBe(`${account}:${next.id}`);
  expect(pendingServerConnect()).toBeNull();
  expect(host.textContent).toContain("Product screen");
  expect(beginServerPairing).not.toHaveBeenCalled();
});

xit.each(["account", "session", "link", "repeated-link", "legacy-link"])(
  "does not use a stale known-server catalog after a %s change",
  async (reason) => {
    receiveServerConnect(`orkbot://connect?server=${encodeURIComponent(remote.url)}`);
    vi.mocked(accountsIdentity).mockResolvedValue(identity);
    let finish!: (value: (typeof remote)[]) => void;
    vi.mocked(accountServers)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue([]);
    await render();
    expect(host.textContent).not.toContain("Product screen");
    await act(async () => {
      if (reason === "account") {
        vi.mocked(accountsIdentity).mockResolvedValue({ ...identity, subject: "subject-b" });
        state.version++;
        for (const listener of state.listeners) listener();
      } else if (reason === "session") vi.mocked(currentSessionGeneration).mockReturnValue(2);
      else if (reason === "link")
        receiveServerConnect(
          `orkbot://connect?server=${encodeURIComponent("https://unlisted.example.test")}`,
        );
      else if (reason === "repeated-link")
        receiveServerConnect(`orkbot://connect?server=${encodeURIComponent(remote.url)}`);
      else
        receiveServerConnect(
          `orkbot://initialize?server=${encodeURIComponent(remote.url)}&secret=${"s".repeat(43)}`,
        );
      finish([remote]);
    });
    expect(saveApiBase).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("Product screen");
    expect(beginServerPairing).not.toHaveBeenCalled();
    expect(pendingServerConnect()).not.toBeNull();
    if (reason === "legacy-link")
      expect(host.querySelector('input[aria-label="Server"]')).not.toBeNull();
  },
);

xit.each(["account", "session", "link"])(
  "stops a known-link selection before saving when %s changes during verification",
  async (reason) => {
    receiveServerConnect(`orkbot://connect?server=${encodeURIComponent(remote.url)}`);
    vi.mocked(accountsIdentity).mockResolvedValue(identity);
    let finish!: (value: { accountsLogin: boolean }) => void;
    vi.mocked(requireAccountsSignIn).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await render();
    vi.mocked(accountServers).mockResolvedValue([]);
    await act(async () => {
      if (reason === "account") {
        vi.mocked(accountsIdentity).mockResolvedValue({ ...identity, subject: "subject-b" });
        state.version++;
        for (const listener of state.listeners) listener();
      } else if (reason === "session") vi.mocked(currentSessionGeneration).mockReturnValue(2);
      else
        receiveServerConnect(
          `orkbot://connect?server=${encodeURIComponent("https://unlisted.example.test")}`,
        );
      finish({ accountsLogin: true });
    });
    expect(saveApiBase).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("Product screen");
    expect(beginServerPairing).not.toHaveBeenCalled();
  },
);

xit("recovers an admitted server absent from the catalog through normal verified Accounts sign-in", async () => {
  setupPairing();
  vi.mocked(serverInitializationRequired).mockResolvedValue(false);
  await render();
  expect(serverInitializationRequired).toHaveBeenCalledWith(
    remote.url,
    undefined,
    expect.any(AbortSignal),
  );
  expect(continueWithAccountsServer).toHaveBeenCalledOnce();
  expect(addAccountServer).toHaveBeenCalledWith(
    remote.url,
    JSON.stringify([identity.issuer, identity.subject]),
  );
  expect(vi.mocked(rpc).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(addAccountServer).mock.invocationCallOrder[0]!,
  );
  expect(pendingServerConnect()).toBeNull();
  expect(host.textContent).toContain("Product screen");
  expect(beginServerPairing).not.toHaveBeenCalled();
});

xit.each(["rejected", "session-change", "cancel"])(
  "does not bookmark an unverified normal recovery (%s)",
  async (reason) => {
    setupPairing();
    vi.mocked(serverInitializationRequired).mockResolvedValue(false);
    if (reason === "rejected")
      vi.mocked(continueWithAccountsServer).mockRejectedValueOnce(new Error("Not admitted"));
    if (reason === "cancel") vi.mocked(continueWithAccountsServer).mockResolvedValue(false);
    if (reason === "session-change")
      vi.mocked(rpc).mockImplementationOnce(async () => {
        vi.mocked(currentSessionGeneration).mockReturnValue(2);
        return { userId: "product-user" } as never;
      });
    await render();
    expect(addAccountServer).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("Product screen");
    expect(host.textContent).not.toContain("Pairing code");
    expect(beginServerPairing).not.toHaveBeenCalled();
  },
);

xit("does not manufacture pairing when the initialization query fails", async () => {
  setupPairing();
  vi.mocked(serverInitializationRequired).mockRejectedValueOnce(
    new Error("Could not pair this server. Try again."),
  );
  await render();
  expect(host.textContent).toContain("Could not pair this server. Try again.");
  expect(host.textContent).not.toContain("Pairing code");
  expect(saveApiBase).not.toHaveBeenCalled();
  expect(continueWithAccountsServer).not.toHaveBeenCalled();
  expect(beginServerPairing).not.toHaveBeenCalled();
});

xit.each(["account", "link", "session", "server"])(
  "ignores an initialization query completed after %s changes",
  async (reason) => {
    setupPairing();
    let finish!: (value: boolean) => void;
    vi.mocked(serverInitializationRequired).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await render();
    vi.mocked(accountServers).mockResolvedValue([]);
    await act(async () => {
      if (reason === "account") {
        vi.mocked(accountsIdentity).mockResolvedValue({ ...identity, subject: "subject-b" });
        state.version++;
        for (const listener of state.listeners) listener();
      } else if (reason === "link")
        receiveServerConnect(
          `orkbot://connect?server=${encodeURIComponent("https://unlisted.example.test")}`,
        );
      else if (reason === "session") vi.mocked(currentSessionGeneration).mockReturnValue(2);
      else vi.mocked(currentApiBase).mockReturnValue("https://other.example.test");
      finish(false);
    });
    expect(saveApiBase).not.toHaveBeenCalled();
    expect(continueWithAccountsServer).not.toHaveBeenCalled();
    expect(addAccountServer).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("Product screen");
  },
);

xit("finishes normal recovery when the Accounts auth browser returns to the app", async () => {
  setupPairing();
  vi.mocked(serverInitializationRequired).mockResolvedValue(false);
  let finish!: (value: boolean) => void;
  vi.mocked(continueWithAccountsServer).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  expect(continueWithAccountsServer).toHaveBeenCalledOnce();
  await act(async () => {
    for (const listener of state.appListeners) listener("background");
  });
  await act(async () => {
    for (const listener of state.appListeners) listener("active");
    finish(true);
  });
  expect(serverInitializationRequired).toHaveBeenCalledOnce();
  expect(addAccountServer).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("Product screen");
});

xit("retries a failed bookmark write through normal login instead of initialization", async () => {
  setupPairing();
  vi.mocked(serverInitializationRequired).mockResolvedValue(false);
  vi.mocked(addAccountServer).mockRejectedValueOnce(new Error("Directory unavailable"));
  await render();
  expect(host.textContent).not.toContain("Pairing code");
  expect(host.textContent).toContain("Directory unavailable");
  await click("Add");
  expect(continueWithAccountsServer).toHaveBeenCalledTimes(2);
  expect(addAccountServer).toHaveBeenCalledTimes(2);
  expect(beginServerPairing).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Product screen");
});

xit("does not bookmark a normal recovery that finishes authentication for the previous account", async () => {
  setupPairing();
  vi.mocked(serverInitializationRequired).mockResolvedValueOnce(false).mockResolvedValue(true);
  let finish!: (value: boolean) => void;
  vi.mocked(continueWithAccountsServer).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  vi.mocked(accountServers).mockResolvedValue([]);
  await act(async () => {
    vi.mocked(accountsIdentity).mockResolvedValue({ ...identity, subject: "subject-b" });
    state.version++;
    for (const listener of state.listeners) listener();
    finish(true);
  });
  expect(addAccountServer).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("Product screen");
});

const personalId = "00000000-0000-4000-8000-000000000010";
const companyId = "00000000-0000-4000-8000-000000000020";
const installationId = "00000000-0000-4000-8000-000000000030";
function managedDirectory(defaultOrganizationId: string | null = personalId) {
  const workspace = {
    organizationId: companyId,
    serverId: installationId,
    workspaceId: remote.id,
    bindingVersion: 2,
    keyFingerprint: "a".repeat(64),
  };
  state.catalog = {
    version: 2,
    defaultOrganizationId,
    organizations: [
      { id: personalId, name: "Personal", type: "personal", role: "admin", servers: [] },
      {
        id: companyId,
        name: "Company",
        type: "shared",
        role: "member",
        servers: [
          {
            id: installationId,
            name: "Company server",
            state: "ready",
            bindingVersion: 2,
            keyFingerprint: "a".repeat(64),
            routes: [],
            workspaces: [
              {
                id: remote.id,
                name: "Company workspace",
                state: "ready",
                canOpen: true,
                role: "member",
              },
            ],
          },
        ],
      },
    ],
  };
  vi.mocked(accountServers).mockResolvedValue([
    { ...remote, name: "Company workspace", workspace },
  ]);
  vi.mocked(accountsIdentity).mockResolvedValue(identity);
  return workspace;
}

it.each(["archived", "deleted", "access removed"])(
  "leaves an active workspace when it is %s during directory refresh",
  async (change) => {
    vi.useFakeTimers();
    const workspace = managedDirectory(companyId);
    const owner = JSON.stringify([identity.issuer, identity.subject]);
    state.storage.set("orkbot.accounts.product-owner", owner);
    await saveSelectedWorkspace(owner, remote.url, workspace);
    await render();
    expect(host.textContent).toContain("Product screen");
    const server = state.catalog!.organizations.find((row) => row.id === companyId)!.servers[0]!;
    if (change === "deleted") server.workspaces = [];
    else if (change === "archived") server.workspaces[0]!.state = "disabled";
    else server.workspaces[0]!.canOpen = false;
    vi.mocked(accountServers).mockResolvedValue([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(host.textContent).not.toContain("Product screen");
    expect(state.transportScope).toBeNull();
    expect(Alert.alert).toHaveBeenCalledWith(
      "Workspace unavailable",
      "This workspace was closed or your access was removed.",
    );
  },
);

it("keeps the active workspace when a directory refresh fails", async () => {
  vi.useFakeTimers();
  const workspace = managedDirectory(companyId);
  const owner = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", owner);
  await saveSelectedWorkspace(owner, remote.url, workspace);
  await render();
  vi.mocked(accountServers).mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(host.textContent).toContain("Product screen");
  expect(Alert.alert).not.toHaveBeenCalled();
});

it("leaves a different selected workspace when its membership is removed", async () => {
  vi.useFakeTimers();
  const workspace = managedDirectory(companyId);
  const owner = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", owner);
  await saveSelectedWorkspace(owner, remote.url, workspace);
  await render();
  state.selectedSpace = "local-space";
  vi.mocked(rpc).mockResolvedValue("removed" as never);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(host.textContent).not.toContain("Product screen");
  expect(Alert.alert).toHaveBeenCalledWith(
    "Workspace unavailable",
    "This workspace was closed or your access was removed.",
  );
});

it.each(["available", "unknown"])(
  "keeps a selected peer workspace when status is %s",
  async (status) => {
    vi.useFakeTimers();
    const workspace = managedDirectory(companyId);
    const owner = JSON.stringify([identity.issuer, identity.subject]);
    state.storage.set("orkbot.accounts.product-owner", owner);
    await saveSelectedWorkspace(owner, remote.url, workspace);
    await render();
    state.selectedSpace = "peer-workspace";
    vi.mocked(rpc).mockResolvedValue(status as never);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(host.textContent).toContain("Product screen");
    expect(Alert.alert).not.toHaveBeenCalled();
  },
);

it("notifies and leaves immediately after a revoked selected space is detected by a request", async () => {
  const workspace = managedDirectory(companyId);
  const owner = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", owner);
  await saveSelectedWorkspace(owner, remote.url, workspace);
  await render();
  await act(async () => {
    for (const listener of state.unavailableSpaceListeners) listener();
  });
  expect(host.textContent).not.toContain("Product screen");
  expect(Alert.alert).toHaveBeenCalledWith(
    "Workspace unavailable",
    "This workspace was closed or your access was removed.",
  );
});

it("ignores a late access check after the user switches workspaces", async () => {
  vi.useFakeTimers();
  const workspace = managedDirectory(companyId);
  const owner = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", owner);
  await saveSelectedWorkspace(owner, remote.url, workspace);
  await render();
  state.selectedSpace = "local-space";
  let resolve!: (value: never) => void;
  vi.mocked(rpc).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  state.selectedSpace = "another-space";
  state.selectedSequence++;
  await act(async () => resolve("removed" as never));
  expect(host.textContent).toContain("Product screen");
  expect(Alert.alert).not.toHaveBeenCalled();
});

it.each(["new-group", "account"])(
  "retains a warm %s navigation and its draft when Android resumes the active workspace",
  async (destination) => {
    const workspace = managedDirectory(companyId);
    const owner = JSON.stringify([identity.issuer, identity.subject]);
    state.storage.set("orkbot.accounts.product-owner", owner);
    await saveSelectedWorkspace(owner, remote.url, workspace);
    const mounted = vi.fn();
    const retired = vi.fn();
    let navigate = (_route: string) => {};
    function Navigator() {
      const [route, setRoute] = useState("thread");
      const [draft] = useState("Unsent thread draft");
      navigate = setRoute;
      useEffect(() => {
        mounted();
        return retired;
      }, []);
      return <section data-route={route}>{draft}</section>;
    }
    await act(async () =>
      root.render(
        <AccountsGate>
          <Navigator />
        </AccountsGate>,
      ),
    );
    expect(mounted).toHaveBeenCalledOnce();
    await act(async () => {
      for (const listener of state.appListeners) listener("background");
    });
    await act(async () => {
      // Android delivers a VIEW intent as the singleTask Activity resumes.
      for (const listener of state.appListeners) listener("active");
      navigate(destination);
    });
    expect(host.querySelector("section")?.getAttribute("data-route")).toBe(destination);
    expect(host.textContent).toContain("Unsent thread draft");
    expect(mounted).toHaveBeenCalledOnce();
    expect(retired).not.toHaveBeenCalled();
  },
);

it.each(["account", "session", "server", "binding", "workspace-revoked"])(
  "retires the foreground navigator immediately when %s changes during verification",
  async (change) => {
    const workspace = managedDirectory(companyId);
    const owner = JSON.stringify([identity.issuer, identity.subject]);
    state.storage.set("orkbot.accounts.product-owner", owner);
    await saveSelectedWorkspace(owner, remote.url, workspace);
    await render();
    let finish: ((entries: Awaited<ReturnType<typeof accountServers>>) => void) | undefined;
    vi.mocked(accountServers).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await act(async () => {
      for (const listener of state.appListeners) listener("active");
    });
    expect(host.textContent).toContain("Product screen");
    expect(finish).toBeTypeOf("function");
    vi.mocked(saveApiBase).mockClear();
    await act(async () => {
      if (change === "account") {
        state.version++;
        vi.mocked(accountsIdentity).mockResolvedValue(null);
        for (const listener of state.listeners) listener();
      }
      if (change === "session") {
        vi.mocked(currentSessionGeneration).mockReturnValue(2);
        for (const listener of state.sessionListeners) listener();
      }
      if (change === "server")
        vi.mocked(currentApiBase).mockReturnValue("https://other.example.test");
      if (change === "binding")
        state.transportScope = { account: owner, target: { ...workspace, bindingVersion: 3 } };
      if (change === "workspace-revoked") {
        state.catalog!.organizations.find((row) => row.id === companyId)!.servers[0]!.workspaces =
          [];
        finish!([]);
      }
      // A native background notification also renders endpoint/binding changes.
      for (const listener of state.appListeners) listener("background");
    });
    expect(host.textContent).not.toContain("Product screen");
    if (change !== "workspace-revoked") await act(async () => finish!([{ ...remote, workspace }]));
    expect(host.textContent).not.toContain("Product screen");
    expect(saveApiBase).not.toHaveBeenCalled();
  },
);

it("retires a resumed workspace as soon as central verification reports no identity", async () => {
  const workspace = managedDirectory(companyId);
  const owner = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", owner);
  await saveSelectedWorkspace(owner, remote.url, workspace);
  await render();
  let finish: ((identity: null) => void) | undefined;
  vi.mocked(accountsIdentity).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => {
    for (const listener of state.appListeners) listener("active");
  });
  expect(host.textContent).toContain("Product screen");
  await act(async () => finish!(null));
  expect(host.textContent).not.toContain("Product screen");
  expect(host.textContent).toContain("Get started");
  expect(clearProductAccountSession).toHaveBeenCalledOnce();
});

it("keeps the same navigator across repeated resume events while verification is pending", async () => {
  const workspace = managedDirectory(companyId);
  const owner = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", owner);
  await saveSelectedWorkspace(owner, remote.url, workspace);
  const mounted = vi.fn();
  function Navigator() {
    useEffect(() => {
      mounted();
    }, []);
    return <span>Product screen</span>;
  }
  await act(async () =>
    root.render(
      <AccountsGate>
        <Navigator />
      </AccountsGate>,
    ),
  );
  let finish: ((entries: Awaited<ReturnType<typeof accountServers>>) => void) | undefined;
  vi.mocked(accountServers).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  for (let resume = 0; resume < 2; resume++) {
    await act(async () => {
      for (const listener of state.appListeners) listener("background");
    });
    await act(async () => {
      for (const listener of state.appListeners) listener("active");
    });
    expect(host.textContent).toContain("Product screen");
    expect(mounted).toHaveBeenCalledOnce();
  }
  await act(async () => finish!([{ ...remote, workspace }]));
  expect(host.textContent).toContain("Product screen");
});

it("retires the old navigator without selecting a changed binding learned from the fresh catalog", async () => {
  const workspace = managedDirectory(companyId);
  const owner = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", owner);
  await saveSelectedWorkspace(owner, remote.url, workspace);
  await render();
  vi.mocked(selectInstallationTransport).mockClear();
  const server = state.catalog!.organizations.find((row) => row.id === companyId)!.servers[0]!;
  server.bindingVersion = 3;
  vi.mocked(accountServers).mockResolvedValue([
    { ...remote, workspace: { ...workspace, bindingVersion: 3 } },
  ]);
  await act(async () => {
    for (const listener of state.appListeners) listener("active");
  });
  expect(host.textContent).not.toContain("Product screen");
  expect(selectInstallationTransport).not.toHaveBeenCalled();
});
async function chooseOrganization(id: string) {
  await act(async () => {
    const picker = host.querySelector('select[aria-label="Organization"]') as HTMLSelectElement;
    picker.value = id;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

it("keeps an empty default organization visible and restores the device's workspace after an explicit organization change", async () => {
  const workspace = managedDirectory();
  const owner = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", owner);
  await saveSelectedWorkspace(owner, remote.url, workspace);
  await render();
  expect(host.textContent).toContain("No servers connected");
  expect(host.textContent).not.toContain("Product screen");
  expect(saveApiBase).not.toHaveBeenCalled();
  await chooseOrganization(companyId);
  expect(host.textContent).toContain("Product screen");
  expect(await selectedWorkspace(owner, remote.url)).toEqual(workspace);
  expect(setDefaultAccountOrganization).not.toHaveBeenCalled();
});

it("uses an explicit workspace link before the central organization default", async () => {
  const workspace = managedDirectory();
  const link = `orkbot://workspace?organization=${companyId}&server=${installationId}&workspace=${remote.id}`;
  expect(redirectSystemPath({ path: link, initial: true })).toBe("/");
  await render();
  expect(host.textContent).toContain("Product screen");
  expect(
    await selectedWorkspace(JSON.stringify([identity.issuer, identity.subject]), remote.url),
  ).toEqual(workspace);
  expect(pendingWorkspaceConnect()).toBeNull();
});

it("never substitutes the default organization when a workspace link is inaccessible", async () => {
  managedDirectory(companyId);
  receiveServerConnect(
    `orkbot://workspace?organization=${companyId}&server=${installationId}&workspace=00000000-0000-4000-8000-000000000099`,
  );
  await render();
  expect(host.textContent).toContain("Workspace unavailable");
  expect(host.textContent).not.toContain("Product screen");
  expect(saveApiBase).not.toHaveBeenCalled();
  await click("Retry");
  expect(saveApiBase).not.toHaveBeenCalled();
});

it("saves the default organization centrally only after an explicit preference action", async () => {
  managedDirectory(null);
  await render();
  expect(saveApiBase).not.toHaveBeenCalled();
  await chooseOrganization(personalId);
  await click("Set as default organization");
  expect(setDefaultAccountOrganization).toHaveBeenCalledExactlyOnceWith(
    personalId,
    JSON.stringify([identity.issuer, identity.subject]),
  );
  expect(host.textContent).toContain("Default organization");
  expect(saveApiBase).not.toHaveBeenCalled();
});
vi.mock("./installation-transport", () => ({
  installationRevocationScope: () => state.transportScope ?? undefined,
  invalidateInstallationTransport: vi.fn(() => {
    state.transportScope = null;
  }),
  selectInstallationTransport: vi.fn(
    async (account: string, _origin: string, target?: WorkspaceTarget) => {
      state.transportScope = target ? { account, target } : null;
    },
  ),
}));
vi.mock("./selected-workspace", async (importOriginal) => ({
  ...(await importOriginal<typeof SelectedWorkspace>()),
  selectedInstallationRoutes: async () => ({}),
}));

it("reopens the managed directory without signing out or replacing the active workspace", async () => {
  const workspace = managedDirectory(companyId);
  const owner = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", owner);
  await saveSelectedWorkspace(owner, remote.url, workspace);
  const selectionCompleted = vi.fn();
  await render(selectionCompleted);
  expect(host.textContent).toContain("Product screen");
  vi.mocked(saveApiBase).mockClear();
  vi.mocked(clearProductAccountSession).mockClear();
  await click("Pick workspace");
  expect(host.querySelector('[data-testid="workspace-product"]')?.getAttribute("aria-hidden")).toBe(
    "true",
  );
  expect(host.textContent).toContain("Company workspace");
  expect(saveApiBase).not.toHaveBeenCalled();
  expect(clearProductAccountSession).not.toHaveBeenCalled();
  await act(async () => {
    for (const listener of state.appListeners) listener("active");
  });
  expect(host.querySelector('[data-testid="workspace-product"]')?.getAttribute("aria-hidden")).toBe(
    "true",
  );
  await click("Cancel");
  expect(host.textContent).toContain("Product screen");
  expect(saveApiBase).not.toHaveBeenCalled();
  expect(signOutAccounts).not.toHaveBeenCalled();
  expect(await selectedWorkspace(owner, remote.url)).toEqual(workspace);
  expect(selectionCompleted).not.toHaveBeenCalled();
});

it("switches a managed workspace through the existing scoped selection and saves device history", async () => {
  const workspace = managedDirectory(companyId);
  const secondId = "00000000-0000-4000-8000-000000000098";
  state.catalog!.organizations[1]!.servers[0]!.workspaces.push({
    id: secondId,
    name: "Second workspace",
    state: "ready",
    canOpen: true,
    role: "member",
  });
  vi.mocked(accountServers).mockResolvedValue([
    { ...remote, name: "Company workspace", workspace },
    {
      ...remote,
      id: secondId,
      name: "Second workspace",
      workspace: { ...workspace, workspaceId: secondId },
    },
  ]);
  const owner = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", owner);
  await saveSelectedWorkspace(owner, remote.url, workspace);
  const selectionCompleted = vi.fn();
  await render(selectionCompleted);
  expect(selectionCompleted).not.toHaveBeenCalled();
  vi.mocked(clearProductAccountSession).mockClear();
  await click("Pick workspace");
  await click("Second workspace");
  expect(host.textContent).toContain("Product screen");
  expect(await selectedWorkspace(owner, remote.url)).toEqual({
    ...workspace,
    workspaceId: secondId,
  });
  expect(clearProductAccountSession).toHaveBeenCalledOnce();
  expect(signOutAccounts).not.toHaveBeenCalled();
  expect(setDefaultAccountOrganization).not.toHaveBeenCalled();
  expect(selectionCompleted).toHaveBeenCalledOnce();
});

it("lists servers instead of workspaces when choosing a server and restores workspaces inside the server picker", async () => {
  const workspace = managedDirectory(null);
  const secondId = "00000000-0000-4000-8000-000000000098";
  state.catalog!.organizations[1]!.servers[0]!.workspaces.push({
    id: secondId,
    name: "Second workspace",
    state: "ready",
    canOpen: true,
    role: "member",
  });
  vi.mocked(accountServers).mockResolvedValue([
    { ...remote, name: "Company workspace", workspace },
    {
      ...remote,
      id: secondId,
      name: "Second workspace",
      workspace: { ...workspace, workspaceId: secondId },
    },
  ]);
  await render();
  await chooseOrganization(companyId);
  expect(host.textContent).toContain("Company server");
  expect(host.textContent).not.toContain("Company workspace");
  expect(host.textContent).not.toContain("Second workspace");
  await click("Company server");
  expect(host.textContent).toContain("Product screen");
  await click("Pick workspace");
  expect(host.textContent).toContain("Company workspace");
  expect(host.textContent).toContain("Second workspace");
});

it("lets the current session cancel an explicit picker during an Accounts outage without selecting another organization", async () => {
  const workspace = managedDirectory(companyId);
  const owner = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", owner);
  await saveSelectedWorkspace(owner, remote.url, workspace);
  await render();
  await click("Pick workspace");
  vi.mocked(accountsIdentity).mockRejectedValueOnce(new AccountsUnavailable());
  vi.mocked(saveApiBase).mockClear();
  await act(async () => {
    for (const listener of state.appListeners) listener("active");
  });
  expect(host.textContent).toContain("Could not reach Accounts");
  expect(host.textContent).toContain("Cancel");
  expect(host.querySelector('[data-testid="workspace-product"]')?.getAttribute("aria-hidden")).toBe(
    "true",
  );
  await click("Cancel");
  expect(host.textContent).toContain("Product screen");
  expect(saveApiBase).not.toHaveBeenCalled();
});

it("preserves the account modal and its thread draft, file and active work when the picker is cancelled", async () => {
  const workspace = managedDirectory(companyId);
  const owner = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", owner);
  await saveSelectedWorkspace(owner, remote.url, workspace);
  const mounted = vi.fn();
  const retired = vi.fn();
  let dismissAccount = () => {};
  function Navigator() {
    const [route, setRoute] = useState("inbox");
    const [prepared, setPrepared] = useState(false);
    dismissAccount = () => setRoute("thread");
    useEffect(() => {
      mounted();
      return retired;
    }, []);
    return (
      <section data-current-route={route}>
        {route === "inbox" ? (
          <button type="button" onClick={() => setRoute("thread")}>
            Open thread A
          </button>
        ) : (
          <>
            <span>Thread A</span>
            <button type="button" onClick={() => setPrepared(true)}>
              Prepare draft, file and work
            </button>
            {prepared ? <span>Draft A - file-A.png - Running A</span> : null}
            {route === "account" ? (
              <section role="dialog" aria-label="Account modal">
                <PickerControl inScreen />
                <button type="button" onClick={() => setRoute("thread")}>
                  Close account
                </button>
              </section>
            ) : (
              <button type="button" onClick={() => setRoute("account")}>
                Open account modal
              </button>
            )}
          </>
        )}
      </section>
    );
  }
  await act(async () =>
    root.render(
      <AccountsGate>
        <Navigator />
      </AccountsGate>,
    ),
  );
  await click("Open thread A");
  await click("Prepare draft, file and work");
  await click("Open account modal");
  await click("Pick workspace");
  vi.mocked(selectInstallationTransport).mockClear();
  const retained = host.querySelector('[data-testid="workspace-product"]');
  expect(retained?.getAttribute("aria-hidden")).toBe("false");
  expect(retained?.getAttribute("data-pointer-events")).toBe("auto");
  expect(host.querySelector('[aria-label="Account modal"]')?.textContent).toContain("Cancel");
  expect(retired).not.toHaveBeenCalled();
  vi.mocked(accountsIdentity).mockRejectedValueOnce(new AccountsUnavailable());
  await act(async () => {
    for (const listener of state.appListeners) listener("active");
  });
  expect(retired).not.toHaveBeenCalled();
  await click("Cancel");
  expect(selectInstallationTransport).not.toHaveBeenCalled();
  expect(host.querySelector('[aria-label="Account modal"]')).not.toBeNull();
  expect(host.textContent).toContain("Draft A - file-A.png - Running A");
  await click("Close account");
  expect(host.querySelector('[data-current-route="thread"]')).not.toBeNull();
  expect(host.textContent).toContain("Draft A - file-A.png - Running A");
  expect(mounted).toHaveBeenCalledTimes(1);
  expect(retired).not.toHaveBeenCalled();
  await click("Open account modal");
  await click("Pick workspace");
  await act(async () => dismissAccount());
  expect(host.textContent).not.toContain("Cancel");
  expect(host.querySelector('[data-current-route="thread"]')).not.toBeNull();
  expect(host.textContent).toContain("Draft A - file-A.png - Running A");
  expect(selectInstallationTransport).not.toHaveBeenCalled();
  expect(mounted).toHaveBeenCalledOnce();
  expect(retired).not.toHaveBeenCalled();
});

async function trackedPicker() {
  const workspace = managedDirectory(companyId);
  const secondId = "00000000-0000-4000-8000-000000000098";
  state.catalog!.organizations[1]!.servers[0]!.workspaces.push({
    id: secondId,
    name: "Second workspace",
    state: "ready",
    canOpen: true,
    role: "member",
  });
  vi.mocked(accountServers).mockResolvedValue([
    { ...remote, name: "Company workspace", workspace },
    {
      ...remote,
      id: secondId,
      name: "Second workspace",
      workspace: { ...workspace, workspaceId: secondId },
    },
  ]);
  const owner = JSON.stringify([identity.issuer, identity.subject]);
  state.storage.set("orkbot.accounts.product-owner", owner);
  await saveSelectedWorkspace(owner, remote.url, workspace);
  const retired = vi.fn();
  const received = vi.fn();
  const subscriptions: { signal: AbortSignal; emit(): void }[] = [];
  function Product() {
    const [privateData, setPrivateData] = useState(false);
    useEffect(() => {
      const controller = new AbortController();
      subscriptions.push({
        signal: controller.signal,
        emit: () => {
          if (!controller.signal.aborted) received();
        },
      });
      return () => {
        controller.abort();
        retired();
      };
    }, []);
    return (
      <section>
        <PickerControl />
        <button type="button" onClick={() => setPrivateData(true)}>
          Prepare private A
        </button>
        {privateData ? <span>Private A draft, file and running state</span> : null}
      </section>
    );
  }
  const renderProduct = () =>
    act(async () =>
      root.render(
        <AccountsGate>
          <Product />
        </AccountsGate>,
      ),
    );
  await renderProduct();
  await click("Prepare private A");
  await click("Pick workspace");
  return { workspace, secondId, retired, received, subscriptions, renderProduct };
}

it.each(["account", "session", "target", "workspace-link"])(
  "retires a retained navigator and rejects a stale screen dismiss after a newer %s",
  async (change) => {
    const tracked = await trackedPicker();
    const staleDismiss = state.closePickerScreen!;
    expect(staleDismiss).toBeTypeOf("function");
    if (change === "account") {
      vi.mocked(accountsIdentity).mockResolvedValue({ ...identity, subject: "another-account" });
      await act(async () => {
        state.version++;
        for (const listener of state.listeners) listener();
      });
    } else if (change === "session") {
      await act(async () => {
        vi.mocked(currentSessionGeneration).mockReturnValue(2);
        for (const listener of state.sessionListeners) listener();
      });
    } else if (change === "target") {
      state.transportScope = {
        account: JSON.stringify([identity.issuer, identity.subject]),
        target: { ...tracked.workspace, workspaceId: tracked.secondId },
      };
      await tracked.renderProduct();
    } else {
      await act(async () => {
        receiveServerConnect(
          `orkbot://workspace?organization=${companyId}&server=${installationId}&workspace=${tracked.secondId}`,
        );
      });
    }
    expect(tracked.retired).toHaveBeenCalled();
    expect(tracked.subscriptions[0]!.signal.aborted).toBe(true);
    expect(host.textContent).not.toContain("Private A draft");
    const selections = vi.mocked(selectInstallationTransport).mock.calls.length;
    await act(async () => staleDismiss());
    expect(vi.mocked(selectInstallationTransport).mock.calls).toHaveLength(selections);
    tracked.subscriptions[0]!.emit();
    expect(tracked.received).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("Private A draft");
  },
);

it("unmounts and aborts the old subscription before selecting the B transport", async () => {
  const tracked = await trackedPicker();
  const observations: boolean[] = [];
  const select = vi.mocked(selectInstallationTransport).getMockImplementation()!;
  vi.mocked(selectInstallationTransport).mockImplementationOnce(async (...args) => {
    observations.push(tracked.subscriptions[0]!.signal.aborted);
    await select(...args);
  });
  await click("Second workspace");
  expect(observations).toEqual([true]);
  expect(tracked.retired).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain("Private A draft");
  tracked.subscriptions[0]!.emit();
  expect(tracked.received).not.toHaveBeenCalled();
});

it("does not complete a pending old-account selection after an account change", async () => {
  const tracked = await trackedPicker();
  let release!: (value: typeof identity) => void;
  vi.mocked(accountsIdentity).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await click("Second workspace");
  vi.mocked(selectInstallationTransport).mockClear();
  vi.mocked(accountsIdentity).mockResolvedValue({ ...identity, subject: "another-account" });
  await act(async () => {
    state.version++;
    for (const listener of state.listeners) listener();
    release(identity);
  });
  expect(tracked.subscriptions[0]!.signal.aborted).toBe(true);
  expect(
    vi
      .mocked(selectInstallationTransport)
      .mock.calls.some((args) => args[2]?.workspaceId === tracked.secondId),
  ).toBe(false);
  expect(host.textContent).not.toContain("Private A draft");
});

it("fences concurrent selection and account-refresh authorization before replacing credentials", async () => {
  const tracked = await trackedPicker();
  let finishSelection!: (value: typeof identity) => void;
  let finishRefresh!: (value: null) => void;
  vi.mocked(accountsIdentity)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSelection = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRefresh = resolve;
        }),
    );
  await click("Second workspace");
  await act(async () => {
    state.version++;
    for (const listener of state.listeners) listener();
  });
  expect(finishSelection).toBeTypeOf("function");
  expect(finishRefresh).toBeTypeOf("function");
  const credentialChanges: boolean[] = [];
  vi.mocked(clearProductAccountSession).mockImplementationOnce(async () => {
    credentialChanges.push(tracked.subscriptions[0]!.signal.aborted);
  });
  vi.mocked(selectInstallationTransport).mockClear();
  await act(async () => {
    finishSelection(identity);
    finishRefresh(null);
  });
  expect(credentialChanges).toEqual([true]);
  expect(tracked.retired).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("Get started");
  expect(host.textContent).not.toContain("Private A draft");
  expect(selectInstallationTransport).not.toHaveBeenCalled();
  tracked.subscriptions[0]!.emit();
  expect(tracked.received).not.toHaveBeenCalled();
});

it("keeps the same live subscription when browsing the picker is cancelled", async () => {
  const tracked = await trackedPicker();
  vi.mocked(selectInstallationTransport).mockClear();
  await click("Cancel");
  expect(tracked.subscriptions).toHaveLength(1);
  expect(tracked.subscriptions[0]!.signal.aborted).toBe(false);
  tracked.subscriptions[0]!.emit();
  expect(tracked.received).toHaveBeenCalledOnce();
  expect(tracked.retired).not.toHaveBeenCalled();
  expect(selectInstallationTransport).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Private A draft, file and running state");
});

it("retires a known signed-out picker before deferred credential cleanup and cannot dismiss back into it", async () => {
  const tracked = await trackedPicker();
  const staleDismiss = state.closePickerScreen!;
  let finish!: () => void;
  vi.mocked(clearProductAccountSession).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  vi.mocked(accountsIdentity).mockResolvedValue(null);
  await act(async () => {
    for (const listener of state.appListeners) listener("active");
  });
  expect(finish).toBeTypeOf("function");
  expect(tracked.subscriptions[0]!.signal.aborted).toBe(true);
  expect(host.textContent).not.toContain("Private A draft");
  const selections = vi.mocked(selectInstallationTransport).mock.calls.length;
  await act(async () => staleDismiss());
  expect(vi.mocked(selectInstallationTransport).mock.calls).toHaveLength(selections);
  expect(continueWithPersonalServer).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(host.textContent).toContain("Get started");
  expect(host.textContent).not.toContain("Private A draft");
});
