// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type {
  AdapterContext,
  ConnectorCall,
  ConnectorEvent,
  ConnectorProvider,
  ConnectorTool,
  SecretStore,
} from "@orkbot/adapter-kit";
import type { IntegrationPermissionPolicy } from "@orkbot/contracts";
import {
  formatIntegrationPermissionDeniedMessage,
  INTEGRATION_PERMISSION_DENIED_CODE,
  isIntegrationToolAllowed,
  normalizeIntegrationAllowedTools,
  normalizeIntegrationPermissionMode,
} from "@orkbot/contracts";
import { outgoingDraftBindingForTool } from "@orkbot/core";
import type { PrismaClient } from "@orkbot/db";
import { currentDbContext, runAsTenant } from "@orkbot/db";
import { z } from "zod";
import { redactConnectorPayload, sanitizeConnectorError } from "./connector-safety.js";
import type { MailAccountRecord, MailAccountSecrets, MailOperations } from "./mail-client.js";
import {
  collectMailSecretValues,
  createMailOperations,
  parseMailAccountSecrets,
} from "./mail-client.js";

const MAIL_CONNECTOR_ID = "mail-mcp";

const AccountRefField = z
  .string()
  .trim()
  .min(1)
  .max(320)
  .optional()
  .describe("Mail account ID, email address, or label. Omit to use your default account.");

const FolderField = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .optional()
  .describe("Mailbox folder path (defaults to INBOX).");

const UidField = z
  .union([z.number().int().positive(), z.string().regex(/^\d+$/)])
  .transform((value) => Number(value))
  .describe("Numeric IMAP UID of the message.");

const RecipientsField = z
  .union([z.string().trim().email(), z.array(z.string().trim().email()).min(1).max(50)])
  .transform((value) => (Array.isArray(value) ? value : [value]));

const OptionalRecipientsField = z
  .union([z.string().trim().email(), z.array(z.string().trim().email()).max(50)])
  .transform((value) => (Array.isArray(value) ? value : [value]))
  .optional();

