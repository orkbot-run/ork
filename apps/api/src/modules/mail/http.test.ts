// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { SecretStore } from "@orkbot/adapter-kit";
import type { MailOperations } from "@orkbot/adapters";
import type { PrismaClient } from "@orkbot/db";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { hashMailMcpToken, mountMailMcpHttpRoutes } from "./http.js";

function setupHttpTest(opts?: {
  tokenScope?: "personal" | "organization";
  accountScope?: "personal" | "organization";
  accountUserId?: string;
}) {
  const rawToken = "ork_mail_test_bearer_token_123456";
  const tokenHash = hashMailMcpToken(rawToken);
  const tokenScope = opts?.tokenScope ?? "personal";
  const accountScope = opts?.accountScope ?? tokenScope;
  const accountUserId = opts?.accountUserId ?? "user-mcp";
  const tokenRow = {
    id: "tok-1",
    spaceId: "space-mcp",
    userId: "user-mcp",
    scope: tokenScope,
    tokenHash,
    lastUsedAt: null as Date | null,
  };
  const secretRows = [
    {
      id: "sec-1",
      spaceId: "space-mcp",
      userId: accountUserId,
      ciphertext: "cipher-1",
    },
    {
      id: "sec-other",
      spaceId: "space-mcp",
      userId: "user-mcp",
      ciphertext: "cipher-other",
    },
  ];
  const accountRow = {
    id: "acc-1",
    spaceId: "space-mcp",
    userId: accountUserId,
    scope: accountScope,
    label: "Main Inbox",
    email: "inbox@example.com",
    displayName: "Inbox",
    imapHost: "imap.example.com",
    imapPort: 993,
    imapSecure: true,
    imapUsername: "inbox@example.com",
    sendMode: "http_relay",
    smtpHost: null,
    smtpPort: null,
    smtpSecure: true,
    smtpUsername: null,
    relayUrl: "https://relay.example.com/send",
    secretId: "sec-1",
    enabled: true,
    isDefault: true,
  };
  const personalDistractor = {
    ...accountRow,
    id: "acc-personal-other",
    userId: "user-mcp",
    scope: "personal",
    label: "Personal Distractor",
    email: "personal@example.com",
    secretId: "sec-other",
  };
  const allAccounts =
    accountScope === "organization" ? [accountRow, personalDistractor] : [accountRow];

  const prisma = {
    mailMcpToken: {
      findUnique: vi.fn(async ({ where }: { where: { tokenHash: string } }) =>
        where.tokenHash === tokenRow.tokenHash ? tokenRow : null,
      ),
      updateMany: vi.fn(async ({ data }: { data: { lastUsedAt: Date } }) => {
        tokenRow.lastUsedAt = data.lastUsedAt;
        return { count: 1 };
      }),
    },
    mailAccount: {
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: {
            spaceId: string;
            userId?: string;
            scope?: string;
            OR?: Array<{ scope?: string; userId?: string }>;
          };
        }) =>
          allAccounts.filter((row) => {
            if (row.spaceId !== where.spaceId) return false;
            if (where.scope && row.scope !== where.scope) return false;
            if (where.userId && row.userId !== where.userId) return false;
            if (
              where.OR &&
              !where.OR.some(
                (branch) =>
                  (!branch.scope || row.scope === branch.scope) &&
                  (!branch.userId || row.userId === branch.userId),
              )
            ) {
              return false;
            }
            return true;
          }),
      ),
    },
    secret: {
      findFirst: vi.fn(
        async ({ where }: { where: { id: string; spaceId: string; userId?: string } }) =>
          secretRows.find(
            (row) =>
              row.id === where.id &&
              row.spaceId === where.spaceId &&
              (where.userId === undefined || row.userId === where.userId),
          ) ?? null,
      ),
    },
  } as unknown as PrismaClient;

  const secrets = {
    load: vi.fn(async () =>
      JSON.stringify({
        imapPassword: "imap-secret-password",
        relayApiKey: "relay-secret-key",
      }),
    ),
  } as unknown as SecretStore;

  const mailOperations = {
    listFolders: vi.fn(async () => [{ path: "INBOX", name: "INBOX", specialUse: "\\Inbox" }]),
    searchEmails: vi.fn(async () => []),
    getEmail: vi.fn(),
    markEmail: vi.fn(),
    moveEmail: vi.fn(),
    deleteEmail: vi.fn(),
    saveDraft: vi.fn(),
    sendEmail: vi.fn(async () => ({
      status: "sent" as const,
      mode: "http_relay" as const,
      messageId: "msg-1",
    })),
    testConnection: vi.fn(),
  } as unknown as MailOperations;

  const app = new Hono();
  mountMailMcpHttpRoutes(app, { prisma, secrets, mailOperations });

  return { app, rawToken, tokenRow, mailOperations };
}

function mcpRequest(app: Hono, body: unknown, token?: string) {
  return app.request("/api/mcp/mail", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe("mail MCP HTTP endpoint", () => {
  it("exposes healthz and enforces Bearer token authentication", async () => {
    const { app } = setupHttpTest();

    const health = await app.request("/api/mcp/mail/healthz");
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({ ok: true, service: "ork-mail-mcp" });

    const missing = await mcpRequest(app, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    expect(missing.status).toBe(401);

    const invalid = await mcpRequest(
      app,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      "ork_mail_wrong",
    );
    expect(invalid.status).toBe(401);
  });

  it("serves MCP tools/list and executes mail tools for authenticated tokens", async () => {
    const { app, rawToken, tokenRow, mailOperations } = setupHttpTest();

    const listResponse = await mcpRequest(
      app,
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
      rawToken,
    );
    expect(listResponse.status).toBe(200);
    const listPayload = (await listResponse.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    const names = listPayload.result.tools.map((tool) => tool.name);
    expect(names).toContain("mail_list_accounts");
    expect(names).toContain("mail_send_email");
    expect(tokenRow.lastUsedAt).toBeInstanceOf(Date);

    const callResponse = await mcpRequest(
      app,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "mail_list_folders",
          arguments: {},
        },
      },
      rawToken,
    );
    expect(callResponse.status).toBe(200);
    const callPayload = (await callResponse.json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect(callPayload.result.content[0]?.text).toContain("INBOX");
    expect(mailOperations.listFolders).toHaveBeenCalledTimes(1);
  });

  it("scopes organization tokens to organization mailboxes across users and excludes personal accounts", async () => {
    const { app, rawToken, mailOperations } = setupHttpTest({
      tokenScope: "organization",
      accountScope: "organization",
      accountUserId: "user-other-admin",
    });

    const listAccounts = await mcpRequest(
      app,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "mail_list_accounts", arguments: {} },
      },
      rawToken,
    );
    expect(listAccounts.status).toBe(200);
    const accountsBody = (await listAccounts.json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect(JSON.parse(accountsBody.result.content[0]!.text)).toEqual({
      accounts: [
        {
          id: "acc-1",
          scope: "organization",
          label: "Main Inbox",
          email: "inbox@example.com",
          displayName: "Inbox",
          sendMode: "http_relay",
          isDefault: true,
          permissionMode: "everything",
        },
      ],
    });

    const listFolders = await mcpRequest(
      app,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "mail_list_folders", arguments: {} },
      },
      rawToken,
    );
    expect(listFolders.status).toBe(200);
    expect(mailOperations.listFolders).toHaveBeenCalledTimes(1);
  });
});
