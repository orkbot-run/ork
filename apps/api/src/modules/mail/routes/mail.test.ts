// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { SecretStore } from "@orkbot/adapter-kit";
import type { MailOperations } from "@orkbot/adapters";
import type { Actor } from "@orkbot/contracts";
import type { PrismaClient } from "@orkbot/db";
import { createRouterClient } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";
import { hashMailMcpToken } from "#modules/mail/http";
import type { RouterDeps } from "#modules/platform/router";
import { createRouter } from "#modules/platform/router";

interface SecretRow {
  id: string;
  spaceId: string;
  userId: string;
  kind: string;
  ciphertext: string;
}

interface MailAccountRow {
  id: string;
  spaceId: string;
  userId: string;
  scope: string;
  label: string;
  email: string;
  displayName: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUsername: string;
  sendMode: string;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpSecure: boolean;
  smtpUsername: string | null;
  relayUrl: string | null;
  secretId: string;
  enabled: boolean;
  isDefault: boolean;
  allBots?: boolean;
  lastCheckedAt: Date | null;
  lastStatus: string;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MailTokenRow {
  id: string;
  spaceId: string;
  userId: string;
  scope: string;
  label: string;
  tokenPrefix: string;
  tokenHash: string;
  lastUsedAt: Date | null;
  createdAt: Date;
}

function createFakeState() {
  let seq = 0;
  const secrets = new Map<string, SecretRow>();
  const encryptedValues = new Map<string, string>();
  const accounts: MailAccountRow[] = [];
  const tokens: MailTokenRow[] = [];
  const botRows: Array<{ id: string; spaceId: string; userId: string }> = [
    { id: "bot-1", spaceId: "space-1", userId: "user-1" },
    { id: "bot-2", spaceId: "space-1", userId: "user-1" },
  ];
  const assignments: Array<{
    spaceId: string;
    userId: string;
    botId: string;
    mailAccountId: string;
  }> = [];

  const matches = <T extends Record<string, unknown>>(
    row: T,
    where: Record<string, unknown>,
  ): boolean =>
    Object.entries(where).every(([key, value]) => {
      if (key === "OR" && Array.isArray(value)) {
        return value.some((branch) => matches(row, branch as Record<string, unknown>));
      }
      if (value && typeof value === "object" && "not" in value) {
        return row[key] !== (value as { not: unknown }).not;
      }
      if (
        value &&
        typeof value === "object" &&
        "in" in value &&
        Array.isArray((value as { in: unknown }).in)
      ) {
        return (value as { in: unknown[] }).in.includes(row[key]);
      }
      return row[key] === value;
    });

  const secretDelegate = {
    count: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
      let count = 0;
      for (const row of secrets.values()) {
        if (matches(row as unknown as Record<string, unknown>, where)) count += 1;
      }
      return count;
    }),
    create: vi.fn(async ({ data }: { data: SecretRow }) => {
      const row = { ...data };
      secrets.set(row.id, row);
      return row;
    }),
    deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
      let count = 0;
      for (const [id, row] of secrets.entries()) {
        if (matches(row as unknown as Record<string, unknown>, where)) {
          secrets.delete(id);
          count += 1;
        }
      }
      return { count };
    }),
  };

  const mailAccountDelegate = {
    count: vi.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        accounts.filter((row) => matches(row as unknown as Record<string, unknown>, where)).length,
    ),
    findMany: vi.fn(
      async ({
        where,
        include,
      }: {
        where: Record<string, unknown>;
        include?: { secret?: unknown };
      }) => {
        const filtered = accounts
          .filter((row) => matches(row as unknown as Record<string, unknown>, where))
          .sort((a, b) => {
            if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
            return a.createdAt.getTime() - b.createdAt.getTime();
          });
        return filtered.map((row) => ({
          ...row,
          ...(include?.secret ? { secret: secrets.get(row.secretId) ?? null } : {}),
          assignments: assignments
            .filter((entry) => entry.mailAccountId === row.id)
            .map((entry) => ({ botId: entry.botId })),
        }));
      },
    ),
    findFirst: vi.fn(
      async ({
        where,
        include,
      }: {
        where: Record<string, unknown>;
        include?: { secret?: unknown };
      }) => {
        const found = accounts.find((row) =>
          matches(row as unknown as Record<string, unknown>, where),
        );
        if (!found) return null;
        return {
          ...found,
          ...(include?.secret ? { secret: secrets.get(found.secretId) ?? null } : {}),
          assignments: assignments
            .filter((entry) => entry.mailAccountId === found.id)
            .map((entry) => ({ botId: entry.botId })),
        };
      },
    ),
    create: vi.fn(
      async ({
        data,
      }: {
        data: Omit<
          MailAccountRow,
          "id" | "scope" | "lastCheckedAt" | "lastStatus" | "lastError" | "createdAt" | "updatedAt"
        > & { scope?: string };
      }) => {
        const scope = data.scope ?? "personal";
        const duplicate = accounts.some((row) => {
          if (row.spaceId !== data.spaceId || row.scope !== scope || row.email !== data.email) {
            return false;
          }
          return scope === "organization" ? true : row.userId === data.userId;
        });
        if (duplicate) {
          throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
        }
        seq += 1;
        const now = new Date(1_700_000_000_000 + seq * 1_000);
        const row: MailAccountRow = {
          ...data,
          scope,
          id: `mail-acc-${seq}`,
          lastCheckedAt: null,
          lastStatus: "unknown",
          lastError: null,
          createdAt: now,
          updatedAt: now,
        };
        accounts.push(row);
        return { ...row };
      },
    ),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Partial<MailAccountRow>;
      }) => {
        let count = 0;
        for (const row of accounts) {
          if (matches(row as unknown as Record<string, unknown>, where)) {
            Object.assign(row, data, { updatedAt: new Date() });
            count += 1;
          }
        }
        return { count };
      },
    ),
    update: vi.fn(
      async ({ where, data }: { where: { id: string }; data: Partial<MailAccountRow> }) => {
        const target = accounts.find((row) => row.id === where.id);
        if (!target) throw new Error("Not found");
        if (data.email) {
          const duplicate = accounts.some(
            (row) =>
              row.id !== target.id &&
              row.spaceId === target.spaceId &&
              row.scope === target.scope &&
              row.email === data.email &&
              (target.scope === "organization" || row.userId === target.userId),
          );
          if (duplicate) {
            throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
          }
        }
        Object.assign(target, data, { updatedAt: new Date() });
        return { ...target };
      },
    ),
    delete: vi.fn(async ({ where }: { where: { id: string } }) => {
      const idx = accounts.findIndex((row) => row.id === where.id);
      if (idx === -1) throw new Error("Not found");
      const [removed] = accounts.splice(idx, 1);
      return removed;
    }),
  };

  const mailMcpTokenDelegate = {
    findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
      tokens
        .filter((row) => matches(row as unknown as Record<string, unknown>, where))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((row) => ({ ...row })),
    ),
    create: vi.fn(
      async ({
        data,
      }: {
        data: Omit<MailTokenRow, "id" | "scope" | "lastUsedAt" | "createdAt"> & { scope?: string };
      }) => {
        seq += 1;
        const row: MailTokenRow = {
          ...data,
          scope: data.scope ?? "personal",
          id: `mail-tok-${seq}`,
          lastUsedAt: null,
          createdAt: new Date(1_700_000_000_000 + seq * 1_000),
        };
        tokens.push(row);
        return { ...row };
      },
    ),
    deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
      let count = 0;
      for (let i = tokens.length - 1; i >= 0; i -= 1) {
        if (matches(tokens[i]! as unknown as Record<string, unknown>, where)) {
          tokens.splice(i, 1);
          count += 1;
        }
      }
      return { count };
    }),
  };

  const emptyCountDelegate = { count: vi.fn(async () => 0) };
  const prisma = {
    secret: secretDelegate,
    botSecret: emptyCountDelegate,
    vaultCredential: emptyCountDelegate,
    organizationVaultCredential: emptyCountDelegate,
    integrationProviderConfig: emptyCountDelegate,
    mailAccount: mailAccountDelegate,
    mailMcpToken: mailMcpTokenDelegate,
    bot: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        botRows.filter((row) => matches(row as unknown as Record<string, unknown>, where)),
      ),
    },
    botMailAccount: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        assignments.filter((row) => matches(row as unknown as Record<string, unknown>, where)),
      ),
      deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        let count = 0;
        for (let i = assignments.length - 1; i >= 0; i -= 1) {
          if (matches(assignments[i]! as unknown as Record<string, unknown>, where)) {
            assignments.splice(i, 1);
            count += 1;
          }
        }
        return { count };
      }),
      createMany: vi.fn(
        async ({
          data,
        }: {
          data: Array<{ spaceId: string; userId: string; botId: string; mailAccountId: string }>;
        }) => {
          for (const row of data) {
            if (
              !assignments.some(
                (existing) =>
                  existing.botId === row.botId && existing.mailAccountId === row.mailAccountId,
              )
            ) {
              assignments.push({ ...row });
            }
          }
          return { count: data.length };
        },
      ),
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
      const secretsSnapshot = new Map(secrets);
      const accountsSnapshot = accounts.map((row) => ({ ...row }));
      try {
        return await fn(prisma);
      } catch (error) {
        secrets.clear();
        for (const [k, v] of secretsSnapshot) secrets.set(k, v);
        accounts.splice(0, accounts.length, ...accountsSnapshot);
        throw error;
      }
    },
  } as unknown as PrismaClient;

  const secretStore = {
    put: vi.fn(async (plaintext: string) => {
      seq += 1;
      const id = `sec-${seq}`;
      const ciphertext = `cipher-${seq}`;
      encryptedValues.set(ciphertext, plaintext);
      return { id, ref: id, ciphertext };
    }),
    load: vi.fn(async (ciphertext: string) => encryptedValues.get(ciphertext) ?? ""),
    delete: vi.fn(async (ciphertext: string) => {
      encryptedValues.delete(ciphertext);
    }),
  } as unknown as SecretStore;

  return { prisma, secretStore, encryptedValues, accounts, secrets, tokens };
}

