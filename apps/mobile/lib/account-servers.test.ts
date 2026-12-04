// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  accountDirectory,
  accountServers,
  addAccountServer,
  archiveAccountWorkspace,
  createAccountWorkspace,
  deleteAccountWorkspace,
  organizationPeople,
  organizationWorkspaces,
  restoreAccountWorkspace,
  setDefaultAccountOrganization,
  setWorkspaceMember,
  updateAccountWorkspace,
  workspaceMembers,
} from "./account-servers";
import { accountsAuthorization } from "./accounts";

vi.mock("./accounts", () => ({
  accountsAuthorization: vi.fn(),
  accountsVersion: () => 0,
  accountsConfiguration: async () => ({
    issuer: "https://api.ork.run",
    clientId: "fixture-client",
  }),
}));
vi.mock("./i18n", () => ({ t: (value: string) => value }));
const remote = {
  id: "00000000-0000-4000-8000-000000000001",
  url: "https://server.example.test",
  kind: "selfhosted",
  deviceId: null,
};
beforeEach(() => {
  vi.mocked(accountsAuthorization).mockResolvedValue({
    issuer: "https://api.ork.run",
    subject: "subject-a",
    accessToken: "central-bearer",
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each(["shared", "personal"] as const)(
  "creates %s workspaces through the correct authority",
  async (type) => {
    const organizationId = "00000000-0000-4000-8000-000000000002";
    const serverId = "00000000-0000-4000-8000-000000000003";
    const target = {
      organizationId,
      serverId,
      workspaceId: remote.id,
      bindingVersion: 1,
      keyFingerprint: "a".repeat(64),
    };
    const catalog = {
      version: 2,
      defaultOrganizationId: organizationId,
      organizations: [
        {
          id: organizationId,
          name: "Company",
          type,
          role: "admin",
          servers: [
            {
              id: serverId,
              name: "Server",
              state: "ready",
              bindingVersion: 1,
              keyFingerprint: target.keyFingerprint,
              routes: [],
              workspaces: [
                { id: remote.id, name: "Team", state: "ready", canOpen: true, role: "admin" },
              ],
            },
          ],
        },
      ],
    };
    const createdId = "00000000-0000-4000-8000-000000000004";
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json(catalog))
      .mockResolvedValueOnce(
        Response.json({ workspace: { id: createdId, name: "New", state: "provisioning" } }),
      );
    vi.stubGlobal("fetch", fetcher);
    const owner = JSON.stringify(["https://api.ork.run", "subject-a"]);
    const operationId = "00000000-0000-4000-8000-000000000005";
    expect(await createAccountWorkspace(owner, target, "New", operationId)).toBe(
      type === "shared" ? createdId : null,
    );
    if (type === "shared") {
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(fetcher.mock.calls[1]![0]).toBe(
        `https://api.ork.run/api/identity/v2/organizations/${organizationId}/workspaces`,
      );
      expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({
        serverId,
        operationId,
        name: "New",
      });
    } else expect(fetcher).toHaveBeenCalledOnce();
  },
);

it("never creates a workspace after the active selection changes", async () => {
  const organizationId = "00000000-0000-4000-8000-000000000002";
  const serverId = "00000000-0000-4000-8000-000000000003";
  const target = {
    organizationId,
    serverId,
    workspaceId: remote.id,
    bindingVersion: 1,
    keyFingerprint: "a".repeat(64),
  };
  const response = Response.json({
    version: 2,
    defaultOrganizationId: organizationId,
    organizations: [
      {
        id: organizationId,
        name: "Company",
        type: "shared",
        role: "admin",
        servers: [
          {
            id: serverId,
            name: "Server",
            state: "ready",
            bindingVersion: 1,
            keyFingerprint: target.keyFingerprint,
            routes: [],
            workspaces: [
              { id: remote.id, name: "Team", state: "ready", canOpen: true, role: "admin" },
            ],
          },
        ],
      },
    ],
  });
  const fetcher = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetcher);
  await expect(
    createAccountWorkspace(
      JSON.stringify(["https://api.ork.run", "subject-a"]),
      target,
      "New",
      "00000000-0000-4000-8000-000000000005",
      () => false,
    ),
  ).rejects.toThrow("Could not continue");
  expect(fetcher).toHaveBeenCalledOnce();
});

it.each(["direct", "tunnel"] as const)(
  "opens a %s workspace while keeping the central bearer on Accounts",
  async (kind) => {
    const organizationId = "00000000-0000-4000-8000-000000000002";
    const serverId = "00000000-0000-4000-8000-000000000003";
    const routeId = "00000000-0000-4000-8000-000000000004";
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        version: 2,
        defaultOrganizationId: organizationId,
        organizations: [
          {
            id: organizationId,
            name: "Company",
            type: "shared",
            role: "member",
            servers: [
              {
                id: serverId,
                name: "Server",
                state: "ready",
                bindingVersion: 1,
                keyFingerprint: "a".repeat(64),
                routes: [
                  {
                    id: routeId,
                    kind,
                    address: kind === "direct" ? remote.url : "https://relay.example.test",
                    deviceId: null,
                  },
                ],
                workspaces: [
                  { id: remote.id, name: "Team", state: "ready", canOpen: true, role: "member" },
                ],
              },
            ],
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    expect(await accountServers()).toEqual([
      {
        ...remote,
        url: `https://${serverId}.installation.ork.invalid`,
        ...(kind === "tunnel"
          ? { relay: { origin: "https://relay.example.test" } }
          : { direct: { origin: remote.url } }),
        name: "Team",
        organizationName: "Company",
        serverName: "Server",
        workspace: {
          organizationId,
          serverId,
          workspaceId: remote.id,
          bindingVersion: 1,
          keyFingerprint: "a".repeat(64),
        },
      },
    ]);
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.ork.run/api/identity/v2/catalog",
      expect.objectContaining({
        headers: { authorization: "Bearer central-bearer" },
        credentials: "omit",
        redirect: "error",
      }),
    );
  },
);
it("never accepts a local computer as a workspace server", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      Response.json({
        workspaces: [
          {
            id: "desktop",
            url: "http://127.0.0.1:45173",
            name: "Desktop",
          },
        ],
      }),
    ),
  );
  await expect(accountServers()).rejects.toThrow("Could not load your servers");
});
it("does not contact any endpoint without an Accounts session", async () => {
  vi.mocked(accountsAuthorization).mockResolvedValue(null);
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await expect(accountServers()).rejects.toThrow("Sign in to Accounts");
  expect(fetcher).not.toHaveBeenCalled();
});

