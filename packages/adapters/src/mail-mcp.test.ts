// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { AdapterContext, ConnectorEvent, SecretStore } from "@orkbot/adapter-kit";
import { currentDbContext, runAsTenant } from "@orkbot/db";
import { describe, expect, it, vi } from "vitest";
import type { ImapClientLike, MailAccountRecord, MailOperations } from "./mail-client.js";
import { createMailOperations } from "./mail-client.js";
import { handleMailMcpHttpRequest, MailMcpConnector, resolveMailAccount } from "./mail-mcp.js";

function makeAccount(overrides: Partial<MailAccountRecord> = {}): MailAccountRecord {
  return {
    id: "acc-1",
    spaceId: "space-1",
    userId: "user-1",
    label: "Work",
    email: "work@company.test",
    displayName: "Alice Work",
    imapHost: "imap.company.test",
    imapPort: 993,
    imapSecure: true,
    imapUsername: "work@company.test",
    sendMode: "smtp",
    smtpHost: "smtp.company.test",
    smtpPort: 465,
    smtpSecure: true,
    smtpUsername: "work@company.test",
    relayUrl: null,
    secretId: "sec-1",
    enabled: true,
    isDefault: true,
    ...overrides,
  };
}

const CONTEXT: AdapterContext = {
  operationId: "op-1",
  traceId: "trace-1",
  spaceId: "space-1",
  userId: "user-1",
  botId: "bot-1",
  signal: new AbortController().signal,
};

function makeFakeImap(
  appended: Array<{ folder: string; raw: Buffer | string }> = [],
): ImapClientLike {
  return {
    connect: vi.fn(async () => undefined),
    logout: vi.fn(async () => undefined),
    close: vi.fn(),
    list: vi.fn(async () => [
      { path: "INBOX", name: "INBOX", specialUse: "\\Inbox", status: { messages: 2, unseen: 1 } },
      { path: "Sent", name: "Sent", specialUse: "\\Sent", status: { messages: 0, unseen: 0 } },
      {
        path: "Drafts",
        name: "Drafts",
        specialUse: "\\Drafts",
        status: { messages: 0, unseen: 0 },
      },
    ]),
    getMailboxLock: vi.fn(async () => ({ release: vi.fn() })),
    search: vi.fn(async () => [101]),
    async *fetch() {
      yield {
        uid: 101,
        flags: new Set(["\\Seen"]),
        envelope: {
          subject: "Hello",
          date: new Date("2026-12-04T10:00:00Z"),
          messageId: "<101@company.test>",
          from: [{ name: "Bob", address: "bob@example.test" }],
          to: [{ address: "work@company.test" }],
        },
      };
    },
    fetchOne: vi.fn(async () => ({ uid: 101, flags: new Set(["\\Seen"]), size: 120 })),
    download: vi.fn(async () => ({
      content: (async function* () {
        yield Buffer.from("Subject: Hello\r\nFrom: bob@example.test\r\n\r\nFull body text");
      })(),
    })),
    messageFlagsAdd: vi.fn(async () => true),
    messageFlagsRemove: vi.fn(async () => true),
    messageMove: vi.fn(async () => ({ destination: "Archive" })),
    messageDelete: vi.fn(async () => true),
    append: vi.fn(async (folder, raw) => {
      appended.push({ folder, raw });
      return { destination: folder, uid: 55 };
    }),
  };
}

