// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { Actor } from "@orkbot/contracts";
import type { PrismaClient } from "@orkbot/db";
import { createRouterClient } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "#modules/platform/router";
import { createRouter } from "#modules/platform/router";

vi.mock("@orkbot/db", async () => {
  const actual = await vi.importActual<typeof import("@orkbot/db")>("@orkbot/db");
  return {
    ...actual,
    recordAuditEvent: vi.fn(async () => undefined),
    runAsSystem: vi.fn(async (_reason: string, fn: () => unknown) => fn()),
  };
});

function fixture(options: { managed: boolean; memberRole?: string }) {
  const org = { id: "org-1", name: "Acme", defaultChatLanguage: null as string | null };
  const prisma = {
    centralWorkspaceBinding: {
      findUnique: vi.fn(async () => (options.managed ? { id: "cw-1", state: "ready" } : null)),
      findFirst: vi.fn(async () => (options.managed ? { id: "cw-1", state: "ready" } : null)),
    },
    space: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === "space-1" ? { organizationId: org.id, organization: { ...org } } : null,
      ),
    },
    member: {
      findFirst: vi.fn(async () => ({ role: options.memberRole ?? "owner" })),
    },
    organization: {
      update: vi.fn(async ({ data }: { data: { defaultChatLanguage: string | null } }) => {
        org.defaultChatLanguage = data.defaultChatLanguage;
        return { id: org.id, defaultChatLanguage: org.defaultChatLanguage };
      }),
    },
  } as unknown as PrismaClient;

  const router = createRouter({
    prisma,
    env: { webOrigin: "https://ork.example.com" },
  } as unknown as RouterDeps);

  const clientFor = (
    actor: Omit<Actor, "email" | "isDeploymentOwner"> &
      Partial<Pick<Actor, "email" | "isDeploymentOwner">>,
  ) =>
    createRouterClient(router.organizations, {
      context: {
        actor: {
          ...actor,
          email: actor.email ?? `${actor.userId}@example.com`,
          isDeploymentOwner: actor.isDeploymentOwner ?? false,
        },
        signal: new AbortController().signal,
      },
    });

  return { org, prisma, clientFor };
}

describe("organizations generalSettings", () => {
  it("reads and updates defaultChatLanguage for a managed workspace admin and resets to null", async () => {
    const f = fixture({ managed: true });
    const admin = f.clientFor({
      userId: "u-admin",
      spaceId: "space-1",
      sharedWorkspace: true,
      workspaceRole: "admin",
    });

    expect(await admin.generalSettings()).toEqual({
      organizationId: "org-1",
      name: "Acme",
      defaultChatLanguage: null,
      canManage: true,
    });

    expect(
      await admin.updateGeneralSettings({ organizationId: "org-1", defaultChatLanguage: "pl" }),
    ).toEqual({
      organizationId: "org-1",
      defaultChatLanguage: "pl",
    });
    expect((await admin.generalSettings()).defaultChatLanguage).toBe("pl");

    expect(await admin.updateGeneralSettings({ defaultChatLanguage: null })).toEqual({
      organizationId: "org-1",
      defaultChatLanguage: null,
    });
    expect(f.org.defaultChatLanguage).toBeNull();
  });

  it("allows local org owners/admins and rejects non-admin members and mismatched org IDs", async () => {
    const f = fixture({ managed: false, memberRole: "admin" });
    const admin = f.clientFor({ userId: "u-admin", spaceId: "space-1" });
    expect(await admin.updateGeneralSettings({ defaultChatLanguage: "de" })).toEqual({
      organizationId: "org-1",
      defaultChatLanguage: "de",
    });
    await expect(
      admin.updateGeneralSettings({ organizationId: "other-org", defaultChatLanguage: "en" }),
    ).rejects.toThrow();

    const memberFixture = fixture({ managed: false, memberRole: "member" });
    const localMember = memberFixture.clientFor({ userId: "u-member", spaceId: "space-1" });
    expect((await localMember.generalSettings()).canManage).toBe(false);
    await expect(localMember.updateGeneralSettings({ defaultChatLanguage: "fr" })).rejects.toThrow(
      "Only organization admins",
    );

    const sharedMember = f.clientFor({
      userId: "u-member",
      spaceId: "space-1",
      sharedWorkspace: true,
      workspaceRole: "member",
    });
    expect((await sharedMember.generalSettings()).canManage).toBe(false);
    await expect(sharedMember.updateGeneralSettings({ defaultChatLanguage: "fr" })).rejects.toThrow(
      "Only workspace admins",
    );
  });
});