it("does not send a different issuer's credential to the central directory", async () => {
  vi.mocked(accountsAuthorization).mockResolvedValue({
    issuer: "https://other.example.test",
    subject: "subject-a",
    accessToken: "private-other-token",
  });
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await expect(accountServers()).rejects.toThrow("Sign in to Accounts");
  expect(fetcher).not.toHaveBeenCalled();
});

it("does not perform a stale account's directory mutation with the new account's token", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await expect(
    addAccountServer(remote.url, JSON.stringify(["https://api.ork.run", "old-subject"])),
  ).rejects.toThrow("Sign in to Accounts");
  expect(fetcher).not.toHaveBeenCalled();
});

it("rejects a saved entry that substitutes a different product origin", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        Response.json({ server: { ...remote, url: "https://other.example.test" } }),
      ),
  );
  await expect(addAccountServer(remote.url)).rejects.toThrow("different server");
});

it.each(["http://127.0.0.1:45173", "http://localhost:45173", "http://[::1]:45173"])(
  "does not synchronize this device's loopback URL %s",
  async (url) => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    await expect(addAccountServer(url)).rejects.toThrow("self-hosted server address");
    expect(fetcher).not.toHaveBeenCalled();
  },
);
it("stores a normalized bookmark without contacting the proposed product server", async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ server: remote }));
  vi.stubGlobal("fetch", fetcher);
  expect(await addAccountServer("server.example.test/path?token=discarded")).toEqual(remote);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledWith(
    "https://api.ork.run/api/servers",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ url: remote.url, kind: "selfhosted" }),
    }),
  );
});
it.each([
  {
    workspaces: [{ ...remote, name: "Team", url: "https://user:secret@server.example.test/path" }],
  },
  { workspaces: "invalid" },
])("rejects malformed directory response %j", async (response) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(response)));
  await expect(accountServers()).rejects.toThrow("Could not load your servers");
});

it("retains organizations without servers instead of hiding them behind a flat list", async () => {
  const catalog = {
    version: 2,
    defaultOrganizationId: null,
    organizations: [
      {
        id: "00000000-0000-4000-8000-000000000002",
        name: "Personal",
        type: "personal",
        role: "admin",
        servers: [],
      },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(catalog)),
  );
  expect(await accountDirectory()).toEqual({ catalog, entries: [] });
});