const MAIL_TOOL_SCHEMAS = {
  mail_list_accounts: z.object({}),
  mail_list_folders: z.object({
    account: AccountRefField,
  }),
  mail_search_emails: z.object({
    account: AccountRefField,
    folder: FolderField,
    query: z
      .string()
      .trim()
      .max(500)
      .optional()
      .describe("Text matching subject, sender, or body."),
    from: z.string().trim().max(320).optional().describe("Filter by sender email or name."),
    to: z.string().trim().max(320).optional().describe("Filter by recipient."),
    subject: z.string().trim().max(300).optional().describe("Filter by subject substring."),
    since: z.string().trim().max(64).optional().describe("ISO date/timestamp lower bound."),
    before: z.string().trim().max(64).optional().describe("ISO date/timestamp upper bound."),
    unreadOnly: z.boolean().optional().describe("When true, return only unread messages."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe("Maximum number of messages to return (1-50, default 20)."),
  }),
  mail_get_email: z.object({
    account: AccountRefField,
    folder: FolderField,
    uid: UidField,
    maxBodyChars: z.number().int().min(1_000).max(64_000).optional(),
  }),
  mail_send_email: z.object({
    account: AccountRefField,
    to: RecipientsField.describe("Recipient email address or list of addresses."),
    cc: OptionalRecipientsField.describe("Optional CC recipient(s)."),
    bcc: OptionalRecipientsField.describe("Optional BCC recipient(s)."),
    replyTo: z.string().trim().email().optional().describe("Optional Reply-To email address."),
    subject: z.string().max(998).describe("Email subject line."),
    body: z.string().min(1).max(200_000).describe("Plain text email body."),
    html: z.string().max(400_000).optional().describe("Optional HTML email body."),
    inReplyTo: z.string().max(500).optional().describe("Optional parent Message-ID header."),
    references: z.string().max(2_000).optional().describe("Optional References header."),
  }),
  mail_save_draft: z.object({
    account: AccountRefField,
    to: RecipientsField.describe("Intended recipient email address or list."),
    cc: OptionalRecipientsField,
    bcc: OptionalRecipientsField,
    subject: z.string().max(998),
    body: z.string().min(1).max(200_000),
    html: z.string().max(400_000).optional(),
    inReplyTo: z.string().max(500).optional(),
    references: z.string().max(2_000).optional(),
  }),
  mail_mark_email: z.object({
    account: AccountRefField,
    folder: FolderField,
    uid: UidField,
    seen: z.boolean().optional().describe("true to mark read, false to mark unread."),
    flagged: z.boolean().optional().describe("true to star/flag, false to clear flag."),
  }),
  mail_move_email: z.object({
    account: AccountRefField,
    folder: FolderField,
    uid: UidField,
    destinationFolder: z.string().trim().min(1).max(256).describe("Target folder path."),
  }),
  mail_delete_email: z.object({
    account: AccountRefField,
    folder: FolderField,
    uid: UidField,
    permanent: z
      .boolean()
      .optional()
      .describe("If true, expunges directly instead of moving to Trash."),
  }),
} as const;

type MailToolName = keyof typeof MAIL_TOOL_SCHEMAS;

const MAIL_TOOL_SPECS: ReadonlyArray<{
  name: MailToolName;
  label: string;
  description: string;
  readOnly: boolean;
}> = [
  {
    name: "mail_list_accounts",
    label: "List mail accounts",
    description: "List the user's configured IMAP/SMTP email accounts, addresses, and send modes.",
    readOnly: true,
  },
  {
    name: "mail_list_folders",
    label: "List mail folders",
    description: "List mailbox folders (Inbox, Sent, Drafts, Trash, labels) with unread counts.",
    readOnly: true,
  },
  {
    name: "mail_search_emails",
    label: "Search emails",
    description: "Search emails in a mailbox folder by query, sender, recipient, subject, or date.",
    readOnly: true,
  },
  {
    name: "mail_get_email",
    label: "Read email",
    description:
      "Fetch the full headers, decoded text body, and attachment list of an email by UID.",
    readOnly: true,
  },
  {
    name: "mail_send_email",
    label: "Send email",
    description:
      "Send an email from a configured account (via SMTP, HTTPS relay, or Drafts fallback).",
    readOnly: false,
  },
  {
    name: "mail_save_draft",
    label: "Save email draft",
    description: "Save an email directly to the account's IMAP Drafts folder.",
    readOnly: false,
  },
  {
    name: "mail_mark_email",
    label: "Mark email",
    description: "Update read/unread or flagged status of an email.",
    readOnly: false,
  },
  {
    name: "mail_move_email",
    label: "Move email",
    description: "Move an email to another mailbox folder.",
    readOnly: false,
  },
  {
    name: "mail_delete_email",
    label: "Delete email",
    description: "Move an email to Trash, or permanently delete it when permanent is true.",
    readOnly: false,
  },
];

class MailPermissionDeniedError extends Error {
  readonly code = INTEGRATION_PERMISSION_DENIED_CODE;
  constructor(message: string) {
    super(message);
    this.name = "MailPermissionDeniedError";
  }
}

function mailAccountPermissionPolicy(account: MailAccountRecord): IntegrationPermissionPolicy {
  return {
    permissionMode: normalizeIntegrationPermissionMode(account.permissionMode),
    allowedTools: normalizeIntegrationAllowedTools(account.allowedTools),
  };
}

function normalizeMailScope(value: string | null | undefined): "personal" | "organization" {
  return value === "organization" ? "organization" : "personal";
}

export function resolveMailAccount(
  accounts: readonly MailAccountRecord[],
  accountRef?: string,
): MailAccountRecord {
  const enabled = accounts.filter((account) => account.enabled);
  if (enabled.length === 0) {
    throw new Error("No enabled email accounts are configured in Settings -> Mail.");
  }
  if (!accountRef?.trim()) {
    const defaults = enabled.filter((account) => account.isDefault);
    if (defaults.length === 1) return defaults[0]!;
    if (defaults.length > 1) {
      const summary = defaults
        .map((item) => `${item.label} <${item.email}> [${normalizeMailScope(item.scope)}]`)
        .join(", ");
      throw new Error(
        `Multiple default email accounts exist (personal and organization). Specify 'account': ${summary}`,
      );
    }
    if (enabled.length === 1) return enabled[0]!;
    const summary = enabled
      .map((item) => `${item.label} <${item.email}> [${normalizeMailScope(item.scope)}]`)
      .join(", ");
    throw new Error(
      `Multiple email accounts exist and none is marked default. Specify 'account': ${summary}`,
    );
  }
  const needle = accountRef.trim().toLowerCase();
  const matched =
    enabled.find((item) => item.id === accountRef.trim()) ??
    enabled.find((item) => item.email.toLowerCase() === needle) ??
    enabled.find((item) => item.label.toLowerCase() === needle);
  if (!matched) {
    const summary = enabled
      .map((item) => `${item.label} <${item.email}> [${normalizeMailScope(item.scope)}]`)
      .join(", ");
    throw new Error(`Mail account '${accountRef}' not found. Available: ${summary}`);
  }
  return matched;
}

function withMailTenant<T>(
  scope: { spaceId: string; userId: string },
  fn: () => Promise<T>,
): Promise<T> {
  if (currentDbContext()) return fn();
  return runAsTenant({ spaceId: scope.spaceId, userId: scope.userId }, fn);
}

async function listMailAccounts(
  prisma: PrismaClient,
  scope: {
    spaceId: string;
    userId: string;
    mailScope?: "personal" | "organization";
    botId?: string;
  },
): Promise<MailAccountRecord[]> {
  const scopeWhere =
    scope.mailScope === "organization"
      ? { spaceId: scope.spaceId, scope: "organization", enabled: true }
      : scope.mailScope === "personal"
        ? { spaceId: scope.spaceId, userId: scope.userId, scope: "personal", enabled: true }
        : {
            spaceId: scope.spaceId,
            enabled: true,
            OR: [{ scope: "personal", userId: scope.userId }, { scope: "organization" }],
          };
  const where = scope.botId
    ? {
        AND: [
          scopeWhere,
          { OR: [{ allBots: true }, { assignments: { some: { botId: scope.botId } } }] },
        ],
      }
    : scopeWhere;
  return (await withMailTenant(scope, () =>
    prisma.mailAccount.findMany({
      where,
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
      select: {
        id: true,
        spaceId: true,
        userId: true,
        scope: true,
        label: true,
        email: true,
        displayName: true,
        imapHost: true,
        imapPort: true,
        imapSecure: true,
        imapUsername: true,
        sendMode: true,
        smtpHost: true,
        smtpPort: true,
        smtpSecure: true,
        smtpUsername: true,
        relayUrl: true,
        secretId: true,
        enabled: true,
        isDefault: true,
        permissionMode: true,
        allowedTools: true,
      },
    }),
  )) as MailAccountRecord[];
}

async function loadAccountSecrets(
  prisma: PrismaClient,
  secretStore: SecretStore,
  account: MailAccountRecord,
  signal?: AbortSignal,
): Promise<{ secrets: MailAccountSecrets; rawValues: string[] }> {
  const scope = normalizeMailScope(account.scope);
  const row = await withMailTenant({ spaceId: account.spaceId, userId: account.userId }, () =>
    prisma.secret.findFirst({
      where: {
        id: account.secretId,
        spaceId: account.spaceId,
        ...(scope === "personal" ? { userId: account.userId } : {}),
      },
      select: { id: true, ciphertext: true },
    }),
  );
  if (!row) throw new Error(`Missing encrypted credentials for mail account ${account.email}`);
  const plaintext = await secretStore.load(row.ciphertext, { recordId: row.id, signal });
  const parsed = parseMailAccountSecrets(plaintext);
  return { secrets: parsed, rawValues: collectMailSecretValues(parsed) };
}

async function executeMailToolCall(
  prisma: PrismaClient,
  secretStore: SecretStore,
  mailOps: MailOperations,
  scope: {
    spaceId: string;
    userId: string;
    mailScope?: "personal" | "organization";
    botId?: string;
    signal?: AbortSignal;
  },
  toolName: string,
  rawArgs: unknown,
): Promise<{ data: unknown; secretValues: string[] }> {
  if (!(toolName in MAIL_TOOL_SCHEMAS)) {
    throw new Error(`Unknown mail tool: ${toolName}`);
  }
  const typedName = toolName as MailToolName;
  const parsedArgs = MAIL_TOOL_SCHEMAS[typedName].parse(rawArgs ?? {});
  const accounts = await listMailAccounts(prisma, scope);

  if (typedName === "mail_list_accounts") {
    return {
      secretValues: [],
      data: {
        accounts: accounts.map((account) => {
          const policy = mailAccountPermissionPolicy(account);
          const blockedActions = MAIL_TOOL_SPECS.filter(
            (spec) =>
              spec.name !== "mail_list_accounts" &&
              !isIntegrationToolAllowed({ name: spec.name, readOnly: spec.readOnly }, policy),
          ).map((spec) => spec.name);
          return {
            id: account.id,
            scope: normalizeMailScope(account.scope),
            label: account.label,
            email: account.email,
            displayName: account.displayName,
            sendMode: account.sendMode,
            isDefault: account.isDefault,
            permissionMode: policy.permissionMode,
            ...(blockedActions.length > 0 ? { blockedActions } : {}),
          };
        }),
      },
    };
  }

  const accountRef = "account" in parsedArgs ? parsedArgs.account : undefined;
  const account = resolveMailAccount(accounts, accountRef);
  const spec = MAIL_TOOL_SPECS.find((candidate) => candidate.name === typedName);
  const policy = mailAccountPermissionPolicy(account);
  if (spec && !isIntegrationToolAllowed({ name: typedName, readOnly: spec.readOnly }, policy)) {
    throw new MailPermissionDeniedError(
      formatIntegrationPermissionDeniedMessage({
        integrationName: "Email",
        accountLabel: `${account.label} <${account.email}>`,
        toolName: typedName,
        mode: policy.permissionMode,
      }),
    );
  }
  const { secrets, rawValues } = await loadAccountSecrets(
    prisma,
    secretStore,
    account,
    scope.signal,
  );
  const ctx = { account, secrets, signal: scope.signal };

  try {
    switch (typedName) {
      case "mail_list_folders": {
        const folders = await mailOps.listFolders({ ...ctx, input: {} });
        return {
          secretValues: rawValues,
          data: { account: account.email, folders },
        };
      }
      case "mail_search_emails": {
        const args = parsedArgs as z.infer<typeof MAIL_TOOL_SCHEMAS.mail_search_emails>;
        const messages = await mailOps.searchEmails({ ...ctx, input: args });
        return {
          secretValues: rawValues,
          data: { account: account.email, count: messages.length, messages },
        };
      }
      case "mail_get_email": {
        const args = parsedArgs as z.infer<typeof MAIL_TOOL_SCHEMAS.mail_get_email>;
        const message = await mailOps.getEmail({ ...ctx, input: args });
        return {
          secretValues: rawValues,
          data: { account: account.email, ...message },
        };
      }
      case "mail_send_email": {
        const args = parsedArgs as z.infer<typeof MAIL_TOOL_SCHEMAS.mail_send_email>;
        const result = await mailOps.sendEmail({ ...ctx, input: args });
        return {
          secretValues: rawValues,
          data: { account: account.email, ...result },
        };
      }
      case "mail_save_draft": {
        const args = parsedArgs as z.infer<typeof MAIL_TOOL_SCHEMAS.mail_save_draft>;
        const result = await mailOps.saveDraft({ ...ctx, input: args });
        return {
          secretValues: rawValues,
          data: { account: account.email, ...result },
        };
      }
      case "mail_mark_email": {
        const args = parsedArgs as z.infer<typeof MAIL_TOOL_SCHEMAS.mail_mark_email>;
        const result = await mailOps.markEmail({ ...ctx, input: args });
        return {
          secretValues: rawValues,
          data: { account: account.email, ...result },
        };
      }
      case "mail_move_email": {
        const args = parsedArgs as z.infer<typeof MAIL_TOOL_SCHEMAS.mail_move_email>;
        const result = await mailOps.moveEmail({ ...ctx, input: args });
        return {
          secretValues: rawValues,
          data: { account: account.email, ...result },
        };
      }
      case "mail_delete_email": {
        const args = parsedArgs as z.infer<typeof MAIL_TOOL_SCHEMAS.mail_delete_email>;
        const result = await mailOps.deleteEmail({ ...ctx, input: args });
        return {
          secretValues: rawValues,
          data: { account: account.email, ...result },
        };
      }
    }
  } catch (error) {
    throw new Error(sanitizeConnectorError(error, rawValues));
  }
}

export class MailMcpConnector implements ConnectorProvider {
  private readonly mailOps: MailOperations;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly secrets: SecretStore,
    options: { allowPrivateEndpoint?: boolean; mailOperations?: MailOperations } = {},
  ) {
    this.mailOps =
      options.mailOperations ??
      createMailOperations({ allowPrivateEndpoint: options.allowPrivateEndpoint });
  }

  describe() {
    return {
      id: MAIL_CONNECTOR_ID,
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { discover: true, oauth: false, secretsBrokered: true },
    };
  }

  async discoverTools(context: AdapterContext): Promise<ConnectorTool[]> {
    const accounts = await listMailAccounts(this.prisma, {
      spaceId: context.spaceId,
      userId: context.userId,
      mailScope: context.mailScope,
      botId: context.botId,
    });
    if (accounts.length === 0) return [];
    const accountsSummary = accounts
      .map(
        (item) =>
          `${item.label} <${item.email}> [${normalizeMailScope(item.scope)}]${item.isDefault ? " [default]" : ""} (${item.sendMode})`,
      )
      .join(", ");
    const accountGroups = accounts.map((item) => {
      const policy = mailAccountPermissionPolicy(item);
      const actionSpecs = MAIL_TOOL_SPECS.filter((spec) => spec.name !== "mail_list_accounts");
      const allowedCount = actionSpecs.filter((spec) =>
        isIntegrationToolAllowed({ name: spec.name, readOnly: spec.readOnly }, policy),
      ).length;
      const blockedTools = actionSpecs
        .filter(
          (spec) => !isIntegrationToolAllowed({ name: spec.name, readOnly: spec.readOnly }, policy),
        )
        .map((spec) => spec.name);
      return {
        integrationKey: "mail",
        integrationLabel: "Email",
        accountLabel: `${item.label} <${item.email}>`,
        sourceId: item.email,
        ...(policy.permissionMode !== "everything"
          ? {
              permissionPolicy: {
                mode: policy.permissionMode,
                blockedTools,
                blockedToolCount: blockedTools.length,
                allowedToolCount: allowedCount,
              },
            }
          : {}),
      };
    });

    const visibleSpecs = MAIL_TOOL_SPECS.filter(
      (spec) =>
        spec.name === "mail_list_accounts" ||
        accounts.some((account) =>
          isIntegrationToolAllowed(
            { name: spec.name, readOnly: spec.readOnly },
            mailAccountPermissionPolicy(account),
          ),
        ),
    );

    return visibleSpecs.map((spec) => {
      const schema = MAIL_TOOL_SCHEMAS[spec.name];
      const description =
        spec.name === "mail_list_accounts"
          ? `${spec.description} Configured: ${accountsSummary}`
          : accounts.length > 1
            ? `${spec.description} Multiple mail accounts are available; specify the account parameter once the target mailbox is clear.`
            : spec.description;
      return {
        name: spec.name,
        label: spec.label,
        description,
        inputSchema: z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>,
        readOnly: spec.readOnly,
        ...(spec.name === "mail_send_email"
          ? { outgoingDraft: outgoingDraftBindingForTool("mail_send_email") }
          : {}),
        route: {
          connectorId: MAIL_CONNECTOR_ID,
          resourceId: "mail",
          toolName: spec.name,
          accountGroups,
        },
      };
    });
  }

  async *execute(call: ConnectorCall, context: AdapterContext): AsyncIterable<ConnectorEvent> {
    const toolName = call.route?.toolName ?? call.tool;
    try {
      const { data, secretValues } = await executeMailToolCall(
        this.prisma,
        this.secrets,
        this.mailOps,
        {
          spaceId: context.spaceId,
          userId: context.userId,
          mailScope: context.mailScope,
          botId: context.botId,
          signal: context.signal,
        },
        toolName,
        call.args,
      );
      yield { type: "result", data: redactConnectorPayload(data, secretValues) };
    } catch (error) {
      if (error instanceof MailPermissionDeniedError) {
        yield {
          type: "error",
          code: error.code,
          message: error.message,
        };
        return;
      }
      yield {
        type: "error",
        message: sanitizeConnectorError(error),
      };
    }
  }
}

