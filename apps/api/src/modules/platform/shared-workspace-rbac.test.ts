// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { ArtifactStore } from "@orkbot/adapter-kit";
import type { Actor } from "@orkbot/contracts";
import type { PrismaClient, ThreadEvents } from "@orkbot/db";
import { createRouterClient } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "./router.js";
import { createRouter } from "./router.js";

const SPACE_ID = "space-1";

function memberActor(userId = "user-member"): Actor {
  return {
    spaceId: SPACE_ID,
    userId,
    email: `${userId}@ork.test`,
    isDeploymentOwner: false,
    sharedWorkspace: true,
    workspaceRole: "member",
  };
}

function adminActor(userId = "user-admin"): Actor {
  return {
    spaceId: SPACE_ID,
    userId,
    email: `${userId}@ork.test`,
    isDeploymentOwner: false,
    sharedWorkspace: true,
    workspaceRole: "admin",
  };
}

function createRbacDeps() {
  const artifactRows = new Map<
    string,
    { id: string; rootArtifactId: string | null; botId: string; userId: string; storageKey: string }
  >();
  const removeBlob = vi.fn(async () => undefined);
  const deleteArtifact = vi.fn(async ({ where }: { where: { id: string } }) => {
    artifactRows.delete(where.id);
    return {};
  });

  const sharedBotRow = {
    id: "bot-shared",
    spaceId: SPACE_ID,
    userId: "user-creator",
    name: "Team Analyst",
    description: "Shared bot",
    instructions: "Help the team",
    instructionHistory: [],
    color: "#3EC5A8",
    avatarSet: "organic",
    avatarSeed: null,
    notifyOnFinish: true,
    replyMode: "normal",
    pinned: false,
    sectionId: null,
    archivedAt: null,
    parentBotId: null,
    memoryScope: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    thread: { id: "thread-shared", unread: false },
    runs: [],
    computer: { scope: "team" },
    voiceId: null,
    autoSpeak: false,
    modelProvider: null,
    modelId: null,
    modelConnectionId: null,
    thinkingLevel: null,
    teamChatAmbientEnabled: false,
    teamChatRules: "",
    crossSpaceCommunication: true,
    dailyCheckIns: true,
    fleetManagement: true,
    disabledBuiltinTools: [],
    webhookSecretId: null,
    spawnKey: null,
  };

  const botFindMany = vi.fn(async () => [sharedBotRow]);
  const threadReadStateFindMany = vi.fn(async () => [{ threadId: "thread-shared", unread: true }]);

  const prisma = {
    bot: {
      findMany: botFindMany,
      findFirst: vi.fn(async () => sharedBotRow),
    },
    run: { findMany: vi.fn(async () => []) },
    message: { findMany: vi.fn(async () => []) },
    threadSnooze: { findMany: vi.fn(async () => []) },
    threadReadState: { findMany: threadReadStateFindMany },
    artifact: {
      findFirst: vi.fn(async ({ where }: { where: { id?: string; rootArtifactId?: string } }) => {
        if (where.rootArtifactId) return null;
        return where.id ? (artifactRows.get(where.id) ?? null) : null;
      }),
      findMany: vi.fn(
        async ({ where }: { where: { OR?: Array<{ id?: string; rootArtifactId?: string }> } }) => {
          const ids = new Set((where.OR ?? []).flatMap((clause) => (clause.id ? [clause.id] : [])));
          return [...artifactRows.values()]
            .filter((row) => ids.has(row.id) || (row.rootArtifactId && ids.has(row.rootArtifactId)))
            .map((row) => ({
              id: row.id,
              storageKey: row.storageKey,
              botId: row.botId,
              userId: row.userId,
            }));
        },
      ),
      delete: deleteArtifact,
    },
    modelRole: { findMany: vi.fn(async () => []) },
    $queryRaw: vi.fn(async () => []),
    $executeRaw: vi.fn(async () => 0),
    $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) =>
      run({
        ...prisma,
        $queryRaw: vi.fn(async () => {
          const first = [...artifactRows.values()][0];
          return first ? [{ id: first.id }] : [];
        }),
      }),
    ),
  } as unknown as PrismaClient;

  const deps = {
    prisma,
    artifacts: { remove: removeBlob } as unknown as ArtifactStore,
    events: { notify: vi.fn(async () => undefined) } as unknown as ThreadEvents,
    jobs: { enqueue: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined) },
    env: {
      agentRuntime: "scripted",
      defaultProvider: "fake",
      defaultModel: "fake-model",
      webOrigin: "http://127.0.0.1:5173",
      screenProxySecret: "fake-test-secret",
      sandboxProvider: "fake",
    },
    dataDir: "/tmp/orkbot-shared-rbac-test",
  } as unknown as RouterDeps;

  return { deps, artifactRows, removeBlob, deleteArtifact, botFindMany, threadReadStateFindMany };
}

