// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type {
  IdentityCatalog,
  InstallationDirectRoute,
  InstallationRelayRoute,
  ManagedOrganizationPerson,
  ManagedOrganizationWorkspaces,
  ManagedWorkspaceCreateOptions,
  ManagedWorkspaceLifecycleError,
  ManagedWorkspaceMember,
  ManagedWorkspaceMemberGrant,
  ManagedWorkspaceRole,
  ManagedWorkspaceSummary,
  WorkspaceTarget,
} from "@orkbot/contracts";
import {
  catalogWorkspace,
  identityCatalogSchema,
  installationDirectRouteSchema,
  installationRelayRouteSchema,
  installationVirtualOrigin,
  isLoopbackHost,
  WorkspaceTargetSchema,
} from "@orkbot/contracts";
import { readBoundedJsonResponse } from "@orkbot/core";
import { accountsAuthorization, accountsConfiguration, accountsVersion } from "./accounts";
import { fetchAccounts } from "./accounts-network";
import { normalizeApiBase } from "./endpoint";

export type AccountServer = {
  id: string;
  url: string;
  kind: "selfhosted";
  deviceId: null;
  name?: string;
  organizationName?: string;
  serverName?: string;
  workspace?: WorkspaceTarget;
  relay?: InstallationRelayRoute;
  direct?: InstallationDirectRoute;
};

function server(value: unknown): AccountServer {
  if (!value || typeof value !== "object") throw new Error("Could not load your servers.");
  const item = value as Record<string, unknown>;
  const parsed = typeof item.url === "string" ? normalizeApiBase(item.url) : null;
  if (
    typeof item.id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item.id) ||
    !parsed?.ok ||
    parsed.url !== item.url ||
    isLoopbackHost(new URL(parsed.url).hostname) ||
    item.kind !== "selfhosted" ||
    item.deviceId != null
  )
    throw new Error("Could not load your servers.");
  return { id: item.id, url: parsed.url, kind: "selfhosted", deviceId: null };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hasDisallowedControlChars(value: string, allowLineBreaks: boolean): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (allowLineBreaks && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return true;
  }
  return false;
}

function validateWorkspaceName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 60 || hasDisallowedControlChars(trimmed, false)) {
    throw new Error("Check your input and try again.");
  }
  return trimmed;
}

function normalizeWorkspaceDescription(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 500 || hasDisallowedControlChars(trimmed, true)) {
    throw new Error("Check your input and try again.");
  }
  return trimmed;
}

function normalizeWorkspaceMembers(
  members: ManagedWorkspaceMemberGrant[] | undefined,
): ManagedWorkspaceMemberGrant[] | undefined {
  if (!members?.length) return undefined;
  const deduped = new Map<string, ManagedWorkspaceRole>();
  for (const grant of members) {
    const userId = typeof grant.userId === "string" ? grant.userId.trim() : "";
    if (!userId || userId.length > 128 || hasDisallowedControlChars(userId, false)) {
      throw new Error("Check your input and try again.");
    }
    if (grant.role !== "admin" && grant.role !== "member") {
      throw new Error("Check your input and try again.");
    }
    deduped.set(userId, grant.role);
  }
  return [...deduped.entries()].map(([userId, role]) => ({ userId, role }));
}

function managedErrorForStatus(status: number): Error {
  if (status === 401) return new Error("Sign in to Accounts again.");
  if (status === 403) return new Error("You do not have permission for this action.");
  if (status === 404) return new Error("This workspace is no longer available.");
  if (status === 409) return new Error("This action conflicts with the workspace state.");
  if (status === 400) return new Error("Check your input and try again.");
  return new Error("Could not update workspaces. Try again.");
}

async function ensureAccountsContext(expectedOwner?: string, isCurrent?: () => boolean) {
  const version = accountsVersion();
  const authorization = await accountsAuthorization();
  const configuration = await accountsConfiguration();
  if (
    authorization?.issuer !== configuration.issuer ||
    version !== accountsVersion() ||
    (isCurrent && !isCurrent()) ||
    (expectedOwner &&
      expectedOwner !== JSON.stringify([authorization.issuer, authorization.subject]))
  )
    throw new Error("Sign in to Accounts to continue.");
  return { version, authorization, configuration };
}