export async function handleMailMcpHttpRequest(
  request: Request,
  deps: {
    prisma: PrismaClient;
    secrets: SecretStore;
    allowPrivateEndpoint?: boolean;
    mailOperations?: MailOperations;
  },
  scope: { spaceId: string; userId: string; mailScope?: "personal" | "organization" },
): Promise<Response> {
  const mailOps =
    deps.mailOperations ??
    createMailOperations({ allowPrivateEndpoint: deps.allowPrivateEndpoint });
  const server = new McpServer({ name: "ork-mail-mcp", version: "1.0.0" });

  for (const spec of MAIL_TOOL_SPECS) {
    const schema = MAIL_TOOL_SCHEMAS[spec.name];
    server.registerTool(
      spec.name,
      {
        title: spec.label,
        description: spec.description,
        inputSchema: schema,
        annotations: { readOnlyHint: spec.readOnly },
      },
      async (args: unknown) => {
        try {
          const { data, secretValues } = await executeMailToolCall(
            deps.prisma,
            deps.secrets,
            mailOps,
            {
              spaceId: scope.spaceId,
              userId: scope.userId,
              mailScope: scope.mailScope,
              signal: request.signal,
            },
            spec.name,
            args,
          );
          const safe = redactConnectorPayload(data, secretValues);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(safe) }],
          };
        } catch (error) {
          return {
            isError: true,
            content: [{ type: "text" as const, text: sanitizeConnectorError(error) }],
          };
        }
      },
    );
  }

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close().catch(() => undefined);
  }
}