describe("shared workspace RBAC", () => {
  it("rejects admin-only workspace mutations with FORBIDDEN for workspace members", async () => {
    const { deps } = createRbacDeps();
    const client = createRouterClient(createRouter(deps), {
      context: { actor: memberActor() } as never,
    });

    const attempts: Array<() => Promise<unknown>> = [
      () => client.bots.create({ name: "Blocked" }),
      () => client.bots.update({ botId: "bot-1", name: "Renamed" }),
      () => client.bots.remove({ botId: "bot-1" }),
      () => client.bots.archive({ botId: "bot-1" }),
      () => client.bots.reorder({ botIds: ["bot-1"] }),
      () => client.groups.create({ name: "Group", botIds: ["bot-1", "bot-2"] }),
      () => client.groups.update({ groupId: "group-1", name: "Updated Group" }),
      () => client.groups.remove({ groupId: "group-1" }),
      () =>
        client.routines.create({
          botId: "bot-1",
          name: "Daily",
          prompt: "Check status",
          crons: ["0 9 * * *"],
        }),
      () => client.routines.update({ routineId: "routine-1", name: "Paused" }),
      () => client.routines.remove({ routineId: "routine-1" }),
      () =>
        client.mcp.servers.create({
          transport: "streamable_http",
          slug: "notion",
          name: "Notion",
          endpoint: "https://mcp.notion.com/mcp",
        }),
      () => client.mcp.servers.update({ id: "srv-1", secret: "token" }),
      () => client.mcp.servers.remove({ id: "srv-1" }),
      () => client.mcp.assignments.approve({ botId: "bot-1", serverId: "srv-1" }),
      () => client.mcp.assignments.dismiss({ botId: "bot-1", serverId: "srv-1" }),
      () => client.memory.update({ documentId: "doc-1", content: "updated" }),
      () => client.memory.remove({ documentId: "doc-1" }),
      () =>
        client.agentSkills.create({
          name: "triage",
          description: "Triage incoming requests",
        }),
      () => client.agentSkills.remove({ skillId: "skill-1" }),
      () => client.pages.rename({ pageId: "page-1", title: "Renamed" }),
      () => client.pages.remove({ pageId: "page-1" }),
      () => client.threads.clear({ botId: "bot-1" }),
      () => client.computer.stop({ botId: "bot-1" }),
      () => client.computer.reset({ botId: "bot-1" }),
    ];

    for (const attempt of attempts) {
      await expect(attempt()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("lists shared workspace bots created by teammates and overlays per-user unread state", async () => {
    const { deps, botFindMany, threadReadStateFindMany } = createRbacDeps();
    const router = createRouter(deps);

    const memberClient = createRouterClient(router, {
      context: { actor: memberActor("user-member") } as never,
    });
    const adminClient = createRouterClient(router, {
      context: { actor: adminActor("user-admin") } as never,
    });

    const memberBots = await memberClient.bots.list();
    const adminBots = await adminClient.bots.list();

    expect(memberBots).toHaveLength(1);
    expect(adminBots).toHaveLength(1);
    expect(memberBots[0]).toMatchObject({ id: "bot-shared", name: "Team Analyst", unread: true });

    expect(botFindMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { spaceId: SPACE_ID, archivedAt: null },
      }),
    );
    expect(botFindMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { spaceId: SPACE_ID, archivedAt: null },
      }),
    );
    expect(threadReadStateFindMany).toHaveBeenNthCalledWith(1, {
      where: { userId: "user-member", threadId: { in: ["thread-shared"] } },
      select: { threadId: true, unread: true },
    });
  });

  it("allows members to delete only their own uploaded artifacts while admins can delete any workspace artifact", async () => {
    const { deps, artifactRows, removeBlob, deleteArtifact } = createRbacDeps();
    const router = createRouter(deps);
    const memberClient = createRouterClient(router, {
      context: { actor: memberActor("user-member") } as never,
    });
    const adminClient = createRouterClient(router, {
      context: { actor: adminActor("user-admin") } as never,
    });

    artifactRows.set("art-other", {
      id: "art-other",
      rootArtifactId: null,
      botId: "bot-shared",
      userId: "user-other",
      storageKey: "key-other",
    });

    await expect(memberClient.artifacts.remove({ artifactId: "art-other" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(removeBlob).not.toHaveBeenCalled();
    expect(deleteArtifact).not.toHaveBeenCalled();

    await expect(adminClient.artifacts.remove({ artifactId: "art-other" })).resolves.toEqual({
      ok: true,
    });
    expect(removeBlob).toHaveBeenCalledWith("key-other", expect.anything());
    expect(deleteArtifact).toHaveBeenCalledWith({ where: { id: "art-other" } });

    artifactRows.set("art-own", {
      id: "art-own",
      rootArtifactId: null,
      botId: "bot-shared",
      userId: "user-member",
      storageKey: "key-own",
    });

    await expect(memberClient.artifacts.remove({ artifactId: "art-own" })).resolves.toEqual({
      ok: true,
    });
    expect(removeBlob).toHaveBeenCalledWith("key-own", expect.anything());
    expect(deleteArtifact).toHaveBeenCalledWith({ where: { id: "art-own" } });
  });
});