it("saves the shared default through Accounts while leaving workspace history on the device", async () => {
  const organizationId = "00000000-0000-4000-8000-000000000002";
  const fetcher = vi.fn(async () => Response.json({ defaultOrganizationId: organizationId }));
  vi.stubGlobal("fetch", fetcher);
  await setDefaultAccountOrganization(
    organizationId,
    JSON.stringify(["https://api.ork.run", "subject-a"]),
  );
  expect(fetcher).toHaveBeenCalledWith(
    "https://api.ork.run/api/organizations/preferences",
    expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ defaultOrganizationId: organizationId }),
      headers: { authorization: "Bearer central-bearer", "content-type": "application/json" },
      redirect: "error",
      credentials: "omit",
    }),
  );
});

it("forwards optional description and initial members when creating a managed workspace", async () => {
  const organizationId = "00000000-0000-4000-8000-000000000002";
  const serverId = "00000000-0000-4000-8000-000000000003";
  const createdId = "00000000-0000-4000-8000-000000000004";
  const operationId = "00000000-0000-4000-8000-000000000005";
  const target = {
    organizationId,
    serverId,
    workspaceId: remote.id,
    bindingVersion: 1,
    keyFingerprint: "a".repeat(64),
  };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        version: 2,
        defaultOrganizationId: organizationId,
        organizations: [
          {
            id: organizationId,
            name: "Company",
            type: "shared",
            role: "admin",
            servers: [
              {
                id: serverId,
                name: "Server",
                state: "ready",
                bindingVersion: 1,
                keyFingerprint: target.keyFingerprint,
                routes: [],
                workspaces: [
                  { id: remote.id, name: "Team", state: "ready", canOpen: true, role: "admin" },
                ],
              },
            ],
          },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ workspace: { id: createdId, name: "Support", state: "provisioning" } }),
    );
  vi.stubGlobal("fetch", fetcher);

  const owner = JSON.stringify(["https://api.ork.run", "subject-a"]);
  const result = await createAccountWorkspace(owner, target, "Support", operationId, () => true, {
    description: "  Customer tickets  ",
    members: [
      { userId: "user-1", role: "member" },
      { userId: "user-1", role: "admin" },
    ],
  });

  expect(result).toBe(createdId);
  expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({
    name: "Support",
    serverId,
    operationId,
    description: "Customer tickets",
    members: [{ userId: "user-1", role: "admin" }],
  });
});

it("loads organization workspaces with merged descriptions and skips disconnected servers", async () => {
  const organizationId = "00000000-0000-4000-8000-000000000002";
  const serverId = "00000000-0000-4000-8000-000000000003";
  const disconnectedServerId = "00000000-0000-4000-8000-000000000006";
  const archivedId = "00000000-0000-4000-8000-000000000004";
  const hiddenId = "00000000-0000-4000-8000-000000000007";
  const target = {
    organizationId,
    serverId,
    workspaceId: remote.id,
    bindingVersion: 1,
    keyFingerprint: "a".repeat(64),
  };
  const owner = JSON.stringify(["https://api.ork.run", "subject-a"]);
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        version: 2,
        defaultOrganizationId: organizationId,
        organizations: [
          {
            id: organizationId,
            name: "Company",
            type: "shared",
            role: "admin",
            servers: [
              {
                id: serverId,
                name: "Primary EU",
                state: "ready",
                bindingVersion: 1,
                keyFingerprint: target.keyFingerprint,
                routes: [],
                workspaces: [
                  { id: remote.id, name: "Team", state: "ready", canOpen: true, role: "admin" },
                  {
                    id: archivedId,
                    name: "Legacy",
                    state: "disabled",
                    canOpen: false,
                    role: null,
                  },
                ],
              },
              {
                id: disconnectedServerId,
                name: "Offline",
                state: "disconnected",
                bindingVersion: 1,
                keyFingerprint: target.keyFingerprint,
                routes: [],
                workspaces: [
                  { id: hiddenId, name: "Hidden", state: "disabled", canOpen: false, role: null },
                ],
              },
            ],
          },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        workspaces: [
          {
            id: remote.id,
            description: "Main hub",
            archivedAt: null,
            lifecycleKind: null,
            lifecycleStatus: null,
            lifecycleError: null,
          },
          {
            id: archivedId,
            description: null,
            archivedAt: "2026-01-01T00:00:00Z",
            lifecycleKind: "archive",
            lifecycleStatus: "complete",
            lifecycleError: null,
          },
        ],
      }),
    );
  vi.stubGlobal("fetch", fetcher);

  const summary = await organizationWorkspaces(owner, target);
  expect(summary).toEqual({
    organizationId,
    organizationName: "Company",
    organizationType: "shared",
    organizationRole: "admin",
    currentServerId: serverId,
    currentWorkspaceId: remote.id,
    workspaces: [
      {
        id: remote.id,
        serverId,
        serverName: "Primary EU",
        serverState: "ready",
        name: "Team",
        description: "Main hub",
        state: "ready",
        role: "admin",
        canOpen: true,
        archivedAt: null,
        lifecycleKind: null,
        lifecycleStatus: null,
        lifecycleError: null,
      },
      {
        id: archivedId,
        serverId,
        serverName: "Primary EU",
        serverState: "ready",
        name: "Legacy",
        description: null,
        state: "disabled",
        role: null,
        canOpen: false,
        archivedAt: "2026-01-01T00:00:00Z",
        lifecycleKind: "archive",
        lifecycleStatus: "complete",
        lifecycleError: null,
      },
    ],
  });
});

