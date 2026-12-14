// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { createAvatar } from "@orkbot/avatar";
import type {
  IdentityCatalog,
  ServerPairing,
  ServerPairingState,
  WorkspaceTarget,
} from "@orkbot/contracts";
import {
  catalogWorkspace,
  createServerConnectLink,
  identityCatalogSchema,
  initialCatalogOrganization,
  parseServerConnectLink,
  SERVER_INSTALL_COMMAND,
  SERVER_PAIRING_ALPHABET,
  SERVER_PAIRING_LIFETIME_SECONDS,
  WorkspaceTargetSchema,
} from "@orkbot/contracts";
import { logoAvatarTraits, seededLogoAvatarColor } from "@orkbot/core/logo-avatar-traits";
import { createPersonalOrkId, isPersonalOrkId } from "@orkbot/core/personal-ork";
import { DE_MESSAGES } from "./locales/de.js";
import { ES_MESSAGES } from "./locales/es.js";
import { FR_MESSAGES } from "./locales/fr.js";
import { HE_MESSAGES } from "./locales/he.js";
import { HI_MESSAGES } from "./locales/hi.js";
import { JA_MESSAGES } from "./locales/ja.js";
import { KO_MESSAGES } from "./locales/ko.js";
import { NL_MESSAGES } from "./locales/nl.js";
import { PL_MESSAGES } from "./locales/pl.js";
import { PT_BR_MESSAGES } from "./locales/pt-BR.js";
import { RU_MESSAGES } from "./locales/ru.js";
import { TR_MESSAGES } from "./locales/tr.js";
import { ZH_CN_MESSAGES } from "./locales/zh-CN.js";
import { ZH_TW_MESSAGES } from "./locales/zh-TW.js";
import { desktopWorkspaceRoute, renderWorkspacePicker } from "./workspace-picker.js";

const SETUP_LOCALE_CATALOGS: Record<string, Record<string, string>> = {
  en: {},
  de: DE_MESSAGES,
  es: ES_MESSAGES,
  fr: FR_MESSAGES,
  he: HE_MESSAGES,
  hi: HI_MESSAGES,
  ja: JA_MESSAGES,
  ko: KO_MESSAGES,
  nl: NL_MESSAGES,
  pl: PL_MESSAGES,
  "pt-BR": PT_BR_MESSAGES,
  ru: RU_MESSAGES,
  tr: TR_MESSAGES,
  "zh-CN": ZH_CN_MESSAGES,
  "zh-TW": ZH_TW_MESSAGES,
};

const LEGACY_LOCALE_PRIMARY: Record<string, string> = {
  iw: "he",
  in: "id",
  ji: "yi",
};

function resolveSetupLocale(candidates: readonly string[]): string {
  for (const raw of candidates) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const parts = raw.trim().replace(/_/g, "-").split("-").filter(Boolean);
    const first = parts[0]?.toLowerCase();
    if (!first) continue;
    const primary = LEGACY_LOCALE_PRIMARY[first] ?? first;
    if (primary === "zh") {
      const upperParts = parts.slice(1).map((p) => p.toLowerCase());
      const traditional =
        upperParts.includes("hant") ||
        upperParts.includes("tw") ||
        upperParts.includes("hk") ||
        upperParts.includes("mo");
      return traditional ? "zh-TW" : "zh-CN";
    }
    if (primary === "pt") return "pt-BR";
    const exact = primary in SETUP_LOCALE_CATALOGS ? primary : undefined;
    if (exact) return exact;
  }
  return "en";
}

type WorkspaceLink = Pick<WorkspaceTarget, "organizationId" | "serverId" | "workspaceId">;
const workspaceLinkSchema = WorkspaceTargetSchema.pick({
  organizationId: true,
  serverId: true,
  workspaceId: true,
});

type Account = { userinfo: { name?: string; email?: string; ork_avatar?: string } };
type Server = { id: string; url: string; kind: "local" | "selfhosted"; isDefault?: boolean };
type Workspace = { id: string; name: string; url: string };
type StackState = { phase: string; message: string | null; output: string[] };
type Startup = {
  phase: "checking" | "opening" | "idle" | "failed";
  serverId?: string;
  kind?: Server["kind"];
  workspace?: boolean;
  message?: string;
};
type Screen =
  | "checking"
  | "welcome"
  | "accounts"
  | "servers"
  | "create-organization"
  | "selfhost"
  | "local"
  | "opening";
type Operation =
  | "session"
  | "signin"
  | "directory"
  | "create-organization"
  | "pair"
  | "approve"
  | "connect"
  | "local"
  | "logout";

export interface SetupTransport {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(event: string, callback: (event: { payload: T }) => void): Promise<() => void>;
}