async function request(
  method: "GET" | "POST" | "PATCH",
  body?: unknown,
  expectedOwner?: string,
  path: "servers" | "identity/v2/catalog" | "organizations/preferences" = "servers",
  isCurrent?: () => boolean,
) {
  const { version, authorization, configuration } = await ensureAccountsContext(
    expectedOwner,
    isCurrent,
  );
  const response = await fetchAccounts(`${configuration.issuer}/api/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${authorization.accessToken}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("Could not update your servers. Try again.");
  const value = await readBoundedJsonResponse<unknown>(
    response,
    path === "identity/v2/catalog" ? 4 * 1024 * 1024 : 64 * 1024,
  );
  if (version !== accountsVersion() || (isCurrent && !isCurrent()))
    throw new Error("Sign in to Accounts to continue.");
  return value;
}

async function managedRequest<T = unknown>({
  method,
  path,
  body,
  expectedOwner,
  isCurrent,
  allowForbidden = false,
}: {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
  expectedOwner?: string;
  isCurrent?: () => boolean;
  allowForbidden?: boolean;
}): Promise<T | null> {
  const { version, authorization, configuration } = await ensureAccountsContext(
    expectedOwner,
    isCurrent,
  );
  const response = await fetchAccounts(`${configuration.issuer}/api/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${authorization.accessToken}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (allowForbidden && response.status === 403) {
    if (version !== accountsVersion() || (isCurrent && !isCurrent()))
      throw new Error("Sign in to Accounts to continue.");
    return null;
  }
  if (!response.ok) throw managedErrorForStatus(response.status);
  const value = await readBoundedJsonResponse<T>(response, 64 * 1024);
  if (version !== accountsVersion() || (isCurrent && !isCurrent()))
    throw new Error("Sign in to Accounts to continue.");
  return value;
}

/** The native Accounts credential stays on the device; the server only receives its projection. */
export async function createAccountWorkspace(
  owner: string,
  target: WorkspaceTarget,
  name: string,
  operationId: string,
  isCurrent: () => boolean = () => true,
  options?: ManagedWorkspaceCreateOptions,
): Promise<string | null> {
  const selected = WorkspaceTargetSchema.parse(target);
  const { catalog } = await accountDirectory(owner);
  const current = catalogWorkspace(catalog, selected);
  if (!isCurrent() || !current || JSON.stringify(current.target) !== JSON.stringify(selected))
    throw new Error("Could not continue");
  if (current.organization.type === "personal") return null;
  const payload: {
    name: string;
    serverId: string;
    operationId: string;
    description?: string | null;
    members?: ManagedWorkspaceMemberGrant[];
  } = {
    name,
    serverId: selected.serverId,
    operationId,
  };
  if (options !== undefined) {
    const description = normalizeWorkspaceDescription(options.description);
    if (description !== undefined) payload.description = description;
    const members = normalizeWorkspaceMembers(options.members);
    if (members?.length) payload.members = members;
  }
  const result = await managedRequest<{ workspace?: { id?: unknown } }>({
    method: "POST",
    path: `identity/v2/organizations/${selected.organizationId}/workspaces`,
    body: payload,
    expectedOwner: owner,
    isCurrent,
  });
  const workspace = result?.workspace;
  if (!workspace || typeof workspace.id !== "string" || !UUID_PATTERN.test(workspace.id))
    throw new Error("Could not continue");
  return workspace.id;
}

type WorkspaceDescriptionEntry = {
  id: string;
  description?: string | null;
  archivedAt?: string | null;
  lifecycleKind?: "archive" | "delete" | null;
  lifecycleStatus?: "pending" | "complete" | null;
  lifecycleError?: ManagedWorkspaceLifecycleError | null;
};

export async function organizationWorkspaces(
  owner: string,
  target: WorkspaceTarget,
  isCurrent: () => boolean = () => true,
): Promise<ManagedOrganizationWorkspaces> {
  const selected = WorkspaceTargetSchema.parse(target);
  const { catalog } = await accountDirectory(owner);
  if (!isCurrent()) throw new Error("Sign in to Accounts to continue.");

  const metadata = new Map<string, WorkspaceDescriptionEntry>();
  try {
    const { version, authorization, configuration } = await ensureAccountsContext(owner, isCurrent);
    const response = await fetchAccounts(
      `${configuration.issuer}/api/identity/v2/organizations/${selected.organizationId}/workspace-descriptions`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${authorization.accessToken}` },
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (response.status === 401) throw new Error("Sign in to Accounts again.");
    if (response.ok) {
      const parsed = await readBoundedJsonResponse<{ workspaces?: unknown }>(response, 256 * 1024);
      if (version !== accountsVersion() || !isCurrent())
        throw new Error("Sign in to Accounts to continue.");
      if (Array.isArray(parsed?.workspaces)) {
        for (const row of parsed.workspaces) {
          if (row && typeof row === "object" && typeof (row as { id?: unknown }).id === "string") {
            metadata.set((row as WorkspaceDescriptionEntry).id, row as WorkspaceDescriptionEntry);
          }
        }
      }
    }
  } catch (reason) {
    if (
      reason instanceof Error &&
      (reason.message === "Sign in to Accounts again." ||
        reason.message === "Sign in to Accounts to continue.")
    ) {
      throw reason;
    }
  }

  const organization = catalog.organizations.find((item) => item.id === selected.organizationId);
  if (!organization) throw new Error("This organization is no longer available.");

  const workspaces: ManagedWorkspaceSummary[] = [];
  for (const installation of organization.servers) {
    const rawServerState = installation.state as string;
    if (rawServerState === "disconnected") continue;
    const serverState: ManagedWorkspaceSummary["serverState"] =
      installation.state === "failed" ? "disconnected" : installation.state;
    for (const workspace of installation.workspaces) {
      const extra = metadata.get(workspace.id);
      const state: ManagedWorkspaceSummary["state"] =
        workspace.state === "failed" ? "disabled" : workspace.state;
      workspaces.push({
        id: workspace.id,
        serverId: installation.id,
        serverName: installation.name,
        serverState,
        name: workspace.name,
        description: extra?.description ?? null,
        state,
        role: workspace.role,
        canOpen: workspace.canOpen,
        archivedAt: extra?.archivedAt ?? null,
        lifecycleKind: extra?.lifecycleKind ?? null,
        lifecycleStatus: extra?.lifecycleStatus ?? null,
        lifecycleError: extra?.lifecycleError ?? null,
      });
    }
  }

  return {
    organizationId: organization.id,
    organizationName: organization.name,
    organizationType: organization.type,
    organizationRole: organization.role,
    currentServerId: selected.serverId,
    currentWorkspaceId: selected.workspaceId,
    workspaces,
  };
}

export async function organizationPeople(
  owner: string,
  target: WorkspaceTarget,
  isCurrent: () => boolean = () => true,
): Promise<ManagedOrganizationPerson[] | null> {
  const selected = WorkspaceTargetSchema.parse(target);
  const result = await managedRequest<{ people?: unknown }>({
    method: "GET",
    path: `organizations/${selected.organizationId}/people`,
    expectedOwner: owner,
    isCurrent,
    allowForbidden: true,
  });
  if (result === null) return null;
  if (!Array.isArray(result?.people)) throw new Error("Could not update workspaces. Try again.");
  return result.people as ManagedOrganizationPerson[];
}

export async function workspaceMembers(
  owner: string,
  target: WorkspaceTarget,
  workspaceId: string,
  isCurrent: () => boolean = () => true,
): Promise<ManagedWorkspaceMember[]> {
  const selected = WorkspaceTargetSchema.parse(target);
  if (!UUID_PATTERN.test(workspaceId)) throw new Error("Check your input and try again.");
  const result = await managedRequest<{ members?: unknown }>({
    method: "GET",
    path: `identity/v2/organizations/${selected.organizationId}/workspaces/${workspaceId}/members`,
    expectedOwner: owner,
    isCurrent,
  });
  if (!Array.isArray(result?.members)) throw new Error("Could not update workspaces. Try again.");
  return result.members as ManagedWorkspaceMember[];
}

export async function setWorkspaceMember(
  owner: string,
  target: WorkspaceTarget,
  workspaceId: string,
  userId: string,
  role: ManagedWorkspaceRole | null,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  const selected = WorkspaceTargetSchema.parse(target);
  const trimmedUserId = userId.trim();
  if (
    !UUID_PATTERN.test(workspaceId) ||
    !trimmedUserId ||
    trimmedUserId.length > 128 ||
    hasDisallowedControlChars(trimmedUserId, false) ||
    (role !== null && role !== "admin" && role !== "member")
  ) {
    throw new Error("Check your input and try again.");
  }
  await managedRequest({
    method: "PUT",
    path: `identity/v2/organizations/${selected.organizationId}/workspaces/${workspaceId}/members`,
    body: { userId: trimmedUserId, role },
    expectedOwner: owner,
    isCurrent,
  });
}

export async function updateAccountWorkspace(
  owner: string,
  target: WorkspaceTarget,
  workspaceId: string,
  details: { name?: string; description: string | null },
  isCurrent: () => boolean = () => true,
): Promise<void> {
  const selected = WorkspaceTargetSchema.parse(target);
  if (!UUID_PATTERN.test(workspaceId)) throw new Error("Check your input and try again.");
  const description = normalizeWorkspaceDescription(details.description) ?? null;
  if (details.name !== undefined) {
    const name = validateWorkspaceName(details.name);
    await managedRequest({
      method: "PUT",
      path: `identity/v2/organizations/${selected.organizationId}/workspaces/${workspaceId}/details`,
      body: { name, description },
      expectedOwner: owner,
      isCurrent,
    });
    return;
  }
  await managedRequest({
    method: "PUT",
    path: `identity/v2/organizations/${selected.organizationId}/workspaces/${workspaceId}/description`,
    body: { description },
    expectedOwner: owner,
    isCurrent,
  });
}

export async function archiveAccountWorkspace(
  owner: string,
  target: WorkspaceTarget,
  workspaceId: string,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  const selected = WorkspaceTargetSchema.parse(target);
  if (!UUID_PATTERN.test(workspaceId)) throw new Error("Check your input and try again.");
  await managedRequest({
    method: "POST",
    path: `identity/v2/organizations/${selected.organizationId}/workspaces/${workspaceId}/archive`,
    body: {},
    expectedOwner: owner,
    isCurrent,
  });
}

export async function restoreAccountWorkspace(
  owner: string,
  target: WorkspaceTarget,
  workspaceId: string,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  const selected = WorkspaceTargetSchema.parse(target);
  if (!UUID_PATTERN.test(workspaceId)) throw new Error("Check your input and try again.");
  await managedRequest({
    method: "POST",
    path: `identity/v2/organizations/${selected.organizationId}/workspaces/${workspaceId}/restore`,
    body: {},
    expectedOwner: owner,
    isCurrent,
  });
}

export async function deleteAccountWorkspace(
  owner: string,
  target: WorkspaceTarget,
  workspaceId: string,
  confirmation: string,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  const selected = WorkspaceTargetSchema.parse(target);
  if (
    !UUID_PATTERN.test(workspaceId) ||
    !confirmation ||
    confirmation.length > 200 ||
    hasDisallowedControlChars(confirmation, false)
  ) {
    throw new Error("Check your input and try again.");
  }
  await managedRequest({
    method: "POST",
    path: `identity/v2/organizations/${selected.organizationId}/workspaces/${workspaceId}/delete`,
    body: { confirmation },
    expectedOwner: owner,
    isCurrent,
  });
}

export async function accountDirectory(
  expectedOwner?: string,
): Promise<{ catalog: IdentityCatalog; entries: AccountServer[] }> {
  const value = await request("GET", undefined, expectedOwner, "identity/v2/catalog");
  const parsed = identityCatalogSchema.safeParse(value);
  if (!parsed.success) throw new Error("Could not load your servers.");
  const catalog = parsed.data;
  const entries: AccountServer[] = [];
  for (const organization of catalog.organizations)
    for (const installation of organization.servers)
      for (const workspace of installation.workspaces) {
        const selected = catalogWorkspace(catalog, {
          organizationId: organization.id,
          serverId: installation.id,
          workspaceId: workspace.id,
        });
        if (!selected) continue;
        const route = installation.routes.find((row) => row.kind === "direct");
        const tunnel = installation.routes.find((row) => row.kind === "tunnel");
        if (!route && !tunnel) continue;
        const relay = tunnel
          ? installationRelayRouteSchema.parse({ origin: tunnel.address })
          : undefined;
        const direct = route
          ? installationDirectRouteSchema.parse({ origin: route.address })
          : undefined;
        const url = installationVirtualOrigin(installation.id);
        entries.push({
          ...server({ id: workspace.id, url, kind: "selfhosted", deviceId: null }),
          name: workspace.name,
          organizationName: organization.name,
          serverName: installation.name,
          workspace: selected.target,
          ...(relay ? { relay } : {}),
          ...(direct ? { direct } : {}),
        });
      }
  return { catalog, entries };
}

export async function accountServers(expectedOwner?: string): Promise<AccountServer[]> {
  return (await accountDirectory(expectedOwner)).entries;
}

export async function setDefaultAccountOrganization(
  organizationId: string | null,
  expectedOwner: string,
): Promise<void> {
  const schema = identityCatalogSchema.pick({ defaultOrganizationId: true });
  const input = schema.parse({ defaultOrganizationId: organizationId });
  const result = schema.parse(
    await request("PATCH", input, expectedOwner, "organizations/preferences"),
  );
  if (result.defaultOrganizationId !== organizationId)
    throw new Error("Could not save the organization preference.");
}

export async function addAccountServer(
  url: string,
  expectedOwner?: string,
): Promise<AccountServer> {
  const parsed = normalizeApiBase(url);
  if (!parsed.ok) throw new Error(parsed.error);
  if (isLoopbackHost(new URL(parsed.url).hostname))
    throw new Error("Use a self-hosted server address.");
  const result = await request("POST", { url: parsed.url, kind: "selfhosted" }, expectedOwner);
  if (!result || typeof result !== "object" || !("server" in result))
    throw new Error("Could not save your server.");
  const saved = server(result.server);
  if (saved.url !== parsed.url) throw new Error("Accounts returned a different server.");
  return saved;
}