describe("mail-mcp & mail-client", () => {
  it("resolves multi-account targets by id, email, label, default, or sole account", () => {
    const a = makeAccount({ id: "acc-1", label: "Work", email: "work@co.test", isDefault: true });
    const b = makeAccount({
      id: "acc-2",
      label: "Support",
      email: "help@co.test",
      isDefault: false,
    });
    expect(resolveMailAccount([a, b])).toBe(a);
    expect(resolveMailAccount([a, b], "SUPPORT")).toBe(b);
    expect(resolveMailAccount([a, b], "help@co.test")).toBe(b);
    expect(resolveMailAccount([a, b], "acc-2")).toBe(b);
    expect(() => resolveMailAccount([{ ...a, isDefault: false }, b])).toThrow(/Specify 'account'/);
    expect(() => resolveMailAccount([a, { ...b, scope: "organization", isDefault: true }])).toThrow(
      /Multiple default email accounts exist \(personal and organization\)/,
    );
    expect(() => resolveMailAccount([{ ...a, enabled: false }])).toThrow(/No enabled/);
  });

  it("provides blocked-SMTP-port fallback via HTTPS relay, IMAP drafts, and port hints", async () => {
    const appended: Array<{ folder: string; raw: Buffer | string }> = [];
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ messageId: "relay-123" }), { status: 200 }),
    );
    const ops = createMailOperations({
      allowPrivateEndpoint: true,
      fetch: fetchMock as unknown as typeof fetch,
      resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
      createImapClient: async () => makeFakeImap(appended),
      createSmtpTransport: () => ({
        verify: async () => {
          const error = Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" });
          throw error;
        },
        sendMail: async () => {
          const error = Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" });
          throw error;
        },
      }),
    });

    const smtpAccount = makeAccount({ smtpPort: 465 });
    const testResult = await ops.testConnection({
      account: smtpAccount,
      secrets: { imapPassword: "pw", smtpPassword: "pw" },
      input: {},
    });
    expect(testResult.imap).toEqual({ ok: true, folders: 3 });
    expect(testResult.send.ok).toBe(false);
    expect(testResult.send.hint).toContain("HTTPS Relay");

    const relayAccount = makeAccount({
      sendMode: "http_relay",
      relayUrl: "https://relay.example.test/send",
    });
    const sent = await ops.sendEmail({
      account: relayAccount,
      secrets: { imapPassword: "pw", relayApiKey: "relay-secret" },
      input: { to: ["to@example.test"], subject: "Relay test", body: "Sent over 443" },
    });
    expect(sent).toEqual({
      status: "sent",
      mode: "http_relay",
      messageId: "relay-123",
      sentCopySaved: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, relayInit] = fetchMock.mock.calls[0] as unknown as [unknown, RequestInit];
    expect(relayInit.method).toBe("POST");
    expect(new Headers(relayInit.headers).get("authorization")).toBe("Bearer relay-secret");

    const draftAccount = makeAccount({ sendMode: "imap_draft" });
    const drafted = await ops.sendEmail({
      account: draftAccount,
      secrets: { imapPassword: "pw" },
      input: { to: ["to@example.test"], subject: "Draft only", body: "Saved in Drafts" },
    });
    expect(drafted).toMatchObject({
      status: "saved_as_draft",
      mode: "imap_draft",
      folder: "Drafts",
    });
  });

  it("blocks private IMAP hosts when allowPrivateEndpoint is false", async () => {
    const ops = createMailOperations({
      allowPrivateEndpoint: false,
      resolveHostname: async () => [{ address: "127.0.0.1", family: 4 }],
    });
    await expect(
      ops.listFolders({
        account: makeAccount({ imapHost: "127.0.0.1" }),
        secrets: { imapPassword: "pw" },
        input: {},
      }),
    ).rejects.toThrow();
  });

  it("discovers tools only with enabled accounts, redacts secrets, and serves Streamable HTTP MCP", async () => {
    const accounts = [makeAccount()];
    const prisma = {
      mailAccount: {
        findMany: vi.fn(async () => accounts),
      },
      secret: {
        findFirst: vi.fn(async () => ({ id: "sec-1", ciphertext: "enc-1" })),
      },
    } as never;
    const secrets = {
      load: vi.fn(async () => JSON.stringify({ imapPassword: "super-secret-imap-pass" })),
    } as unknown as SecretStore;

    const mailOps: MailOperations = {
      listFolders: vi.fn(async () => [{ path: "INBOX", name: "INBOX", specialUse: "\\Inbox" }]),
      searchEmails: vi.fn(async () => []),
      getEmail: vi.fn(async () => {
        throw new Error("AUTH failed for password super-secret-imap-pass");
      }),
      markEmail: vi.fn(async () => ({ uid: 1, folder: "INBOX", seen: true })),
      moveEmail: vi.fn(async () => ({
        uid: 1,
        folder: "INBOX",
        destinationFolder: "Archive",
        moved: true,
      })),
      deleteEmail: vi.fn(async () => ({ uid: 1, folder: "INBOX", deleted: true })),
      saveDraft: vi.fn(async () => ({
        status: "saved_as_draft" as const,
        folder: "Drafts",
        uid: 2,
      })),
      sendEmail: vi.fn(async () => ({
        status: "sent" as const,
        mode: "smtp" as const,
        messageId: "m-1",
      })),
      testConnection: vi.fn(async () => ({
        ok: true,
        imap: { ok: true, folders: 1 },
        send: { ok: true, mode: "smtp" as const },
      })),
    };

    const connector = new MailMcpConnector(prisma, secrets, { mailOperations: mailOps });
    const tools = await connector.discoverTools(CONTEXT);
    expect(tools).toHaveLength(9);
    const sendTool = tools.find((item) => item.name === "mail_send_email")!;
    expect(sendTool.readOnly).toBe(false);
    expect(sendTool.outgoingDraft).toMatchObject({ kind: "email" });
    expect(tools.find((item) => item.name === "mail_list_accounts")?.readOnly).toBe(true);

    // Connector executes and never exposes loaded password in errors
    const events: ConnectorEvent[] = [];
    for await (const event of connector.execute(
      {
        tool: "mail_get_email",
        args: { uid: 1 },
        executionId: "exec-1",
        route: { connectorId: "mail-mcp", toolName: "mail_get_email" },
      },
      CONTEXT,
    )) {
      events.push(event);
    }
    expect(events).toEqual([
      { type: "error", message: expect.not.stringContaining("super-secret-imap-pass") },
    ]);

    // Empty account list yields zero discovered tools
    accounts.length = 0;
    expect(await connector.discoverTools(CONTEXT)).toEqual([]);

    // Restore account and verify Streamable HTTP MCP tools/list & tools/call
    accounts.push(makeAccount());
    const initResponse = await handleMailMcpHttpRequest(
      new Request("https://server.test/api/mcp/mail", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "test-client", version: "1.0.0" },
          },
        }),
      }),
      { prisma, secrets, mailOperations: mailOps },
      { spaceId: "space-1", userId: "user-1" },
    );
    expect(initResponse.status).toBe(200);

    const listResponse = await handleMailMcpHttpRequest(
      new Request("https://server.test/api/mcp/mail", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      }),
      { prisma, secrets, mailOperations: mailOps },
      { spaceId: "space-1", userId: "user-1" },
    );
    expect(listResponse.status).toBe(200);
    const listBody = (await listResponse.json()) as { result: { tools: Array<{ name: string }> } };
    expect(listBody.result.tools.map((item) => item.name)).toContain("mail_send_email");

    const callResponse = await handleMailMcpHttpRequest(
      new Request("https://server.test/api/mcp/mail", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "mail_list_accounts",
            arguments: {},
          },
        }),
      }),
      { prisma, secrets, mailOperations: mailOps },
      { spaceId: "space-1", userId: "user-1" },
    );
    expect(callResponse.status).toBe(200);
    const callBody = (await callResponse.json()) as {
      result: { content: Array<{ type: string; text: string }> };
    };
    expect(JSON.parse(callBody.result.content[0]!.text)).toMatchObject({
      accounts: [{ id: "acc-1", email: "work@company.test" }],
    });
  });

  it("sets a tenant DB context when unscoped and preserves an existing outer context", async () => {
    const observedContexts: Array<ReturnType<typeof currentDbContext>> = [];
    const prisma = {
      mailAccount: {
        findMany: vi.fn(async () => {
          observedContexts.push(currentDbContext());
          return [];
        }),
      },
      secret: {
        findFirst: vi.fn(async () => null),
      },
    } as never;
    const secrets = {
      save: vi.fn(),
      load: vi.fn(),
      remove: vi.fn(),
    } as unknown as SecretStore;
    const connector = new MailMcpConnector(prisma, secrets);

    await connector.discoverTools(CONTEXT);
    expect(observedContexts[0]).toEqual({
      kind: "tenant",
      spaceId: CONTEXT.spaceId,
      userId: CONTEXT.userId,
      personalDeviceId: undefined,
    });

    await runAsTenant({ spaceId: "outer-space", userId: "outer-user" }, () =>
      connector.discoverTools(CONTEXT),
    );
    expect(observedContexts[1]).toEqual({
      kind: "tenant",
      spaceId: "outer-space",
      userId: "outer-user",
      personalDeviceId: undefined,
    });
  });

  it("enforces mailScope='organization' and loads org credentials owned by another admin", async () => {
    const findManyCalls: Array<unknown> = [];
    const secretWhereCalls: Array<unknown> = [];
    const orgAccount = makeAccount({
      id: "acc-org",
      userId: "user-admin",
      scope: "organization",
      label: "Team",
      email: "team@company.test",
      secretId: "sec-org",
    });
    const prisma = {
      mailAccount: {
        findMany: vi.fn(async (arg: unknown) => {
          findManyCalls.push(arg);
          return [orgAccount];
        }),
      },
      secret: {
        findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
          secretWhereCalls.push(where);
          return { id: "sec-org", ciphertext: "cipher-org" };
        }),
      },
    } as never;
    const secrets = {
      save: vi.fn(),
      load: vi.fn(async () => JSON.stringify({ imapPassword: "imap-secret-password" })),
      remove: vi.fn(),
    } as unknown as SecretStore;
    const listFolders = vi.fn(async () => [
      { path: "INBOX", name: "INBOX", specialUse: "\\Inbox" },
    ]);
    const mailOps = {
      listFolders,
    } as unknown as MailOperations;
    const connector = new MailMcpConnector(prisma, secrets, { mailOperations: mailOps });

    const orgCtx: AdapterContext = {
      ...CONTEXT,
      userId: "user-member",
      sharedWorkspace: true,
      mailScope: "organization",
    };

    const runTool = async (tool: string) => {
      const events: ConnectorEvent[] = [];
      for await (const event of connector.execute(
        {
          tool,
          args: {},
          executionId: `exec-${tool}`,
          route: { connectorId: "mail-mcp", toolName: tool },
        },
        orgCtx,
      )) {
        events.push(event);
      }
      return events;
    };

    const listedEvents = await runTool("mail_list_accounts");
    expect(findManyCalls[0]).toMatchObject({
      where: {
        AND: [
          {
            spaceId: "space-1",
            scope: "organization",
            enabled: true,
          },
          {
            OR: [{ allBots: true }, { assignments: { some: { botId: "bot-1" } } }],
          },
        ],
      },
    });
    expect(listedEvents).toEqual([
      {
        type: "result",
        data: {
          accounts: [
            {
              id: "acc-org",
              scope: "organization",
              label: "Team",
              email: "team@company.test",
              displayName: "Alice Work",
              sendMode: "smtp",
              isDefault: true,
              permissionMode: "everything",
            },
          ],
        },
      },
    ]);

    const folderEvents = await runTool("mail_list_folders");
    expect(folderEvents[0]).toMatchObject({
      type: "result",
      data: {
        account: "team@company.test",
      },
    });
    expect(secretWhereCalls[0]).toEqual({
      id: "sec-org",
      spaceId: "space-1",
    });
    expect(listFolders).toHaveBeenCalledTimes(1);
  });

  it("populates accountGroups metadata and enforces per-bot access filter on discovery and execute", async () => {
    const accounts = [
      makeAccount({ id: "acc-1", label: "Work", email: "work@company.test", isDefault: true }),
      makeAccount({ id: "acc-2", label: "Support", email: "support@company.test" }),
    ];
    const findManyCalls: Array<Record<string, unknown>> = [];
    const prisma = {
      mailAccount: {
        findMany: vi.fn(async (args: Record<string, unknown>) => {
          findManyCalls.push(args);
          return accounts;
        }),
      },
      secret: {
        findFirst: vi.fn(async () => null),
      },
    } as never;
    const connector = new MailMcpConnector(prisma, { load: vi.fn() } as unknown as SecretStore, {
      mailOperations: {
        listFolders: vi.fn(),
        searchEmails: vi.fn(),
        getEmail: vi.fn(),
        markEmail: vi.fn(),
        moveEmail: vi.fn(),
        deleteEmail: vi.fn(),
        saveDraft: vi.fn(),
        sendEmail: vi.fn(),
        testConnection: vi.fn(),
      },
    });

    const tools = await connector.discoverTools({ ...CONTEXT, botId: "bot-sales" });
    expect(findManyCalls[0]).toMatchObject({
      where: {
        AND: [
          expect.objectContaining({ spaceId: "space-1", enabled: true }),
          { OR: [{ allBots: true }, { assignments: { some: { botId: "bot-sales" } } }] },
        ],
      },
    });
    const sendTool = tools.find((item) => item.name === "mail_send_email")!;
    expect(sendTool.description).toContain("Multiple mail accounts are available");
    expect(sendTool.route?.accountGroups).toEqual([
      {
        integrationKey: "mail",
        integrationLabel: "Email",
        accountLabel: "Work <work@company.test>",
        sourceId: "work@company.test",
      },
      {
        integrationKey: "mail",
        integrationLabel: "Email",
        accountLabel: "Support <support@company.test>",
        sourceId: "support@company.test",
      },
    ]);

    const events: ConnectorEvent[] = [];
    for await (const event of connector.execute(
      {
        tool: "mail_list_accounts",
        args: {},
        executionId: "exec-filter",
        route: { connectorId: "mail-mcp", toolName: "mail_list_accounts" },
      },
      { ...CONTEXT, botId: "bot-sales" },
    )) {
      events.push(event);
    }
    expect(findManyCalls[1]).toMatchObject({
      where: {
        AND: [
          expect.objectContaining({ spaceId: "space-1", enabled: true }),
          { OR: [{ allBots: true }, { assignments: { some: { botId: "bot-sales" } } }] },
        ],
      },
    });
  });

  it("enforces per-account permissions across all 4 modes for connector and HTTP MCP", async () => {
    const accounts = [
      makeAccount({
        id: "acc-ro",
        label: "ReadOnly",
        email: "ro@company.test",
        isDefault: true,
        permissionMode: "read_only",
        allowedTools: [],
      }),
      makeAccount({
        id: "acc-wo",
        label: "WriteOnly",
        email: "wo@company.test",
        isDefault: false,
        permissionMode: "write_only",
        allowedTools: [],
      }),
      makeAccount({
        id: "acc-custom",
        label: "Custom",
        email: "custom@company.test",
        isDefault: false,
        permissionMode: "custom",
        allowedTools: ["mail_search_emails"],
      }),
      makeAccount({
        id: "acc-all",
        label: "Full",
        email: "full@company.test",
        isDefault: false,
        permissionMode: "everything",
        allowedTools: [],
      }),
    ];
    const prisma = {
      mailAccount: {
        findMany: vi.fn(async () => accounts),
      },
      secret: {
        findFirst: vi.fn(async () => ({ id: "sec-1", ciphertext: "enc-1" })),
      },
    } as never;
    const secrets = {
      load: vi.fn(async () => JSON.stringify({ imapPassword: "pw" })),
    } as unknown as SecretStore;
    const sendEmail = vi.fn(async () => ({
      status: "sent" as const,
      mode: "smtp" as const,
      messageId: "m-1",
    }));
    const searchEmails = vi.fn(async () => []);
    const listFolders = vi.fn(async () => []);
    const mailOps: MailOperations = {
      listFolders,
      searchEmails,
      getEmail: vi.fn(),
      markEmail: vi.fn(),
      moveEmail: vi.fn(),
      deleteEmail: vi.fn(),
      saveDraft: vi.fn(),
      sendEmail,
      testConnection: vi.fn(),
    };
    const connector = new MailMcpConnector(prisma, secrets, { mailOperations: mailOps });

    // Discovery attaches permissionPolicy per account and keeps mail_list_accounts.
    const discovered = await connector.discoverTools(CONTEXT);
    expect(discovered.some((t) => t.name === "mail_list_accounts")).toBe(true);
    const groups = discovered[0]!.route?.accountGroups ?? [];
    expect(groups.find((g) => g.sourceId === "ro@company.test")?.permissionPolicy).toMatchObject({
      mode: "read_only",
      blockedToolCount: 5,
      allowedToolCount: 3,
    });
    expect(groups.find((g) => g.sourceId === "wo@company.test")?.permissionPolicy).toMatchObject({
      mode: "write_only",
      blockedToolCount: 3,
      allowedToolCount: 5,
    });
    expect(
      groups.find((g) => g.sourceId === "custom@company.test")?.permissionPolicy,
    ).toMatchObject({
      mode: "custom",
      allowedToolCount: 1,
    });
    expect(
      groups.find((g) => g.sourceId === "full@company.test")?.permissionPolicy,
    ).toBeUndefined();

    const run = async (tool: string, args: Record<string, unknown>) => {
      const events: ConnectorEvent[] = [];
      for await (const event of connector.execute(
        {
          tool,
          args,
          executionId: `exec-${tool}`,
          route: { connectorId: "mail-mcp", toolName: tool },
        },
        CONTEXT,
      )) {
        events.push(event);
      }
      return events;
    };

    // mail_list_accounts still works and exposes permissionMode + blockedActions.
    const listEvents = await run("mail_list_accounts", {});
    expect(listEvents[0]).toMatchObject({
      type: "result",
      data: {
        accounts: expect.arrayContaining([
          expect.objectContaining({
            email: "ro@company.test",
            permissionMode: "read_only",
            blockedActions: expect.arrayContaining(["mail_send_email", "mail_delete_email"]),
          }),
        ]),
      },
    });

    // read_only blocks send without calling secretStore or sendEmail.
    const roDeny = await run("mail_send_email", {
      account: "ro@company.test",
      to: ["a@example.test"],
      subject: "Hi",
      body: "Body",
    });
    expect(roDeny[0]).toMatchObject({
      type: "error",
      code: "integration_permission_denied",
      message: expect.stringContaining('"Read-only"'),
    });
    expect(sendEmail).not.toHaveBeenCalled();

    // write_only blocks list_folders.
    const woDeny = await run("mail_list_folders", { account: "wo@company.test" });
    expect(woDeny[0]).toMatchObject({
      type: "error",
      code: "integration_permission_denied",
      message: expect.stringContaining('"Write-only"'),
    });
    expect(listFolders).not.toHaveBeenCalled();

    // custom allows mail_search_emails and blocks mail_list_folders.
    const customAllow = await run("mail_search_emails", { account: "custom@company.test" });
    expect(customAllow[0]).toMatchObject({ type: "result" });
    expect(searchEmails).toHaveBeenCalledTimes(1);
    const customDeny = await run("mail_list_folders", { account: "custom@company.test" });
    expect(customDeny[0]).toMatchObject({
      type: "error",
      code: "integration_permission_denied",
      message: expect.stringContaining('"Custom"'),
    });

    // everything allows sending.
    const fullAllow = await run("mail_send_email", {
      account: "full@company.test",
      to: ["a@example.test"],
      subject: "Hi",
      body: "Body",
    });
    expect(fullAllow[0]).toMatchObject({ type: "result" });
    expect(sendEmail).toHaveBeenCalledTimes(1);

    // Streamable HTTP MCP also enforces permission policy.
    const httpDeny = await handleMailMcpHttpRequest(
      new Request("https://server.test/api/mcp/mail", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "mail_send_email",
            arguments: {
              account: "ro@company.test",
              to: ["a@example.test"],
              subject: "Hi",
              body: "Body",
            },
          },
        }),
      }),
      { prisma, secrets, mailOperations: mailOps },
      { spaceId: "space-1", userId: "user-1" },
    );
    expect(httpDeny.status).toBe(200);
    const httpBody = (await httpDeny.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(httpBody.result.isError).toBe(true);
    expect(httpBody.result.content[0]!.text).toContain("Action denied by integration permissions");
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });
});
