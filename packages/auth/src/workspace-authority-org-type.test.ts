// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { randomUUID } from "node:crypto";
import type { WorkspaceProjection } from "@orkbot/contracts";
import type { PrismaClient } from "@orkbot/db";
import { describe, expect, it, vi } from "vitest";
import type { InstallationClient } from "./installation-client.js";
import type { NativeLoginIdentity } from "./native-accounts-login.js";
import { WorkspaceAuthority } from "./workspace-authority.js";

const serverId = "10000000-0000-4000-8000-000000000001";
const centralOrgId = "20000000-0000-4000-8000-000000000001";
const localOrgId = "30000000-0000-4000-8000-000000000001";
const workspaceId = "40000000-0000-4000-8000-000000000001";
const revision = "50000000-0000-4000-8000-000000000001";
const issuer = "https://accounts.example.test";

const configuration = {
  serverId,
  organizationId: centralOrgId,
  bindingVersion: 1,
  keyFingerprint: "a".repeat(64),
};

function makeProjection(
  organizationType?: "shared" | "personal",
  operationId = randomUUID(),
): WorkspaceProjection {
  return {
    serverId,
    organizationId: centralOrgId,
    ...(organizationType ? { organizationType } : {}),
    bindingVersion: 1,
    keyFingerprint: configuration.keyFingerprint,
    verifiedAt: Math.floor(Date.now() / 1000),
    expiresAt: Math.floor(Date.now() / 1000) + 300,
    workspaces: [
      {
        id: workspaceId,
        name: "Engineering",
        operationId,
        state: "provisioning",
        localOrganizationId: null,
        localWorkspaceId: null,
        permissionVersion: 1,
        members: [],
      },
    ],
  };
}

describe("WorkspaceAuthority organizationType persistence", () => {
  it("persists window organizationType in provisionWorkspace and mapWorkspace, and rejects mismatches", async () => {
    const operationId = randomUUID();
    const createdBindings: Array<Record<string, unknown>> = [];
    const upserts: unknown[] = [];
    let createdSpaceId = "space-1";

    const installation = {
      configuration: vi.fn(async () => configuration),
      signedRequest: vi.fn(async () => ({
        response: { workspace: { id: workspaceId, state: "ready" } },
      })),
    } as unknown as InstallationClient;

    const findUniqueBinding = vi.fn(async () => {
      const count = findUniqueBinding.mock.calls.length;
      if (count === 1) return null;
      if (count === 2) {
        return {
          ...createdBindings[0],
          organizationType: null,
        };
      }
      return {
        ...createdBindings[0],
        organizationType: "personal",
      };
    });

    const tx = {
      $queryRaw: vi.fn(async () => []),
      installationIdentity: {
        findUniqueOrThrow: vi.fn(async () => ({
          state: "ready",
          serverId,
          bindingVersion: 1,
          localOrganizationId: localOrgId,
        })),
        update: vi.fn(async () => ({})),
      },
      organization: { count: vi.fn(async () => 1), create: vi.fn() },
      space: {
        create: vi.fn(async ({ data }: { data: { id: string } }) => {
          createdSpaceId = data.id;
          return data;
        }),
        findUnique: vi.fn(async () => ({
          organizationId: localOrgId,
          deletingAt: null,
          admissionWorkspaceId: null,
        })),
      },
      centralWorkspaceBinding: {
        findUnique: findUniqueBinding,
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          createdBindings.push(data);
          return data;
        }),
        upsert: vi.fn(async (args: { create: unknown }) => {
          upserts.push(args);
          return args.create;
        }),
      },
    };
    const prisma = {
      $transaction: async <T>(work: (client: typeof tx) => Promise<T>) => work(tx),
    } as unknown as PrismaClient;

    const authority = new WorkspaceAuthority(prisma, installation, issuer);
    authority.window.apply(makeProjection("shared", operationId), performance.now());

    await authority.provisionWorkspace(workspaceId);
    expect(createdBindings[0]).toMatchObject({ id: workspaceId, organizationType: "shared" });
    expect(upserts[0]).toMatchObject({
      create: expect.objectContaining({ organizationType: "shared" }),
      update: { organizationType: "shared" },
    });

    await expect(authority.mapWorkspace(workspaceId, localOrgId, createdSpaceId)).rejects.toThrow(
      "Workspace authority unavailable",
    );
  });

  it("propagates login organizationType to sibling bindings with null organizationType in provisionMember", async () => {
    const operationId = randomUUID();
    const updates: unknown[] = [];
    const updateManyCalls: unknown[] = [];

    const installation = {} as InstallationClient;
    const tx = {
      $queryRaw: vi.fn(async () => []),
      centralWorkspaceBinding: {
        findUniqueOrThrow: vi.fn(async () => ({
          id: workspaceId,
          serverId,
          centralOrganizationId: centralOrgId,
          localOrganizationId: localOrgId,
          spaceId: "space-1",
          operationId,
          bindingVersion: 1,
          permissionVersion: 1,
          state: "ready",
          organizationType: null,
          validUntil: new Date(Date.now() + 60_000),
          members: [{ userId: "central-user-1", accessVersion: revision, role: "admin" }],
        })),
        update: vi.fn(async (args) => {
          updates.push(args);
          return {};
        }),
        updateMany: vi.fn(async (args) => {
          updateManyCalls.push(args);
          return { count: 2 };
        }),
      },
      member: { upsert: vi.fn(async () => ({})) },
      spaceMember: { upsert: vi.fn(async () => ({})) },
      centralWorkspaceAccess: { upsert: vi.fn(async () => ({})) },
    };
    const prisma = {
      $transaction: async <T>(work: (client: typeof tx) => Promise<T>) => work(tx),
    } as unknown as PrismaClient;

    const authority = new WorkspaceAuthority(prisma, installation, issuer);
    authority.window.apply(
      {
        serverId,
        organizationId: centralOrgId,
        organizationType: "shared",
        bindingVersion: 1,
        keyFingerprint: configuration.keyFingerprint,
        verifiedAt: Math.floor(Date.now() / 1000),
        expiresAt: Math.floor(Date.now() / 1000) + 300,
        workspaces: [
          {
            id: workspaceId,
            name: "Engineering",
            operationId,
            state: "ready",
            localOrganizationId: localOrgId,
            localWorkspaceId: "space-1",
            permissionVersion: 1,
            members: [{ userId: "central-user-1", role: "admin", accessVersion: revision }],
          },
        ],
      },
      performance.now(),
    );

    const identity: NativeLoginIdentity = {
      issuer,
      subject: "central-user-1",
      allowProvision: true,
      centralWorkspace: {
        id: workspaceId,
        spaceId: "space-1",
        organizationId: localOrgId,
        organizationType: "shared",
        revision,
        role: "admin",
      },
    };

    await authority.provisionMember("local-user-1", identity);
    expect(updates).toEqual([{ where: { id: workspaceId }, data: { organizationType: "shared" } }]);
    expect(updateManyCalls).toEqual([
      {
        where: {
          serverId,
          centralOrganizationId: centralOrgId,
          localOrganizationId: localOrgId,
          bindingVersion: 1,
          organizationType: null,
        },
        data: { organizationType: "shared" },
      },
    ]);
  });
});
