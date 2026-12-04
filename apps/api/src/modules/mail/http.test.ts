// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { SecretStore } from "@orkbot/adapter-kit";
import type { MailOperations } from "@orkbot/adapters";
import type { PrismaClient } from "@orkbot/db";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { hashMailMcpToken, mountMailMcpHttpRoutes } from "./http.js";

function setupHttpTest() {
  const rawToken = "ork_mail_test_bearer_token_123456";
  const tokenHash = hashMailMcpToken(rawToken);
  const tokenRow = {
    id: "tok-1",
    spaceId: "space-mcp",
    userId: "user-mcp",
    tokenHash,
    lastUsedAt: null as Date | null,
  };
  const secretRow = {
    id: "sec-1",
    spaceId: "space-mcp",
    userId: "user-mcp",
    ciphertext: "cipher-1",
  };
  const accountRow = {
    id: "acc-1",
    spaceId: "space-mcp",
    userId: "user-mcp",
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
      findMany: vi.fn(async ({ where }: { where: { spaceId: string; userId: string } }) =>
        where.spaceId === accountRow.spaceId && where.userId === accountRow.userId
          ? [accountRow]
          : [],
      ),
    },
    secret: {
      findFirst: vi.fn(
        async ({ where }: { where: { id: string; spaceId: string; userId: string } }) =>
          where.id === secretRow.id &&
          where.spaceId === secretRow.spaceId &&
          where.userId === secretRow.userId
            ? secretRow
            : null,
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
});