it("loads organization people and returns null on 403", async () => {
  const organizationId = "00000000-0000-4000-8000-000000000002";
  const target = {
    organizationId,
    serverId: "00000000-0000-4000-8000-000000000003",
    workspaceId: remote.id,
    bindingVersion: 1,
    keyFingerprint: "a".repeat(64),
  };
  const owner = JSON.stringify(["https://api.ork.run", "subject-a"]);
  const people = [
    { id: "u1", name: "Alice", email: "a@example.test", role: "admin", isOwner: true },
  ];
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ people }))
    .mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));
  vi.stubGlobal("fetch", fetcher);

  expect(await organizationPeople(owner, target)).toEqual(people);
  expect(await organizationPeople(owner, target)).toBeNull();
});

it("manages workspace members, details, archive, restore, and delete", async () => {
  const organizationId = "00000000-0000-4000-8000-000000000002";
  const target = {
    organizationId,
    serverId: "00000000-0000-4000-8000-000000000003",
    workspaceId: remote.id,
    bindingVersion: 1,
    keyFingerprint: "a".repeat(64),
  };
  const owner = JSON.stringify(["https://api.ork.run", "subject-a"]);
  const members = [{ userId: "u2", name: "Bob", organizationRole: "member", role: "member" }];
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ members }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetcher);

  expect(await workspaceMembers(owner, target, remote.id)).toEqual(members);
  await setWorkspaceMember(owner, target, remote.id, "u2", "admin");
  await updateAccountWorkspace(owner, target, remote.id, {
    name: "Renamed",
    description: "Scope",
  });
  await updateAccountWorkspace(owner, target, remote.id, { description: null });
  await archiveAccountWorkspace(owner, target, remote.id);
  await restoreAccountWorkspace(owner, target, remote.id);
  await deleteAccountWorkspace(owner, target, remote.id, "Renamed");

  expect(fetcher.mock.calls.map(([url, init]) => [url, (init as RequestInit).method])).toEqual([
    [
      `https://api.ork.run/api/identity/v2/organizations/${organizationId}/workspaces/${remote.id}/members`,
      "GET",
    ],
    [
      `https://api.ork.run/api/identity/v2/organizations/${organizationId}/workspaces/${remote.id}/members`,
      "PUT",
    ],
    [
      `https://api.ork.run/api/identity/v2/organizations/${organizationId}/workspaces/${remote.id}/details`,
      "PUT",
    ],
    [
      `https://api.ork.run/api/identity/v2/organizations/${organizationId}/workspaces/${remote.id}/description`,
      "PUT",
    ],
    [
      `https://api.ork.run/api/identity/v2/organizations/${organizationId}/workspaces/${remote.id}/archive`,
      "POST",
    ],
    [
      `https://api.ork.run/api/identity/v2/organizations/${organizationId}/workspaces/${remote.id}/restore`,
      "POST",
    ],
    [
      `https://api.ork.run/api/identity/v2/organizations/${organizationId}/workspaces/${remote.id}/delete`,
      "POST",
    ],
  ]);
  expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({ userId: "u2", role: "admin" });
  expect(JSON.parse(fetcher.mock.calls[2]![1].body)).toEqual({
    name: "Renamed",
    description: "Scope",
  });
  expect(JSON.parse(fetcher.mock.calls[3]![1].body)).toEqual({ description: null });
  expect(JSON.parse(fetcher.mock.calls[6]![1].body)).toEqual({ confirmation: "Renamed" });
});