function createMailClient(opts?: { mailOperations?: MailOperations }) {
  const state = createFakeState();
  const deps = {
    prisma: state.prisma,
    secrets: state.secretStore,
    mailOperations: opts?.mailOperations,
    env: {
      defaultProvider: "fake",
      defaultModel: "fake-model",
      webOrigin: "http://127.0.0.1:5173",
      screenProxySecret: "fake-secret",
      sandboxProvider: "fake",
    },
    dataDir: "/tmp/ork-mail-route-test",
  } as unknown as RouterDeps;

  const clientFor = (userId: string, spaceId = "space-1", actorOverrides?: Partial<Actor>) =>
    createRouterClient(createRouter(deps), {
      context: {
        actor: {
          userId,
          spaceId,
          email: `${userId}@orkbot.test`,
          isDeploymentOwner: false,
          ...actorOverrides,
        } satisfies Actor,
      } as never,
    }).mail;

  return { ...state, clientFor };
}

describe("mail RPC routes", () => {
  it("creates, switches default, enforces uniqueness, updates secrets, and cleans up on remove", async () => {
    const { clientFor, accounts, secrets, encryptedValues } = createMailClient();
    const alice = clientFor("user-a", "space-1");
    const bob = clientFor("user-b", "space-1");

    const first = await alice.accounts.create({
      label: "Work",
      email: "Work@Example.com",
      displayName: "Alice",
      imapHost: "imap.example.com",
      imapPort: 993,
      imapSecure: true,
      imapUsername: "work@example.com",
      imapPassword: "imap-secret-password",
      sendMode: "smtp",
      smtpHost: "smtp.example.com",
      smtpPort: 465,
      smtpSecure: true,
      smtpUsername: "work@example.com",
      smtpPassword: "smtp-secret-password",
      enabled: true,
      isDefault: false,
    });

    expect(first.email).toBe("work@example.com");
    expect(first.isDefault).toBe(true);
    expect(first.hasImapPassword).toBe(true);
    expect(first.hasSmtpPassword).toBe(true);
    expect(first.hasRelayApiKey).toBe(false);
    expect(JSON.stringify(first)).not.toContain("imap-secret-password");
    expect(JSON.stringify(first)).not.toContain("smtp-secret-password");

    await expect(
      alice.accounts.create({
        label: "Duplicate",
        email: "work@example.com",
        imapHost: "imap.example.com",
        imapUsername: "work@example.com",
        imapPassword: "imap-secret-password",
        sendMode: "imap_draft",
      }),
    ).rejects.toThrow("already configured");

    const second = await alice.accounts.create({
      label: "Relay Mail",
      email: "relay@example.com",
      imapHost: "imap.example.com",
      imapUsername: "relay@example.com",
      imapPassword: "relay-imap-password",
      sendMode: "http_relay",
      relayUrl: "https://relay.example.com/send",
      relayApiKey: "relay-bearer-secret",
      isDefault: true,
    });

    expect(second.isDefault).toBe(true);
    expect(second.hasRelayApiKey).toBe(true);

    const listedAlice = await alice.accounts.list();
    expect(listedAlice.map((item) => [item.id, item.isDefault])).toEqual([
      [second.id, true],
      [first.id, false],
    ]);
    expect(await bob.accounts.list()).toEqual([]);

    const updated = await alice.accounts.update({
      id: first.id,
      label: "Work Updated",
      imapPassword: "new-imap-password",
      sendMode: "imap_draft",
    });
    expect(updated.label).toBe("Work Updated");
    expect(updated.sendMode).toBe("imap_draft");
    expect(updated.hasImapPassword).toBe(true);
    expect(updated.hasSmtpPassword).toBe(true);
    expect(encryptedValues.size).toBe(2);

    await expect(
      alice.accounts.update({
        id: first.id,
        sendMode: "http_relay",
        relayUrl: "https://relay.example.com/send",
        relayApiKey: null,
      }),
    ).rejects.toThrow("Bearer API key");

    await alice.accounts.remove({ id: second.id });
    expect(accounts).toHaveLength(1);
    expect(secrets.size).toBe(1);
    expect(accounts[0]?.isDefault).toBe(true);
  });

  it("tests connection, updates status, and redacts leaked secret material", async () => {
    const testConnection = vi.fn(async () => ({
      ok: false,
      imap: { ok: true, folders: 5 },
      send: {
        ok: false,
        mode: "smtp" as const,
        error: "Auth failed using secret smtp-super-secret",
        hint: "Switch to HTTPS Relay or IMAP Drafts.",
      },
    }));
    const { clientFor, accounts } = createMailClient({
      mailOperations: { testConnection } as unknown as MailOperations,
    });
    const alice = clientFor("user-a", "space-1");

    const account = await alice.accounts.create({
      label: "Work",
      email: "alice@example.com",
      imapHost: "imap.example.com",
      imapUsername: "alice@example.com",
      imapPassword: "imap-super-secret",
      sendMode: "smtp",
      smtpHost: "smtp.example.com",
      smtpPort: 465,
      smtpPassword: "smtp-super-secret",
    });

    const result = await alice.accounts.test({ id: account.id });
    expect(result.ok).toBe(false);
    expect(result.send.error).not.toContain("smtp-super-secret");
    expect(result.send.error).toContain("[redacted]");
    expect(accounts[0]?.lastStatus).toBe("error");
    expect(accounts[0]?.lastError).not.toContain("smtp-super-secret");
    expect(accounts[0]?.lastCheckedAt).toBeInstanceOf(Date);
  });

  it("issues hashed Bearer MCP tokens, lists metadata, and revokes by owner", async () => {
    const { clientFor, tokens } = createMailClient();
    const alice = clientFor("user-a", "space-1");
    const bob = clientFor("user-b", "space-1");

    const issued = await alice.mcp.createToken({ label: "Claude Desktop" });
    expect(issued.bearerToken.startsWith("ork_mail_")).toBe(true);
    expect(issued.token.label).toBe("Claude Desktop");
    expect(issued.token.tokenPrefix).toBe(issued.bearerToken.slice(0, 14));
    expect(tokens[0]?.tokenHash).toBe(hashMailMcpToken(issued.bearerToken));
    expect(tokens[0]?.tokenHash).not.toBe(issued.bearerToken);

    const info = await alice.mcp.info();
    expect(info.endpointPath).toBe("/api/mcp/mail");
    expect(info.tokens).toHaveLength(1);

    await expect(bob.mcp.revokeToken({ id: issued.token.id })).rejects.toThrow("Token not found");
    await alice.mcp.revokeToken({ id: issued.token.id });
    expect((await alice.mcp.info()).tokens).toEqual([]);
  });

  it("isolates personal and organization mailboxes and restricts organization edits to admins", async () => {
    const testConnection = vi.fn(async () => ({
      ok: true,
      imap: { ok: true, folders: 3 },
      send: { ok: true, mode: "imap_draft" as const },
    }));
    const { clientFor } = createMailClient({
      mailOperations: { testConnection } as unknown as MailOperations,
    });
    const admin = clientFor("user-admin", "space-shared", {
      sharedWorkspace: true,
      workspaceRole: "admin",
    });
    const member = clientFor("user-member", "space-shared", {
      sharedWorkspace: true,
      workspaceRole: "member",
    });

    const memberPersonal = await member.accounts.create({
      scope: "personal",
      label: "Member Personal",
      email: "shared@example.com",
      imapHost: "imap.example.com",
      imapUsername: "member@example.com",
      imapPassword: "member-password",
      sendMode: "imap_draft",
    });
    expect(memberPersonal.scope).toBe("personal");
    expect(memberPersonal.isDefault).toBe(true);

    const memberPersonalToken = await member.mcp.createToken({
      scope: "personal",
      label: "Member Desktop",
    });
    expect(memberPersonalToken.token.scope).toBe("personal");

    // Same email may coexist across personal and organization scopes; defaults stay independent.
    const orgAccount = await admin.accounts.create({
      scope: "organization",
      label: "Org Support",
      email: "shared@example.com",
      imapHost: "imap.example.com",
      imapUsername: "support@example.com",
      imapPassword: "org-password",
      sendMode: "imap_draft",
    });
    expect(orgAccount.scope).toBe("organization");
    expect(orgAccount.isDefault).toBe(true);

    // Non-admin member cannot create, modify, test, remove org accounts or create/revoke org tokens.
    await expect(
      member.accounts.create({
        scope: "organization",
        label: "Rogue Org",
        email: "rogue@example.com",
        imapHost: "imap.example.com",
        imapUsername: "rogue@example.com",
        imapPassword: "pw",
        sendMode: "imap_draft",
      }),
    ).rejects.toThrow("Only workspace admins");
    await expect(member.accounts.update({ id: orgAccount.id, label: "Hacked" })).rejects.toThrow(
      "Only workspace admins",
    );
    await expect(member.accounts.test({ id: orgAccount.id })).rejects.toThrow(
      "Only workspace admins",
    );
    await expect(member.accounts.remove({ id: orgAccount.id })).rejects.toThrow(
      "Only workspace admins",
    );
    await expect(
      member.mcp.createToken({ scope: "organization", label: "Member Org Token" }),
    ).rejects.toThrow("Only workspace admins");

    const orgToken = await admin.mcp.createToken({
      scope: "organization",
      label: "Org Automation",
    });
    expect(orgToken.token.scope).toBe("organization");

    await expect(member.mcp.revokeToken({ id: orgToken.token.id })).rejects.toThrow(
      "Only workspace admins",
    );

    // Non-admins can view org mailboxes (e.g. to see what workspace bots use) without seeing org tokens.
    const memberAll = await member.accounts.list();
    expect(memberAll.map((item) => [item.id, item.scope])).toEqual([
      [memberPersonal.id, "personal"],
      [orgAccount.id, "organization"],
    ]);
    expect((await member.accounts.list({ scope: "personal" })).map((item) => item.id)).toEqual([
      memberPersonal.id,
    ]);
    expect((await member.accounts.list({ scope: "organization" })).map((item) => item.id)).toEqual([
      orgAccount.id,
    ]);
    expect((await admin.accounts.list({ scope: "personal" })).map((item) => item.id)).toEqual([]);

    expect((await member.mcp.info({ scope: "organization" })).tokens).toEqual([]);
    expect((await admin.mcp.info({ scope: "organization" })).tokens.map((item) => item.id)).toEqual(
      [orgToken.token.id],
    );
    expect((await member.mcp.info({ scope: "personal" })).tokens.map((item) => item.id)).toEqual([
      memberPersonalToken.token.id,
    ]);

    await admin.accounts.remove({ id: orgAccount.id });
    expect(await admin.accounts.list({ scope: "organization" })).toEqual([]);
  });

  it("updates per-account bot access via mail.accounts.agents and enforces admin & bot boundaries", async () => {
    const state = createFakeState();
    const router = createRouter({
      prisma: state.prisma,
      secrets: state.secretStore,
      env: { webOrigin: "https://ork.example.com", mcpAllowPrivateEndpoint: false },
    } as unknown as RouterDeps);
    const makeActorClient = (actor: Actor) =>
      createRouterClient(router.mail, {
        context: { actor, signal: new AbortController().signal },
      });
    const admin = makeActorClient({
      userId: "user-1",
      spaceId: "space-1",
      email: "user-1@example.com",
      isDeploymentOwner: false,
      sharedWorkspace: true,
      workspaceRole: "admin",
    });
    const member = makeActorClient({
      userId: "user-2",
      spaceId: "space-1",
      email: "user-2@example.com",
      isDeploymentOwner: false,
      sharedWorkspace: true,
      workspaceRole: "member",
    });

    const orgAccount = await admin.accounts.create({
      scope: "organization",
      label: "Team",
      email: "team@example.com",
      imapHost: "imap.example.com",
      imapUsername: "team@example.com",
      imapPassword: "pw",
      sendMode: "imap_draft",
    });
    expect(orgAccount.allBots).toBe(true);
    expect(orgAccount.botIds).toEqual([]);

    const restricted = await admin.accounts.agents({
      id: orgAccount.id,
      allBots: false,
      botIds: ["bot-1"],
    });
    expect(restricted.allBots).toBe(false);
    expect(restricted.botIds).toEqual(["bot-1"]);

    await expect(
      member.accounts.agents({ id: orgAccount.id, allBots: true, botIds: [] }),
    ).rejects.toThrow("Only workspace admins");

    await expect(
      admin.accounts.agents({ id: orgAccount.id, allBots: false, botIds: ["foreign-bot"] }),
    ).rejects.toThrow();

    const reopened = await admin.accounts.agents({
      id: orgAccount.id,
      allBots: true,
      botIds: [],
    });
    expect(reopened.allBots).toBe(true);
  });
});
