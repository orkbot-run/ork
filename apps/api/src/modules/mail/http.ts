// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { createHash } from "node:crypto";
import type { SecretStore } from "@orkbot/adapter-kit";
import type { MailOperations } from "@orkbot/adapters";
import { handleMailMcpHttpRequest } from "@orkbot/adapters";
import type { PrismaClient } from "@orkbot/db";
import { runAsSystem, runAsTenant } from "@orkbot/db";
import type { Hono } from "hono";

export interface MailMcpHttpDeps {
  prisma: PrismaClient;
  secrets: SecretStore;
  allowPrivateEndpoint?: boolean;
  mailOperations?: MailOperations;
}

export function hashMailMcpToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

function parseBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^\s*Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1] ?? null;
}

export function mountMailMcpHttpRoutes(app: Hono, deps: MailMcpHttpDeps) {
  app.get("/api/mcp/mail/healthz", (c) => c.json({ ok: true, service: "ork-mail-mcp" }));

  app.all("/api/mcp/mail", async (c) => {
    const rawToken = parseBearerToken(c.req.header("authorization"));
    if (!rawToken) {
      return c.json({ error: "Unauthorized" }, 401);
    }

    const tokenHash = hashMailMcpToken(rawToken);
    const token = await runAsSystem("authenticate mail mcp bearer token", async () => {
      const row = await deps.prisma.mailMcpToken.findUnique({
        where: { tokenHash },
        select: { id: true, spaceId: true, userId: true, scope: true },
      });
      if (!row) return null;
      if (typeof deps.prisma.spaceMember?.findUnique === "function") {
        const membership = await deps.prisma.spaceMember.findUnique({
          where: { spaceId_userId: { spaceId: row.spaceId, userId: row.userId } },
          select: { space: { select: { deletingAt: true } } },
        });
        if (!membership || membership.space.deletingAt !== null) return null;
      }
      return row;
    });
    if (!token) {
      return c.json({ error: "Unauthorized" }, 401);
    }

    const mailScope =
      token.scope === "organization" ? ("organization" as const) : ("personal" as const);
    return runAsTenant({ spaceId: token.spaceId, userId: token.userId }, async () => {
      if (typeof deps.prisma.mailMcpToken.updateMany === "function") {
        await deps.prisma.mailMcpToken
          .updateMany({
            where: {
              id: token.id,
              spaceId: token.spaceId,
              ...(mailScope === "personal" ? { userId: token.userId } : {}),
            },
            data: { lastUsedAt: new Date() },
          })
          .catch(() => undefined);
      }

      return handleMailMcpHttpRequest(c.req.raw, deps, {
        spaceId: token.spaceId,
        userId: token.userId,
        mailScope,
      });
    });
  });
}
