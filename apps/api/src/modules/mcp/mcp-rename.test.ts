// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { Actor } from "@orkbot/contracts";
import type { PrismaClient } from "@orkbot/db";
import { createRouterClient } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "#modules/platform/router";
import { createRouter } from "#modules/platform/router";

describe("mcp.servers.update name-only rename", () => {
  it("renames an MCP server without clearing its secret, OAuth state, slug, or health", async () => {
    const serverRow = {
      id: "srv-1",
      spaceId: "space-1",
      userId: "user-1",
      slug: "notion",
      name: "Notion",
      description: "Notion MCP",
      transport: "streamable_http",
      endpoint: "https://mcp.notion.com/mcp",
      command: null,
      args: [],
      hasArgs: false,
      env: {},
      files: {},
      headers: {},
      secretId: "sec-oauth-1",
      installId: null,
      enabled: true,
      verbatimResults: false,
      revision: 3,
      healthStatus: "ok",
      healthMessage: null,
      healthToolCount: 14,
      healthCheckedAt: new Date("2026-01-01T00:00:00Z"),
      allSpaces: true,
      allBots: true,
      availableIn: [],
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    };
    const update = vi.fn(async ({ data }: { data: { name: string } }) => {
      serverRow.name = data.name;
      return { ...serverRow };
    });
    const prisma = {
      mcpServer: {
        findFirst: vi.fn(async () => ({ id: serverRow.id })),
        update,
      },
      secret: {
        findFirst: vi.fn(async () => ({
          id: "sec-oauth-1",
          ciphertext: JSON.stringify({}),
        })),
      },
      $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(prisma),
    } as unknown as PrismaClient;

    const router = createRouter({
      prisma,
      secrets: {
        load: vi.fn(async () =>
          JSON.stringify({ oauth: { tokens: { access_token: "live-token" } } }),
        ),
        put: vi.fn(),
        delete: vi.fn(),
      },
      env: { webOrigin: "https://ork.example.com" },
    } as unknown as RouterDeps);

    const actor: Actor = {
      userId: "user-1",
      spaceId: "space-1",
      email: "user-1@example.com",
      isDeploymentOwner: false,
    };
    const client = createRouterClient(router.mcp, {
      context: { actor, signal: new AbortController().signal },
    });

    const renamed = await client.servers.update({ id: "srv-1", name: "Notion — Work" });
    expect(update).toHaveBeenCalledWith({
      where: { id: "srv-1" },
      data: { name: "Notion — Work" },
      include: expect.anything(),
    });
    expect(renamed.name).toBe("Notion — Work");
    expect(renamed.slug).toBe("notion");
    expect(renamed.health.status).toBe("ok");
    expect(renamed.health.toolCount).toBe(14);
    expect(renamed.hasSecret).toBe(true);
    expect(renamed.revision).toBe(3);
  });
});