/** The bundled setup document owns presentation; native commands own every privileged effect. */
export function mountSetup(doc: Document, transport: SetupTransport) {
  const win = doc.defaultView;
  if (!win) throw new Error("Setup window unavailable");
  const cleanups: (() => void)[] = [];
  const syncTheme = (matchesLight: boolean) => {
    doc.documentElement.dataset.theme = matchesLight ? "light" : "dark";
  };
  const lightMedia =
    typeof win.matchMedia === "function" ? win.matchMedia("(prefers-color-scheme: light)") : null;
  if (lightMedia) {
    syncTheme(lightMedia.matches);
    const onThemeChange = (event: MediaQueryListEvent) => syncTheme(event.matches);
    lightMedia.addEventListener("change", onThemeChange);
    cleanups.push(() => lightMedia.removeEventListener("change", onThemeChange));
  }
  const browserLocales = () => [
    ...(typeof win.navigator.language === "string" ? [win.navigator.language] : []),
    ...(Array.isArray(win.navigator.languages) ? win.navigator.languages : []),
  ];
  let activeLocale = resolveSetupLocale(browserLocales());
  let activeCatalog = SETUP_LOCALE_CATALOGS[activeLocale] ?? {};
  const t = (text: string) => activeCatalog[text] ?? text;
  const applyLocale = (preferred: readonly string[]) => {
    activeLocale = resolveSetupLocale(preferred);
    activeCatalog = SETUP_LOCALE_CATALOGS[activeLocale] ?? {};
    doc.documentElement.lang = activeLocale;
    doc.documentElement.dir = activeLocale === "he" ? "rtl" : "ltr";
    for (const node of doc.querySelectorAll<HTMLElement>("[data-copy]")) {
      node.textContent = t(node.dataset.copy ?? "");
    }
    for (const node of doc.querySelectorAll<HTMLElement>("[aria-label]")) {
      node.dataset.ariaLabelKey ??= node.getAttribute("aria-label") ?? "";
      node.setAttribute("aria-label", t(node.dataset.ariaLabelKey));
    }
  };
  const element = <T extends HTMLElement>(id: string): T => {
    const found = doc.getElementById(id);
    if (!found) throw new Error(`Setup element missing: ${id}`);
    return found as T;
  };
  const shell = doc.querySelector<HTMLElement>(".shell");
  if (!shell) throw new Error("Setup shell missing");
  const input = element<HTMLInputElement>("server-url");
  const organizationName = element<HTMLInputElement>("organization-name");
  const status = element("status");
  const output = element("output");
  const details = element<HTMLDetailsElement>("details");
  const servers = element("servers");
  const workspaces = element("workspaces");
  const command = element<HTMLTextAreaElement>("install-command");
  const steps = [...doc.querySelectorAll<HTMLElement>("[data-step]")];
  const phases = [...doc.querySelectorAll<HTMLElement>("[data-phase]")];
  let account: Account | null = null;
  let accountEpoch = 0;
  let pendingServer: string | null = null;
  let pendingWorkspace: WorkspaceLink | null = null;
  let pendingInitialization = false;
  let pairingRequest: string | null = null;
  let pairing: ServerPairing | null = null;
  let pairingOrigin: string | null = null;
  let approvedPairingOrigin: string | null = null;
  let pairingVersion = 0;
  let pairingDeadline = 0;
  let pairingPoll: number | undefined;
  let pairingExpiry: number | undefined;
  let screen: Screen = "checking";
  let directoryStage: "organization" | "servers" | "location" = "organization";
  let waitingServerIds: Set<string> | null = null;
  let waitingWorkspaceIds: Set<string> | null = null;
  let operation: Operation | null = null;
  let browserSignIn = false;
  let generation = 0;
  let disposed = false;
  let startup: Startup = { phase: "checking" };
  let failedServer: {
    id: string;
    local: boolean;
    command: "connect_saved_server" | "connect_workspace";
  } | null = null;
  let organizationCount: number | null = null;
  let workspaceSnapshot = "";
  let workspaceCatalog: IdentityCatalog | null = null;
  let workspaceEntries: Workspace[] = [];
  let selectedOrganizationId: string | null | undefined;
  let workspaceProbeGeneration = 0;
  let activeWorkspaceProbe: { version: number; snapshot: string } | undefined;
  let directoryOwner: Account | null = null;
  let directoryPolling = false;
  let directorySnapshot = "";
  const current = (version: number) => !disposed && generation === version;
  const selectedOrganization = () =>
    workspaceCatalog?.organizations.find((row) => row.id === selectedOrganizationId);

  applyLocale(browserLocales());
  const welcomeOrk = createPersonalOrkId();
  function renderOrk(seed: string) {
    const identity = isPersonalOrkId(seed) ? seed : welcomeOrk;
    const color = seededLogoAvatarColor(identity);
    // Only generator output reaches this sink; account strings are validated cosmetic seeds.
    element("hero").innerHTML = createAvatar({
      ...logoAvatarTraits(identity, color).appearance,
      color,
      background: "transparent",
      animate: false,
    }).svg;
  }
  renderOrk(welcomeOrk);

  function clearPairing() {
    const requestId = pairingRequest;
    pairingRequest = null;
    pairing = null;
    pairingOrigin = null;
    approvedPairingOrigin = null;
    element("pairing-origin").textContent = "";
    element("pairing-approval").hidden = true;
    element("approve-pairing").hidden = false;
    pairingVersion++;
    pairingDeadline = 0;
    win?.clearTimeout(pairingPoll);
    win?.clearTimeout(pairingExpiry);
    element<HTMLInputElement>("pairing-code").value = "";
    element("pairing").hidden = true;
    element("pairing-expires").textContent = "";
    element("copy-pairing").textContent = t("Copy");
    if (requestId)
      void transport.invoke("cancel_server_pairing", { requestId }).catch(() => undefined);
  }

  function controls() {
    for (const button of doc.querySelectorAll<HTMLButtonElement>("button")) {
      button.disabled = operation !== null || button.dataset.unavailable === "true";
    }
    element<HTMLButtonElement>("sign-out").disabled = operation === "logout";
    element<HTMLButtonElement>("cancel-sign-in").disabled = operation === "logout";
    element<HTMLButtonElement>("back").disabled =
      screen !== "local" &&
      (startup.phase === "opening" ||
        (operation !== null &&
          operation !== "directory" &&
          operation !== "pair" &&
          operation !== "approve"));
    element("account-menu").hidden = !account;
    element("sign-out").hidden = !account;
    element("back").hidden =
      !["accounts", "create-organization", "selfhost", "local"].includes(screen) &&
      !(
        screen === "servers" &&
        (directoryStage === "location" || (directoryStage === "servers" && !!organizationCount))
      );
    element("organization-next").hidden =
      screen !== "servers" || directoryStage !== "organization" || !organizationCount;
    const organization = selectedOrganization();
    element<HTMLButtonElement>("organization-next").disabled = operation !== null || !organization;
    element("new-organization").hidden =
      !account ||
      screen !== "servers" ||
      (directoryStage !== "organization" &&
        !(directoryStage === "servers" && organizationCount === 0));
    organizationName.disabled = operation !== null;
    const choosingCatalogServer = directoryStage === "servers" && !!organizationCount;
    const emptyOrganization =
      organization && !organization.servers.some((server) => server.state !== "disconnected");
    const canInstall = choosingCatalogServer && emptyOrganization && organization.role === "admin";
    element("add-server").hidden = directoryStage !== "servers" || choosingCatalogServer;
    element("saved-servers").hidden = directoryStage !== "servers" || choosingCatalogServer;
    element("server-choices").hidden = directoryStage !== "location" && !canInstall;
    element("workspaces-section").hidden = !organizationCount || directoryStage === "location";
    element("workspaces-error").hidden =
      organizationCount !== null || directoryStage === "location";
    for (const node of workspaces.querySelectorAll<HTMLElement>("[data-directory-group]"))
      node.hidden = node.dataset.directoryGroup !== directoryStage;
    element("directory-title").textContent = t(
      directoryStage === "organization"
        ? "Choose organization"
        : directoryStage === "servers" && !canInstall
          ? "Choose server"
          : "Where will Ork live?",
    );
    element("directory-description").textContent = t(
      directoryStage === "organization"
        ? "Choose an organization to continue."
        : directoryStage === "servers"
          ? choosingCatalogServer
            ? emptyOrganization
              ? ""
              : "Choose a server to continue."
            : "Choose a server or add a new one."
          : "Choose where to run Ork.",
    );
    shell!.dataset.directoryStage = directoryStage;
    element("browser-hint").hidden = !browserSignIn;
    element("cancel-sign-in").hidden = operation !== "signin";
    element("sign-in").hidden = operation === "signin";
    element("retry-local").hidden =
      screen !== "local" || operation !== null || startup.phase === "opening";
    element("retry-server").hidden =
      screen !== "servers" || directoryStage !== "servers" || !failedServer;
    input.disabled = operation !== null;
    element("setup").hidden = !pendingInitialization;
    element("installation").hidden = pendingInitialization || !!pairingRequest;
    element("legacy-target").hidden = !pendingInitialization;
    input.readOnly = pendingInitialization;
    input.required = pendingInitialization;
    element("connect").textContent = t(pendingInitialization ? "Continue" : "New pairing key");
    element<HTMLButtonElement>("cancel-pairing").disabled = operation === "logout";
    element("approve-pairing").hidden = approvedPairingOrigin !== null;
    shell?.setAttribute("aria-busy", String(operation !== null || startup.phase === "opening"));
  }

  function show(next: Screen, focus = true) {
    if (screen !== next) {
      clearPairing();
      status.textContent = "";
      delete status.dataset.error;
      output.textContent = "";
      details.hidden = true;
      details.open = false;
    }
    screen = next;
    if (shell) shell.dataset.screen = next;
    for (const step of steps) step.hidden = step.dataset.step !== next;
    controls();
    if (focus && !doc.hidden) {
      const heading = steps.find((step) => !step.hidden)?.querySelector("h1");
      heading?.setAttribute("tabindex", "-1");
      heading?.focus({ preventScroll: true });
    }
  }

  function errorMessage(error: unknown) {
    status.textContent = t(
      typeof error === "string" ? error : "Could not complete that request. Try again.",
    );
    status.dataset.error = "true";
    if (screen === "local") {
      const failedPhase = phases.find((phase) => phase.dataset.state === "current") ?? phases[0];
      if (failedPhase) {
        failedPhase.dataset.state = "error";
        failedPhase.removeAttribute("aria-current");
      }
    }
  }

  async function run(
    kind: Operation,
    action: (version: number) => Promise<unknown>,
    failed: Screen,
  ) {
    if (operation || disposed) return;
    const version = ++generation;
    operation = kind;
    status.textContent = "";
    delete status.dataset.error;
    controls();
    try {
      await action(version);
    } catch (error) {
      if (current(version)) {
        show(account && (kind === "session" || kind === "signin") ? "servers" : failed);
        errorMessage(error);
      }
    } finally {
      if (current(version)) {
        if (kind === "signin") browserSignIn = false;
        operation = null;
        if (pendingServer && account) showPendingServer();
        controls();
      }
    }
  }

  function receivePendingWorkspace(value: unknown) {
    const parsed = workspaceLinkSchema.safeParse(value);
    if (!parsed.success || disposed) return;
    pendingWorkspace = parsed.data;
    failedServer = null;
    pendingServer = null;
    pendingInitialization = false;
    startup = { phase: "idle" };
    if (account) {
      generation++;
      operation = null;
      void run("directory", (version) => openPendingWorkspace(version), "servers");
    }
  }

  async function clearPendingWorkspace() {
    const pending = pendingWorkspace;
    if (!pending) return;
    pendingWorkspace = null;
    await transport.invoke("clear_workspace_link", { target: pending });
  }

  async function openPendingWorkspace(version: number) {
    const pending = pendingWorkspace;
    const owner = account;
    if (!pending || !owner) return;
    selectedOrganizationId = pending.organizationId;
    await loadServers(version);
    if (!current(version) || account !== owner || pendingWorkspace !== pending) return;
    const choice = workspaceCatalog && catalogWorkspace(workspaceCatalog, pending);
    if (!choice || !desktopWorkspaceRoute(choice.server.routes)) throw "Workspace unavailable";
    await openServer(version, "connect_workspace", { id: pending.workspaceId, link: pending });
    if (current(version) && pendingWorkspace === pending) pendingWorkspace = null;
  }

  function receivePendingServer(value: unknown) {
    const payload =
      typeof value === "object" && value !== null
        ? (value as { origin?: unknown; initialize?: unknown })
        : { origin: value };
    if (typeof payload.origin !== "string") return;
    try {
      const origin = parseServerConnectLink(createServerConnectLink(payload.origin));
      if (!origin) return;
      clearPairing();
      pendingWorkspace = null;
      pendingServer = origin;
      pendingInitialization = payload.initialize === true;
      if (account && !operation) showPendingServer();
    } catch {
      // Ignore malformed native events without changing the selected server.
    }
  }

  function discardPendingServer() {
    const address = pendingServer;
    pendingServer = null;
    pendingInitialization = false;
    if (address)
      void transport.invoke("clear_server_link", { rawUrl: address }).catch(errorMessage);
  }

  function showPendingServer() {
    if (!pendingServer || !account) return;
    // Personal server links are disabled while workspaces own remote connections.
    discardPendingServer();
    show("servers");
    if (operation) {
      const version = generation;
      void loadServers(version).catch((error) => {
        if (current(version)) errorMessage(error);
      });
    } else void run("directory", loadServers, "servers");
    /*
    input.value = pendingServer;
    startup = { phase: "idle" };
    show("selfhost");
    if (pendingInitialization || operation) return;
    const origin = pendingServer;
    const owner = account;
    const linkVersion = pairingVersion;
    let unknown = false;
    let lookupVersion = 0;
    void run(
      "directory",
      async (version) => {
        lookupVersion = version;
        const active = () =>
          current(version) &&
          account === owner &&
          pendingServer === origin &&
          !pendingInitialization &&
          pairingVersion === linkVersion;
        try {
          const entries = await loadServers(version);
          if (!active()) return;
          const saved = entries.find((entry) => entry.url === origin);
          if (saved) {
            discardPendingServer();
            await openServer(
              version,
              "connect_saved_server",
              { id: saved.id },
              saved.kind === "local",
            );
          } else {
            const required = await transport.invoke<boolean>("server_initialization_required", {
              rawUrl: origin,
            });
            if (!active()) return;
            if (typeof required !== "boolean") throw "Could not complete that request. Try again.";
            discardPendingServer();
            if (required) unknown = true;
            else await openServer(version, "connect_server", { rawUrl: origin });
          }
        } catch (error) {
          if (active()) discardPendingServer();
          throw error;
        }
      },
      "selfhost",
    ).then(() => {
      if (
        unknown &&
        current(lookupVersion) &&
        account === owner &&
        pairingVersion === linkVersion &&
        !pendingServer &&
        !operation
      )
        void _createPairing();
    });
    */
  }

  async function loadWorkspaces(
    version: number,
    owner: Account | null,
    refreshStatus = false,
    stillVisible: () => boolean = () => true,
  ) {
    const active = () => current(version) && account === owner && stillVisible();
    let timeout: number | undefined;
    try {
      const raw = await Promise.race([
        transport.invoke<IdentityCatalog>("workspace_catalog"),
        new Promise<never>((_, reject) => {
          timeout = win?.setTimeout(() => reject(new Error("Workspace directory timed out")), 4000);
        }),
      ]);
      if (!active()) return;
      const catalog = identityCatalogSchema.parse(raw);
      const hadOrganizations = !!organizationCount;
      const previousOrganization = selectedOrganization();
      if (
        directoryStage === "organization" &&
        workspaces.querySelector('.organization-trigger[aria-expanded="true"]')
      )
        return;
      workspaceCatalog = catalog;
      if (selectedOrganizationId == null)
        selectedOrganizationId = initialCatalogOrganization(catalog)?.id ?? null;
      organizationCount = catalog.organizations.length;
      if (organizationCount === 0 && directoryStage === "organization") directoryStage = "servers";
      if (
        organizationCount &&
        directoryStage === "servers" &&
        (!hadOrganizations || (previousOrganization && !selectedOrganization()))
      )
        directoryStage = "organization";
      element("workspaces-error").hidden = true;
      element("workspaces-section").hidden = catalog.organizations.length === 0;
      const snapshot = JSON.stringify([catalog, selectedOrganizationId]);
      if (snapshot === workspaceSnapshot) {
        if (refreshStatus) checkWorkspaces(workspaceEntries, version, owner, snapshot);
        return;
      }
      workspaceSnapshot = snapshot;
      renderWorkspaces(version, owner);
    } catch {
      if (!active() || workspaceCatalog) return;
      workspaceProbeGeneration++;
      organizationCount = null;
      workspaceSnapshot = "";
      workspaceEntries = [];
      workspaces.replaceChildren();
      element("workspaces-section").hidden = true;
      element("workspaces-error").hidden = false;
      if (directoryStage === "organization") directoryStage = "servers";
      controls();
    } finally {
      win?.clearTimeout(timeout);
    }
  }

  function renderWorkspaces(version: number, owner: Account | null) {
    if (!workspaceCatalog || !current(version) || account !== owner) return;
    const epoch = accountEpoch;
    const snapshot = workspaceSnapshot;
    const active = () =>
      !disposed && accountEpoch === epoch && account === owner && workspaceSnapshot === snapshot;
    const pickerFocused = doc.activeElement?.classList.contains("organization-trigger");
    const valid = renderWorkspacePicker({
      document: doc,
      container: workspaces,
      catalog: workspaceCatalog,
      organizationId: selectedOrganizationId ?? null,
      t,
      chooseOrganization: (id) => {
        if (!active()) return;
        void clearPendingWorkspace().catch((error) => {
          if (accountEpoch === epoch && account === owner && !disposed) errorMessage(error);
        });
        failedServer = null;
        selectedOrganizationId = id;
        workspaceSnapshot = JSON.stringify([workspaceCatalog, id]);
        renderWorkspaces(generation, owner);
      },
      setDefaultOrganization: (organizationId) => {
        if (!active()) return;
        void run(
          "directory",
          async (next) => {
            await transport.invoke("set_default_organization", { organizationId });
            if (current(next) && account === owner) await loadWorkspaces(next, owner);
          },
          "servers",
        );
      },
      open: (id) => {
        if (active()) void connect("connect_workspace", { id });
      },
    });
    workspaceEntries = valid;
    controls();
    if (pickerFocused)
      workspaces.querySelector<HTMLButtonElement>(".organization-trigger")?.focus();
    checkWorkspaces(valid, version, owner, workspaceSnapshot);
  }

  function setWorkspaceStatus(
    label: HTMLElement,
    state: "checking" | "online" | "offline" | "unknown",
  ) {
    if (label.dataset.status === state) return;
    const details = {
      checking: ["Checking", "Checking server status"],
      online: ["Online", "Server online"],
      offline: ["Offline", "Server unavailable or unreachable. Refresh or contact an admin."],
      unknown: ["Unknown", "Server status unavailable"],
    } as const;
    label.dataset.status = state;
    label.textContent = t(details[state][0]);
    label.title = t(details[state][1]);
    label.setAttribute("aria-label", t(details[state][1]));
  }

  function checkWorkspaces(
    entries: Workspace[],
    version: number,
    owner: Account | null,
    snapshot: string,
  ) {
    if (
      !entries.length ||
      (activeWorkspaceProbe?.version === version && activeWorkspaceProbe.snapshot === snapshot)
    )
      return;
    const request = { version, snapshot };
    activeWorkspaceProbe = request;
    const probe = ++workspaceProbeGeneration;
    let index = 0;
    const active = () =>
      current(version) &&
      account === owner &&
      workspaceSnapshot === snapshot &&
      workspaceProbeGeneration === probe;
    async function worker() {
      while (active() && index < entries.length) {
        const entry = entries[index++];
        if (!entry) return;
        const label = [...workspaces.querySelectorAll<HTMLElement>(".workspace-availability")].find(
          (node) => node.dataset.workspaceId === entry.id,
        );
        if (!label) continue;
        if (!label.dataset.status) setWorkspaceStatus(label, "checking");
        try {
          const online = await transport.invoke<boolean>("check_workspace", { id: entry.id });
          if (!active()) return;
          setWorkspaceStatus(
            label,
            online === true ? "online" : online === false ? "offline" : "unknown",
          );
        } catch {
          if (!active()) return;
          setWorkspaceStatus(label, "unknown");
        }
      }
    }
    void Promise.allSettled(
      Array.from({ length: Math.min(entries.length, 3) }, () => worker()),
    ).then(() => {
      if (activeWorkspaceProbe === request) activeWorkspaceProbe = undefined;
    });
  }

  async function loadServers(version: number): Promise<Server[]> {
    const owner = account;
    const request = loadWorkspaces(version, owner, true);
    const saved = transport.invoke<Server[]>("list_servers").then(
      (entries) => {
        if (current(version)) renderServers(entries);
        return entries;
      },
      (error: unknown) => ({ error }),
    );
    await request;
    if (!current(version) || organizationCount) return [];
    const entries = await saved;
    if (!current(version)) return [];
    if ("error" in entries) throw entries.error;
    return entries;
  }

  function renderServers(entries: Server[]) {
    directoryOwner = account;
    directorySnapshot = JSON.stringify(entries);
    servers.replaceChildren();
    for (const entry of entries) {
      const row = doc.createElement("div");
      row.className = "server-row";
      const open = doc.createElement("button");
      open.type = "button";
      open.className = "button button-secondary server-open";
      open.textContent = entry.kind === "local" ? t("This computer") : entry.url;
      open.addEventListener("click", () => {
        void connect("connect_saved_server", { id: entry.id }, entry.kind === "local");
      });
      const preferred = doc.createElement("button");
      preferred.type = "button";
      preferred.className = "link server-default";
      preferred.textContent = entry.isDefault ? t("Default") : t("Set as default");
      preferred.setAttribute("aria-pressed", String(!!entry.isDefault));
      preferred.setAttribute("aria-label", `${t("Default server")}: ${open.textContent}`);
      preferred.addEventListener("click", () => {
        void run(
          "directory",
          async (version) => {
            await transport.invoke("set_default_server", { id: entry.isDefault ? null : entry.id });
            if (current(version)) await loadServers(version);
          },
          "selfhost",
        );
      });
      const remove = doc.createElement("button");
      remove.type = "button";
      remove.className = "link";
      remove.textContent = t("Remove");
      remove.setAttribute("aria-label", `${t("Remove")} ${open.textContent}`);
      remove.addEventListener("click", () => {
        void run(
          "directory",
          async (version) => {
            await transport.invoke("remove_server", { id: entry.id });
            if (current(version)) await loadServers(version);
          },
          "selfhost",
        );
      });
      row.append(open, preferred, remove);
      servers.append(row);
    }
    const name = account?.userinfo.name ?? account?.userinfo.email ?? "Account";
    element("account").textContent = name.trim().charAt(0).toUpperCase() || "A";
  }

  async function refreshWaitingServers() {
    if (
      disposed ||
      doc.hidden ||
      !account ||
      operation ||
      directoryPolling ||
      pendingServer ||
      pendingInitialization ||
      pairingRequest ||
      (screen !== "servers" && screen !== "selfhost")
    )
      return;
    const owner = account;
    const version = generation;
    const activeScreen = screen;
    const stillVisible = () =>
      !doc.hidden &&
      !operation &&
      screen === activeScreen &&
      !pendingServer &&
      !pendingInitialization &&
      !pairingRequest;
    directoryPolling = true;
    let timeout: number | undefined;
    try {
      const refreshCatalog = async () => {
        await loadWorkspaces(version, owner, true, stillVisible);
        if (
          activeScreen !== "selfhost" ||
          !waitingServerIds ||
          !current(version) ||
          !stillVisible()
        )
          return;
        const previousServers = waitingServerIds;
        const newServer = selectedOrganization()?.servers.some(
          (server) => server.state === "ready" && !previousServers.has(server.id),
        );
        const newWorkspace = workspaceEntries.some((entry) => !waitingWorkspaceIds?.has(entry.id));
        if (!newServer && !newWorkspace) return;
        waitingServerIds = null;
        waitingWorkspaceIds = null;
        directoryStage = "servers";
        show("servers");
      };
      const refreshSaved = async () => {
        if (organizationCount) return;
        const entries = await Promise.race([
          transport.invoke<Server[]>("list_servers"),
          new Promise<never>((_, reject) => {
            timeout = win?.setTimeout(() => reject(new Error("Server directory timed out")), 4000);
          }),
        ]);
        if (!current(version) || account !== owner || !stillVisible()) return;
        if (directoryOwner !== owner || JSON.stringify(entries) !== directorySnapshot) {
          renderServers(entries);
        }
      };
      await Promise.allSettled([refreshCatalog(), refreshSaved()]);
    } finally {
      win?.clearTimeout(timeout);
      directoryPolling = false;
    }
  }

  const directoryTimer = win.setInterval(() => void refreshWaitingServers(), 5_000);
  const refreshOnReturn = () => void refreshWaitingServers();
  win.addEventListener("focus", refreshOnReturn);
  doc.addEventListener("visibilitychange", refreshOnReturn);
  cleanups.push(() => {
    win.clearInterval(directoryTimer);
    win.removeEventListener("focus", refreshOnReturn);
    doc.removeEventListener("visibilitychange", refreshOnReturn);
  });

  async function openServer(
    version: number,
    name: string,
    args?: Record<string, unknown>,
    local = false,
  ) {
    failedServer = null;
    for (const phase of phases) {
      delete phase.dataset.state;
      phase.removeAttribute("aria-current");
    }
    operation = local ? "local" : "connect";
    show(local ? "local" : "opening");
    try {
      await transport.invoke(name, args);
    } catch (error) {
      if (
        current(version) &&
        (name === "connect_saved_server" || name === "connect_workspace") &&
        typeof args?.id === "string"
      ) {
        failedServer = { id: args.id, local, command: name };
      }
      throw error;
    }
    if (!current(version)) return;
    // Native hides setup after activation; leave explicit reopening at the picker.
    show("servers", false);
    await loadServers(version);
  }

  async function connect(name: string, args?: Record<string, unknown>, local = false) {
    if (!account || operation) return;
    startup = { phase: "idle" };
    await run(
      local ? "local" : "connect",
      (version) => openServer(version, name, args, local),
      local
        ? "local"
        : name === "connect_saved_server" || name === "connect_workspace"
          ? "servers"
          : "selfhost",
    );
  }

  function startupScreen() {
    if (startup.phase === "checking") show("checking", false);
    else if (startup.phase === "opening")
      show(startup.kind === "local" ? "local" : "opening", false);
    else {
      show("servers", false);
      if (startup.phase === "failed") {
        failedServer = startup.serverId
          ? {
              id: startup.serverId,
              local: startup.kind === "local",
              command: startup.workspace ? "connect_workspace" : "connect_saved_server",
            }
          : null;
        errorMessage(startup.message);
        controls();
      }
    }
  }

  function expirePairing() {
    clearPairing();
    status.textContent = t("The pairing key has expired. Create a new one.");
  }

  async function pollPairing(value: ServerPairing, requestId: string, version: number) {
    const active = () =>
      !disposed &&
      screen === "selfhost" &&
      !!account &&
      pairing === value &&
      pairingRequest === requestId &&
      pairingVersion === version;
    if (!active()) return;
    if (pairingDeadline <= Date.now()) {
      expirePairing();
      return;
    }
    try {
      const result = await transport.invoke<ServerPairingState>("get_server_pairing", {
        requestId,
      });
      if (!active()) return;
      if (result.expiresAt !== value.expiresAt) throw new Error("Invalid pairing state");
      const origin =
        typeof result.origin === "string"
          ? parseServerConnectLink(createServerConnectLink(result.origin))
          : null;
      if (result.origin !== origin || (pairingOrigin && origin && pairingOrigin !== origin))
        throw new Error("Invalid pairing origin");
      if (pairingDeadline <= Date.now() || result.status === "expired") {
        expirePairing();
        return;
      }
      if (result.status === "failed") {
        clearPairing();
        errorMessage("Could not complete that request. Try again.");
        return;
      }
      if (result.status === "approval-required") {
        if (!origin) throw new Error("Missing pairing origin");
        pairingOrigin = origin;
        element("pairing-origin").textContent = origin;
        element("pairing-approval").hidden = false;
        controls();
      } else if (result.status === "approved" || result.status === "ready") {
        if (!approvedPairingOrigin || origin !== approvedPairingOrigin)
          throw new Error("Pairing not approved");
      } else if (result.status !== "pending" || origin !== null || pairingOrigin !== null) {
        throw new Error("Invalid pairing state");
      }
      if (result.status === "ready") {
        const origin = approvedPairingOrigin;
        clearPairing();
        const completionVersion = pairingVersion;
        await run(
          "connect",
          async (generation) => {
            const entries = await loadServers(generation);
            if (!current(generation) || pairingVersion !== completionVersion) return;
            const selected = entries.find(
              (entry) => entry.kind === "selfhosted" && entry.url === origin,
            );
            if (!selected) throw "Could not complete that request. Try again.";
            await openServer(generation, "connect_saved_server", { id: selected.id });
          },
          "selfhost",
        );
        return;
      }
      status.textContent = "";
    } catch {
      if (!active()) return;
      errorMessage("Could not complete that request. Try again.");
    }
    if (active())
      pairingPoll = win?.setTimeout(() => void pollPairing(value, requestId, version), 2000);
  }

  async function _createPairing() {
    if (!account || operation || screen !== "selfhost" || pendingInitialization) return;
    discardPendingServer();
    clearPairing();
    const requestId = createPersonalOrkId();
    pairingRequest = requestId;
    const version = pairingVersion;
    await run(
      "pair",
      async (generation) => {
        const value = await transport.invoke<ServerPairing>("create_server_pairing", {
          requestId,
        });
        if (
          !current(generation) ||
          pairingRequest !== requestId ||
          version !== pairingVersion ||
          screen !== "selfhost"
        )
          return;
        if (
          !/^[a-f0-9]{64}$/.test(value.id) ||
          value.code.length !== 6 ||
          [...value.code].some((char) => !SERVER_PAIRING_ALPHABET.includes(char)) ||
          !Number.isSafeInteger(value.expiresAt)
        )
          throw "Could not complete that request. Try again.";
        const expires = Math.min(
          value.expiresAt * 1000,
          Date.now() + SERVER_PAIRING_LIFETIME_SECONDS * 1000,
        );
        if (expires <= Date.now()) {
          expirePairing();
          return;
        }
        pairing = value;
        pairingDeadline = expires;
        element<HTMLInputElement>("pairing-code").value = value.code;
        element("pairing").hidden = false;
        element("pairing-expires").textContent =
          `${t("Valid until")} ${new Date(expires).toLocaleTimeString(doc.documentElement.lang, { hour: "2-digit", minute: "2-digit" })}`;
        pairingExpiry = win?.setTimeout(expirePairing, expires - Date.now());
        pairingPoll = win?.setTimeout(() => void pollPairing(value, requestId, version), 2000);
      },
      "selfhost",
    );
    if (pairingRequest === requestId && !pairing) clearPairing();
  }

  async function approvePairing() {
    const value = pairing;
    const origin = pairingOrigin;
    const requestId = pairingRequest;
    const version = pairingVersion;
    if (
      !account ||
      operation ||
      !value ||
      !origin ||
      !requestId ||
      approvedPairingOrigin ||
      pairingDeadline <= Date.now()
    )
      return;
    await run(
      "approve",
      async (generation) => {
        const result = await transport.invoke<ServerPairingState>("approve_server_pairing", {
          requestId,
          origin,
        });
        if (
          !current(generation) ||
          pairing !== value ||
          pairingRequest !== requestId ||
          pairingVersion !== version ||
          pairingOrigin !== origin
        )
          return;
        if (
          result.status !== "approved" ||
          result.origin !== origin ||
          result.expiresAt !== value.expiresAt ||
          pairingDeadline <= Date.now()
        )
          throw "Could not complete that request. Try again.";
        approvedPairingOrigin = origin;
        status.textContent = "";
        controls();
      },
      "selfhost",
    );
  }

  const on = (id: string, event: string, listener: EventListener) => {
    const target = element(id);
    target.addEventListener(event, listener);
    cleanups.push(() => target.removeEventListener(event, listener));
  };
  async function continueAccount(version: number, value: Account, restoreConnection = false) {
    if (!current(version)) return;
    account = value;
    accountEpoch++;
    const name = value.userinfo.name ?? value.userinfo.email ?? "Account";
    element("account").textContent = name.trim().charAt(0).toUpperCase() || "A";
    if (pendingWorkspace) {
      await openPendingWorkspace(version);
      return;
    }
    renderOrk(value.userinfo.ork_avatar ?? welcomeOrk);
    if (pendingServer) {
      showPendingServer();
      return;
    }
    if (startup.phase !== "idle") {
      startupScreen();
      if (startup.phase === "failed") await loadServers(version);
      return;
    }
    if (restoreConnection) {
      try {
        if ((await transport.invoke<boolean>("restore_connection")) === true) return;
      } catch (error) {
        if (!current(version)) return;
        await loadServers(version);
        if (current(version)) {
          show("servers");
          errorMessage(error);
        }
        return;
      }
      if (!current(version)) return;
    }
    const entries = await loadServers(version);
    if (!current(version)) return;
    if (pendingServer) {
      showPendingServer();
      return;
    }
    const selected =
      organizationCount === 0
        ? (entries.find((entry) => entry.isDefault) ??
          (entries.length === 1 ? entries[0] : undefined))
        : undefined;
    if (selected)
      await openServer(
        version,
        "connect_saved_server",
        { id: selected.id },
        selected.kind === "local",
      );
    else show("servers");
  }

  async function signIn(restoreSession = false) {
    if (operation || disposed) return;
    show("accounts");
    await run(
      "signin",
      async (version) => {
        const restored = restoreSession
          ? await transport.invoke<Account | null>("setup_accounts_session")
          : null;
        if (!current(version)) return;
        let value = restored;
        if (!value) {
          browserSignIn = true;
          controls();
          value = await transport.invoke<Account>("setup_accounts_sign_in", {
            orkAvatar: welcomeOrk,
          });
        }
        if (!current(version)) return;
        if (!restored) startup = { phase: "idle" };
        await continueAccount(version, value);
      },
      "accounts",
    );
  }
  on("get-started", "click", () => {
    if (!account) void signIn(true);
  });
  on("sign-in", "click", () => void signIn());
  function chooseServer(startAtOrganization = false) {
    if (disposed) return;
    discardPendingServer();
    generation++;
    operation = null;
    startup = { phase: "idle" };
    if (startAtOrganization) directoryStage = "organization";
    show(account ? "servers" : "welcome");
    if (account)
      void run(
        "directory",
        async (version) => {
          await transport.invoke("cancel_setup_connection");
          if (current(version)) await loadServers(version);
        },
        "servers",
      );
  }
  on("back", "click", () => {
    if (screen === "servers" && directoryStage !== "organization") {
      directoryStage = directoryStage === "location" ? "servers" : "organization";
      if (directoryStage === "organization" && !organizationCount) directoryStage = "servers";
      controls();
      return;
    }
    if (screen === "local") {
      chooseServer();
      return;
    }
    if (
      !operation ||
      operation === "directory" ||
      operation === "pair" ||
      operation === "approve"
    ) {
      discardPendingServer();
      generation++;
      operation = null;
      show(account ? "servers" : "welcome");
    }
  });
  on("selfhost", "click", () => {
    if (account && !operation) {
      const organization = selectedOrganization();
      command.value = organization
        ? `${SERVER_INSTALL_COMMAND} -s -- --organization ${organization.id} --auto-direct-route`
        : `${SERVER_INSTALL_COMMAND} -s -- --auto-direct-route`;
      waitingServerIds = new Set(organization?.servers.map((server) => server.id) ?? []);
      waitingWorkspaceIds = new Set(workspaceEntries.map((workspace) => workspace.id));
      element("copy").textContent = t("Copy command");
      show("selfhost");
    }
  });
  on(
    "local",
    "click",
    () =>
      void connect(
        "connect_local_server",
        { organizationId: selectedOrganizationId ?? null },
        true,
      ),
  );
  on(
    "retry-local",
    "click",
    () =>
      void connect(
        "connect_local_server",
        { organizationId: selectedOrganizationId ?? null },
        true,
      ),
  );
  on("retry-server", "click", () => {
    if (failedServer)
      void connect(failedServer.command, { id: failedServer.id }, failedServer.local);
  });
  on("organization-next", "click", () => {
    const organization = selectedOrganization();
    if (!organization || operation) return;
    directoryStage = "servers";
    const visible = organization.servers.filter(
      (server) =>
        server.state !== "disconnected" &&
        server.workspaces.some(
          (workspace) => workspace.role !== null && workspace.state !== "disabled",
        ),
    );
    if (workspaceEntries.length === 1 && visible.length === 1) {
      void connect("connect_workspace", { id: workspaceEntries[0]!.id });
      return;
    }
    show("servers");
  });
  on("new-organization", "click", () => {
    if (!account || operation) return;
    show("create-organization");
    organizationName.focus();
  });
  on("organization-name", "input", () => organizationName.setCustomValidity(""));
  on("organization-form", "submit", (event) => {
    event.preventDefault();
    const owner = account;
    if (!owner || operation || screen !== "create-organization") return;
    const name = organizationName.value.trim();
    if (!name || name.length > 100) {
      organizationName.setCustomValidity(t("Enter an organization name of up to 100 characters."));
      organizationName.reportValidity();
      return;
    }
    void run(
      "create-organization",
      async (version) => {
        await clearPendingWorkspace();
        if (!current(version)) return;
        const id = await transport.invoke<string>("create_organization", { name });
        if (!current(version) || account !== owner) return;
        selectedOrganizationId = workspaceLinkSchema.shape.organizationId.parse(id);
        organizationName.value = "";
        directoryStage = "organization";
        failedServer = null;
        show("servers");
        await loadWorkspaces(version, owner);
      },
      "create-organization",
    );
  });
  on("add-server", "click", () => {
    if (operation) return;
    directoryStage = "location";
    controls();
  });
  on("setup", "submit", (event) => {
    event.preventDefault();
    if (!pendingInitialization || !input.reportValidity() || input.value !== pendingServer) {
      errorMessage("Could not complete that request. Try again.");
      return;
    }
    pendingServer = null;
    pendingInitialization = false;
    void connect("connect_server", { rawUrl: input.value });
  });
  async function logout() {
    if (operation === "logout" || disposed) return;
    discardPendingServer();
    generation++;
    account = null;
    accountEpoch++;
    pendingWorkspace = null;
    failedServer = null;
    startup = { phase: "idle" };
    renderOrk(welcomeOrk);
    operation = null;
    browserSignIn = false;
    input.value = "";
    organizationName.value = "";
    organizationName.setCustomValidity("");
    element("account").textContent = "";
    element<HTMLDetailsElement>("account-menu").open = false;
    servers.replaceChildren();
    workspaces.replaceChildren();
    organizationCount = null;
    workspaceCatalog = null;
    workspaceEntries = [];
    selectedOrganizationId = undefined;
    directoryStage = "organization";
    waitingServerIds = null;
    waitingWorkspaceIds = null;
    workspaceSnapshot = "";
    workspaceProbeGeneration++;
    element("workspaces-section").hidden = true;
    element("workspaces-error").hidden = true;
    clearPairing();
    show("welcome");
    await run(
      "logout",
      async () => {
        await transport.invoke("setup_accounts_logout");
      },
      "welcome",
    );
  }
  on("sign-out", "click", () => void logout());
  on("cancel-sign-in", "click", () => void logout());
  on("copy-pairing", "click", () => {
    const value = pairing;
    const version = pairingVersion;
    if (!value || pairingDeadline <= Date.now()) {
      if (value) expirePairing();
      return;
    }
    void Promise.resolve()
      .then(() => {
        if (disposed || pairing !== value || pairingVersion !== version) return;
        return win?.navigator.clipboard?.writeText(value.code) ?? Promise.reject();
      })
      .then(() => {
        if (!disposed && pairing === value && pairingVersion === version)
          element("copy-pairing").textContent = t("Copied");
      })
      .catch(() => {
        if (disposed || pairing !== value || pairingVersion !== version) return;
        const input = element<HTMLInputElement>("pairing-code");
        input.focus();
        input.select();
      });
  });
  on("approve-pairing", "click", () => void approvePairing());
  on("cancel-pairing", "click", () => {
    generation++;
    operation = null;
    clearPairing();
    controls();
  });
  command.value = SERVER_INSTALL_COMMAND;
  on("copy", "click", () => {
    void Promise.resolve()
      .then(() => win.navigator.clipboard?.writeText(command.value) ?? Promise.reject())
      .then(() => {
        if (!disposed) element("copy").textContent = t("Copied");
      })
      .catch(() => {
        if (disposed) return;
        command.focus();
        command.select();
        status.textContent = t("Select and copy the command.");
      });
  });

  show("checking", false);
  void run(
    "session",
    async (version) => {
      const stopStack = await transport.listen<StackState>(
        "desktop-stack-changed",
        ({ payload }) => {
          if (
            disposed ||
            !account ||
            screen !== "local" ||
            (operation !== "local" && startup.phase !== "opening")
          )
            return;
          const dockerBlocked =
            payload.phase === "docker-missing" || payload.phase === "docker-not-running";
          const index =
            payload.phase === "ready"
              ? phases.length
              : dockerBlocked
                ? 0
                : phases.findIndex((phase) => phase.dataset.phase === payload.phase);
          if (index >= 0)
            for (let i = 0; i < phases.length; i++) {
              const phase = phases[i];
              if (phase) {
                phase.dataset.state =
                  i < index
                    ? "done"
                    : i === index
                      ? dockerBlocked
                        ? "error"
                        : "current"
                      : "pending";
                if (i === index && !dockerBlocked) phase.setAttribute("aria-current", "step");
                else phase.removeAttribute("aria-current");
              }
            }
          status.textContent = payload.message ? t(payload.message) : "";
          output.textContent = payload.output.join("\n");
          details.hidden = payload.output.length === 0;
          if (payload.phase === "ready") show("opening");
        },
      );
      if (!current(version)) {
        stopStack();
        return;
      }
      cleanups.push(stopStack);
      const stopStartup = await transport.listen<Startup>(
        "desktop-startup-changed",
        ({ payload }) => {
          if (disposed) return;
          startup = payload;
          if (!account || operation === "signin" || operation === "logout") return;
          if (operation && operation !== "session") return;
          startupScreen();
          if (payload.phase === "idle" || payload.phase === "failed") {
            if (!operation)
              void run(
                "directory",
                async (version) => {
                  await loadServers(version);
                  if (current(version) && payload.phase === "failed") errorMessage(payload.message);
                },
                "servers",
              );
          }
        },
      );
      if (!current(version)) {
        stopStartup();
        return;
      }
      cleanups.push(stopStartup);
      const stopChooseServer = await transport.listen("desktop-change-server", () =>
        chooseServer(true),
      );
      if (!current(version)) {
        stopChooseServer();
        return;
      }
      cleanups.push(stopChooseServer);
      const stopLinks = await transport.listen<string>("desktop-server-link", ({ payload }) => {
        if (!disposed) receivePendingServer(payload);
      });
      if (!current(version)) {
        stopLinks();
        return;
      }
      cleanups.push(stopLinks);
      const stopWorkspaceLinks = await transport.listen<WorkspaceLink>(
        "desktop-workspace-link",
        ({ payload }) => receivePendingWorkspace(payload),
      );
      if (!current(version)) {
        stopWorkspaceLinks();
        return;
      }
      cleanups.push(stopWorkspaceLinks);
      const stopLocale = await transport.listen<string>("desktop-locale-changed", ({ payload }) => {
        if (!disposed && typeof payload === "string" && payload.trim()) {
          applyLocale([payload]);
          controls();
        }
      });
      if (!current(version)) {
        stopLocale();
        return;
      }
      cleanups.push(stopLocale);
      const state = await transport.invoke<{
        serverUrl?: string | null;
        startup?: Startup;
        locale?: string;
        pendingServer?: string;
        pendingWorkspace?: WorkspaceLink;
        initializingServer?: string;
      } | null>("setup_state");
      if (!current(version)) return;
      if (state?.locale) {
        applyLocale([state.locale]);
        controls();
      }
      receivePendingServer({
        origin: state?.pendingServer,
        initialize: state?.initializingServer === state?.pendingServer,
      });
      if (state?.pendingWorkspace) receivePendingWorkspace(state.pendingWorkspace);
      startup = state?.startup ?? { phase: "idle" };
      // Restoring a verified session never opens browser sign-in. New users continue explicitly.
      const restored = await transport.invoke<Account | null>("setup_accounts_session");
      if (!current(version)) return;
      if (restored) await continueAccount(version, restored, Boolean(state?.serverUrl));
      else show("welcome", false);
    },
    "welcome",
  );

  return () => {
    if (disposed) return;
    disposed = true;
    generation++;
    clearPairing();
    for (const cleanup of cleanups) cleanup();
    servers.replaceChildren();
  };
}
