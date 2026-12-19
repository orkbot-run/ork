// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type {
  IntegrationPermissionMode,
  MailAccountTestResult,
  MailSendMode,
} from "@orkbot/contracts";
import { cancelResponseBody } from "@orkbot/core";
import nodemailer from "nodemailer";
import { z } from "zod";
import { buildRawEmailMessage, parseEmailSource } from "./mail-mime.js";
import type { ResolveHostname } from "./network-address.js";
import { assertSafeRemoteUrl, createSafeRemoteFetch } from "./remote-mcp.js";

const MAX_EMAIL_DOWNLOAD_BYTES = 2 * 1024 * 1024;
const IMAP_TIMEOUT_MS = 15_000;
const SMTP_TIMEOUT_MS = 15_000;
const RELAY_TIMEOUT_MS = 15_000;
const BLOCKED_SMTP_ERRNOS = new Set([
  "ETIMEDOUT",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ESOCKET",
]);

export const MailAccountSecretSchema = z.object({
  imapPassword: z.string().min(1),
  smtpPassword: z.string().optional(),
  relayApiKey: z.string().optional(),
});
export type MailAccountSecrets = z.infer<typeof MailAccountSecretSchema>;

export interface MailAccountRecord {
  id: string;
  spaceId: string;
  userId: string;
  scope?: "personal" | "organization";
  label: string;
  email: string;
  displayName: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUsername: string;
  sendMode: MailSendMode | string;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpSecure: boolean;
  smtpUsername: string | null;
  relayUrl: string | null;
  secretId: string;
  enabled: boolean;
  isDefault: boolean;
  permissionMode?: IntegrationPermissionMode;
  allowedTools?: string[];
}

export interface MailFolderSummary {
  path: string;
  name: string;
  specialUse: string | null;
  total?: number;
  unread?: number;
}

export interface MailMessageSummary {
  uid: number;
  folder: string;
  subject: string;
  from: string;
  to: string;
  date: string;
  messageId: string;
  unread: boolean;
  flagged: boolean;
  flags: string[];
}

export interface MailSearchInput {
  folder?: string;
  query?: string;
  from?: string;
  to?: string;
  subject?: string;
  since?: string;
  before?: string;
  unreadOnly?: boolean;
  limit?: number;
}

export interface MailSendInput {
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string;
  subject: string;
  body: string;
  html?: string;
  inReplyTo?: string;
  references?: string;
}

export interface MailAccountArgs<T = unknown> {
  account: MailAccountRecord;
  secrets: MailAccountSecrets;
  signal?: AbortSignal;
  input: T;
}

export interface MailOperations {
  listFolders(args: MailAccountArgs<Record<string, never>>): Promise<MailFolderSummary[]>;
  searchEmails(args: MailAccountArgs<MailSearchInput>): Promise<MailMessageSummary[]>;
  getEmail(
    args: MailAccountArgs<{ folder?: string; uid: number; maxBodyChars?: number }>,
  ): Promise<{
    uid: number;
    folder: string;
    flags: string[];
    size: number;
    subject: string;
    from: string;
    to: string;
    cc: string;
    replyTo: string;
    date: string;
    messageId: string;
    inReplyTo: string;
    references: string;
    text: string;
    html: string;
    textTruncated: boolean;
    attachments: Array<{ filename: string; contentType: string; size: number }>;
  }>;
  markEmail(
    args: MailAccountArgs<{ folder?: string; uid: number; seen?: boolean; flagged?: boolean }>,
  ): Promise<{ uid: number; folder: string; seen?: boolean; flagged?: boolean }>;
  moveEmail(
    args: MailAccountArgs<{ folder?: string; uid: number; destinationFolder: string }>,
  ): Promise<{ uid: number; folder: string; destinationFolder: string; moved: boolean }>;
  deleteEmail(
    args: MailAccountArgs<{ folder?: string; uid: number; permanent?: boolean }>,
  ): Promise<{ uid: number; folder: string; deleted: boolean; movedToTrash?: string }>;
  saveDraft(
    args: MailAccountArgs<MailSendInput>,
  ): Promise<{ status: "saved_as_draft"; folder: string; uid: number | null }>;
  sendEmail(args: MailAccountArgs<MailSendInput>): Promise<{
    status: "sent" | "saved_as_draft";
    mode: MailSendMode;
    messageId?: string;
    folder?: string;
    uid?: number | null;
    sentCopySaved?: boolean;
    note?: string;
  }>;
  testConnection(args: MailAccountArgs<Record<string, never>>): Promise<MailAccountTestResult>;
}

export interface MailClientDependencies {
  allowPrivateEndpoint?: boolean;
  fetch?: typeof globalThis.fetch;
  resolveHostname?: ResolveHostname;
  createImapClient?: (options: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
  }) => Promise<ImapClientLike>;
  createSmtpTransport?: (options: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
  }) => SmtpTransportLike;
}

export interface ImapLockLike {
  release(): void;
}

export interface ImapClientLike {
  connect(): Promise<void>;
  logout(): Promise<void>;
  close(): void;
  list(options?: { statusQuery?: { messages?: boolean; unseen?: boolean } }): Promise<
    Array<{
      path: string;
      name: string;
      specialUse?: string;
      status?: { messages?: number; unseen?: number };
    }>
  >;
  getMailboxLock(path: string): Promise<ImapLockLike>;
  search(query: Record<string, unknown>, options?: { uid?: boolean }): Promise<number[] | false>;
  fetch(
    range: string,
    query: Record<string, unknown>,
    options?: { uid?: boolean },
  ): AsyncIterable<{
    uid: number;
    flags?: Set<string>;
    envelope?: {
      subject?: string;
      date?: Date;
      messageId?: string;
      from?: Array<{ name?: string; address?: string }>;
      to?: Array<{ name?: string; address?: string }>;
    };
  }>;
  fetchOne(
    seq: string,
    query: Record<string, unknown>,
    options?: { uid?: boolean },
  ): Promise<
    | {
        uid?: number;
        flags?: Set<string>;
        size?: number;
      }
    | false
  >;
  download(
    range: string,
    part?: string,
    options?: { uid?: boolean; maxBytes?: number },
  ): Promise<{ content: AsyncIterable<Buffer | Uint8Array | string> } | false>;
  messageFlagsAdd(range: string, flags: string[], options?: { uid?: boolean }): Promise<boolean>;
  messageFlagsRemove(range: string, flags: string[], options?: { uid?: boolean }): Promise<boolean>;
  messageMove(
    range: string,
    destination: string,
    options?: { uid?: boolean },
  ): Promise<{ destination?: string } | false>;
  messageDelete(range: string, options?: { uid?: boolean }): Promise<boolean>;
  append(
    path: string,
    content: Buffer | string,
    flags?: string[],
  ): Promise<{ uid?: number; destination: string } | false>;
}

export interface SmtpTransportLike {
  verify(): Promise<unknown>;
  sendMail(message: Record<string, unknown>): Promise<{ messageId?: string }>;
  close?: () => void;
}

export function parseMailAccountSecrets(raw: string): MailAccountSecrets {
  return MailAccountSecretSchema.parse(JSON.parse(raw));
}

export function collectMailSecretValues(secrets: MailAccountSecrets): string[] {
  return [secrets.imapPassword, secrets.smtpPassword, secrets.relayApiKey].filter(
    (value): value is string => typeof value === "string" && value.length >= 3,
  );
}

function formatEnvelopeAddresses(
  entries: Array<{ name?: string; address?: string }> | undefined,
): string {
  if (!entries?.length) return "";
  return entries
    .map((item) => {
      if (item.name && item.address) return `${item.name} <${item.address}>`;
      return item.address ?? item.name ?? "";
    })
    .filter(Boolean)
    .join(", ");
}

function hostUrlForCheck(host: string, port: number): string {
  const formattedHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `https://${formattedHost}:${port}`;
}

async function assertSafeMailHost(
  host: string,
  port: number,
  deps: MailClientDependencies,
): Promise<void> {
  await assertSafeRemoteUrl(hostUrlForCheck(host, port), deps.resolveHostname, {
    allowPrivateEndpoint: deps.allowPrivateEndpoint,
  });
}

function blockedSmtpHint(error: unknown, port: number): string | undefined {
  const errObj =
    error && typeof error === "object" ? (error as { code?: unknown; message?: string }) : {};
  const code = typeof errObj.code === "string" ? errObj.code.toUpperCase() : "";
  const message = error instanceof Error ? error.message : String(error ?? "");
  const looksBlocked =
    BLOCKED_SMTP_ERRNOS.has(code) ||
    /timed?\s*out|econnrefused|ehostunreach|enetunreach|connection closed/i.test(message);
  if (!looksBlocked) return undefined;
  return `SMTP connection to port ${port} was blocked or timed out. Configure port 2525 if your provider supports it, switch outgoing mode to HTTPS Relay (port 443), or use IMAP Drafts / mail_save_draft.`;
}

function normalizeSendMode(value: string): MailSendMode {
  if (value === "http_relay" || value === "imap_draft") return value;
  return "smtp";
}

function parseIsoDateOrThrow(value: string, label: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid ${label} date: ${value}`);
  return date;
}

async function readBoundedStream(
  stream: AsyncIterable<Buffer | Uint8Array | string>,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
    const remaining = maxBytes - total;
    if (remaining <= 0) break;
    if (buf.length > remaining) {
      chunks.push(buf.subarray(0, remaining));
      total += remaining;
      break;
    }
    chunks.push(buf);
    total += buf.length;
  }
  return Buffer.concat(chunks, total);
}

async function findSpecialFolder(
  client: ImapClientLike,
  specialUse: "\\Drafts" | "\\Sent" | "\\Trash",
  fallbackNames: readonly string[],
): Promise<string | null> {
  const folders = await client.list();
  const byUse = folders.find((folder) => folder.specialUse === specialUse);
  if (byUse) return byUse.path;
  const lowered = new Set(fallbackNames.map((name) => name.toLowerCase()));
  const byName = folders.find(
    (folder) => lowered.has(folder.name.toLowerCase()) || lowered.has(folder.path.toLowerCase()),
  );
  return byName?.path ?? null;
}

async function defaultCreateImapClient(options: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}): Promise<ImapClientLike> {
  const { ImapFlow } = await import("imapflow");
  return new ImapFlow({
    host: options.host,
    port: options.port,
    secure: options.secure,
    auth: { user: options.user, pass: options.pass },
    tls: { rejectUnauthorized: true },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: IMAP_TIMEOUT_MS,
    greetingTimeout: IMAP_TIMEOUT_MS,
    socketTimeout: 25_000,
  }) as unknown as ImapClientLike;
}

function defaultCreateSmtpTransport(options: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}): SmtpTransportLike {
  return nodemailer.createTransport({
    host: options.host,
    port: options.port,
    secure: options.secure,
    requireTLS: !options.secure,
    tls: { rejectUnauthorized: true },
    auth: { user: options.user, pass: options.pass },
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: 30_000,
  });
}

export function createMailOperations(deps: MailClientDependencies = {}): MailOperations {
  const makeImap = deps.createImapClient ?? defaultCreateImapClient;
  const makeSmtp = deps.createSmtpTransport ?? defaultCreateSmtpTransport;

  async function withImap<T>(
    account: MailAccountRecord,
    secrets: MailAccountSecrets,
    work: (client: ImapClientLike) => Promise<T>,
  ): Promise<T> {
    await assertSafeMailHost(account.imapHost, account.imapPort, deps);
    const client = await makeImap({
      host: account.imapHost,
      port: account.imapPort,
      secure: account.imapSecure,
      user: account.imapUsername,
      pass: secrets.imapPassword,
    });
    await client.connect();
    try {
      return await work(client);
    } finally {
      try {
        await client.logout();
      } catch {
        client.close();
      }
    }
  }

  async function appendDraft(
    account: MailAccountRecord,
    secrets: MailAccountSecrets,
    input: MailSendInput,
  ) {
    const raw = buildRawEmailMessage({
      fromEmail: account.email,
      fromName: account.displayName || undefined,
      to: input.to,
      cc: input.cc,
      bcc: input.bcc,
      replyTo: input.replyTo,
      subject: input.subject,
      text: input.body,
      html: input.html,
      inReplyTo: input.inReplyTo,
      references: input.references,
    });
    return withImap(account, secrets, async (client) => {
      const folder = (await findSpecialFolder(client, "\\Drafts", ["Drafts", "Draft"])) ?? "Drafts";
      const appended = await client.append(folder, raw, ["\\Draft", "\\Seen"]);
      const result = appended || undefined;
      return {
        status: "saved_as_draft" as const,
        folder: result?.destination ? result.destination : folder,
        uid: typeof result?.uid === "number" ? result.uid : null,
      };
    });
  }

  async function appendSentBestEffort(
    account: MailAccountRecord,
    secrets: MailAccountSecrets,
    raw: Buffer,
  ): Promise<boolean> {
    try {
      await withImap(account, secrets, async (client) => {
        const sentFolder = await findSpecialFolder(client, "\\Sent", [
          "Sent",
          "Sent Messages",
          "Sent Items",
        ]);
        if (!sentFolder) return;
        await client.append(sentFolder, raw, ["\\Seen"]);
      });
      return true;
    } catch {
      return false;
    }
  }

  return {
    async listFolders({ account, secrets }) {
      return withImap(account, secrets, async (client) => {
        const list = await client.list({ statusQuery: { messages: true, unseen: true } });
        return list.map((folder) => ({
          path: folder.path,
          name: folder.name,
          specialUse: folder.specialUse ?? null,
          total: folder.status?.messages,
          unread: folder.status?.unseen,
        }));
      });
    },

    async searchEmails({ account, secrets, input }) {
      const folder = input.folder?.trim() || "INBOX";
      const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);
      return withImap(account, secrets, async (client) => {
        const lock = await client.getMailboxLock(folder);
        try {
          const criteria: Record<string, unknown> = {};
          if (input.unreadOnly) criteria.seen = false;
          if (input.from?.trim()) criteria.from = input.from.trim();
          if (input.to?.trim()) criteria.to = input.to.trim();
          if (input.subject?.trim()) criteria.subject = input.subject.trim();
          if (input.since?.trim()) criteria.since = parseIsoDateOrThrow(input.since, "since");
          if (input.before?.trim()) criteria.before = parseIsoDateOrThrow(input.before, "before");
          if (input.query?.trim()) {
            const q = input.query.trim();
            criteria.or = [{ subject: q }, { from: q }, { body: q }];
          }
          const searchResult = await client.search(
            Object.keys(criteria).length > 0 ? criteria : { all: true },
            { uid: true },
          );
          if (!searchResult || searchResult.length === 0) return [];
          const targetUids = searchResult.slice(-limit);
          const range = targetUids.join(",");
          const messages: MailMessageSummary[] = [];
          for await (const msg of client.fetch(
            range,
            { uid: true, flags: true, envelope: true },
            { uid: true },
          )) {
            const flags = [...(msg.flags ?? [])];
            messages.push({
              uid: msg.uid,
              folder,
              subject: msg.envelope?.subject ?? "",
              from: formatEnvelopeAddresses(msg.envelope?.from),
              to: formatEnvelopeAddresses(msg.envelope?.to),
              date: msg.envelope?.date ? msg.envelope.date.toISOString() : "",
              messageId: msg.envelope?.messageId ?? "",
              unread: !flags.includes("\\Seen"),
              flagged: flags.includes("\\Flagged"),
              flags,
            });
          }
          return messages.sort((a, b) => b.uid - a.uid);
        } finally {
          lock.release();
        }
      });
    },

    async getEmail({ account, secrets, input }) {
      const folder = input.folder?.trim() || "INBOX";
      const maxBodyChars = Math.min(Math.max(input.maxBodyChars ?? 32_000, 1_000), 64_000);
      return withImap(account, secrets, async (client) => {
        const lock = await client.getMailboxLock(folder);
        try {
          const meta = await client.fetchOne(
            String(input.uid),
            { uid: true, flags: true, size: true },
            { uid: true },
          );
          if (!meta) throw new Error(`Email UID ${input.uid} not found in ${folder}`);
          const downloaded = await client.download(String(input.uid), undefined, {
            uid: true,
            maxBytes: MAX_EMAIL_DOWNLOAD_BYTES,
          });
          const fetched = downloaded || undefined;
          if (!fetched?.content) {
            throw new Error(`Email UID ${input.uid} body not found in ${folder}`);
          }
          const raw = await readBoundedStream(fetched.content, MAX_EMAIL_DOWNLOAD_BYTES);
          const parsed = parseEmailSource(raw, maxBodyChars);
          return {
            uid: input.uid,
            folder,
            flags: [...(meta.flags ?? [])],
            size: meta.size ?? raw.byteLength,
            ...parsed,
          };
        } finally {
          lock.release();
        }
      });
    },

    async markEmail({ account, secrets, input }) {
      const folder = input.folder?.trim() || "INBOX";
      return withImap(account, secrets, async (client) => {
        const lock = await client.getMailboxLock(folder);
        try {
          const range = String(input.uid);
          if (input.seen === true) await client.messageFlagsAdd(range, ["\\Seen"], { uid: true });
          if (input.seen === false) {
            await client.messageFlagsRemove(range, ["\\Seen"], { uid: true });
          }
          if (input.flagged === true) {
            await client.messageFlagsAdd(range, ["\\Flagged"], { uid: true });
          }
          if (input.flagged === false) {
            await client.messageFlagsRemove(range, ["\\Flagged"], { uid: true });
          }
          return { uid: input.uid, folder, seen: input.seen, flagged: input.flagged };
        } finally {
          lock.release();
        }
      });
    },

    async moveEmail({ account, secrets, input }) {
      const folder = input.folder?.trim() || "INBOX";
      return withImap(account, secrets, async (client) => {
        const lock = await client.getMailboxLock(folder);
        try {
          const res = await client.messageMove(String(input.uid), input.destinationFolder, {
            uid: true,
          });
          return {
            uid: input.uid,
            folder,
            destinationFolder: input.destinationFolder,
            moved: Boolean(res),
          };
        } finally {
          lock.release();
        }
      });
    },

    async deleteEmail({ account, secrets, input }) {
      const folder = input.folder?.trim() || "INBOX";
      return withImap(account, secrets, async (client) => {
        if (!input.permanent) {
          const trash = await findSpecialFolder(client, "\\Trash", [
            "Trash",
            "Deleted",
            "Deleted Items",
            "Bin",
          ]);
          if (trash && trash.toLowerCase() !== folder.toLowerCase()) {
            const lock = await client.getMailboxLock(folder);
            try {
              const moved = await client.messageMove(String(input.uid), trash, { uid: true });
              return { uid: input.uid, folder, deleted: Boolean(moved), movedToTrash: trash };
            } finally {
              lock.release();
            }
          }
        }
        const lock = await client.getMailboxLock(folder);
        try {
          const deleted = await client.messageDelete(String(input.uid), { uid: true });
          return { uid: input.uid, folder, deleted };
        } finally {
          lock.release();
        }
      });
    },

    async saveDraft({ account, secrets, input }) {
      return appendDraft(account, secrets, input);
    },

    async sendEmail({ account, secrets, input }) {
      const mode = normalizeSendMode(account.sendMode);
      if (mode === "imap_draft") {
        const draft = await appendDraft(account, secrets, input);
        return {
          ...draft,
          mode,
          note: "Account is configured for IMAP Drafts only; message saved in Drafts.",
        };
      }

      const raw = buildRawEmailMessage({
        fromEmail: account.email,
        fromName: account.displayName || undefined,
        to: input.to,
        cc: input.cc,
        bcc: input.bcc,
        replyTo: input.replyTo,
        subject: input.subject,
        text: input.body,
        html: input.html,
        inReplyTo: input.inReplyTo,
        references: input.references,
      });

      if (mode === "http_relay") {
        if (!account.relayUrl || !secrets.relayApiKey) {
          throw new Error("HTTPS relay URL and Bearer API key are required for this account");
        }
        const safeFetch = createSafeRemoteFetch(deps.fetch, deps.resolveHostname, {
          allowPrivateEndpoint: deps.allowPrivateEndpoint,
        });
        try {
          const response = await safeFetch(account.relayUrl, {
            method: "POST",
            headers: {
              authorization: `Bearer ${secrets.relayApiKey}`,
              "content-type": "application/json",
              accept: "application/json",
            },
            body: JSON.stringify({
              from: account.displayName
                ? `${account.displayName} <${account.email}>`
                : account.email,
              fromEmail: account.email,
              fromName: account.displayName || undefined,
              to: input.to,
              cc: input.cc,
              bcc: input.bcc,
              replyTo: input.replyTo,
              subject: input.subject,
              text: input.body,
              html: input.html,
              inReplyTo: input.inReplyTo,
              references: input.references,
            }),
            signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
          });
          const bodyText = await response.text().catch(() => "");
          if (!response.ok) {
            cancelResponseBody(response);
            throw new Error(
              `HTTPS mail relay returned HTTP ${response.status}${bodyText ? `: ${bodyText.slice(0, 200)}` : ""}`,
            );
          }
          let messageId: string | undefined;
          try {
            const parsed = JSON.parse(bodyText) as { messageId?: unknown; id?: unknown };
            if (typeof parsed.messageId === "string") messageId = parsed.messageId;
            else if (typeof parsed.id === "string") messageId = parsed.id;
          } catch {
            // Relay accepted without a JSON message ID.
          }
          const sentCopySaved = await appendSentBestEffort(account, secrets, raw);
          return { status: "sent", mode, messageId, sentCopySaved };
        } finally {
          safeFetch.close();
        }
      }

      if (!account.smtpHost || !account.smtpPort) {
        throw new Error("SMTP host and port are not configured for this account");
      }
      await assertSafeMailHost(account.smtpHost, account.smtpPort, deps);
      const transport = makeSmtp({
        host: account.smtpHost,
        port: account.smtpPort,
        secure: account.smtpSecure,
        user: account.smtpUsername?.trim() || account.imapUsername,
        pass: secrets.smtpPassword || secrets.imapPassword,
      });
      try {
        const result = await transport.sendMail({
          from: account.displayName
            ? `"${account.displayName.replace(/"/g, "'")}" <${account.email}>`
            : account.email,
          to: input.to.join(", "),
          ...(input.cc?.length ? { cc: input.cc.join(", ") } : {}),
          ...(input.bcc?.length ? { bcc: input.bcc.join(", ") } : {}),
          ...(input.replyTo ? { replyTo: input.replyTo } : {}),
          subject: input.subject,
          text: input.body,
          ...(input.html ? { html: input.html } : {}),
          ...(input.inReplyTo ? { inReplyTo: input.inReplyTo } : {}),
          ...(input.references ? { references: input.references } : {}),
        });
        const sentCopySaved = await appendSentBestEffort(account, secrets, raw);
        return {
          status: "sent",
          mode: "smtp",
          messageId: result?.messageId,
          sentCopySaved,
        };
      } catch (error) {
        const hint = blockedSmtpHint(error, account.smtpPort);
        const detail = error instanceof Error ? error.message : "SMTP send failed";
        throw new Error(hint ? `${detail}. ${hint}` : detail);
      } finally {
        transport.close?.();
      }
    },

    async testConnection({ account, secrets }) {
      let imap: MailAccountTestResult["imap"];
      let draftsExists = false;
      try {
        const result = await withImap(account, secrets, async (client) => {
          const folders = await client.list();
          const hasDrafts = folders.some(
            (entry) => entry.specialUse === "\\Drafts" || entry.name.toLowerCase() === "drafts",
          );
          return { count: folders.length, hasDrafts };
        });
        draftsExists = result.hasDrafts;
        imap = { ok: true, folders: result.count };
      } catch (error) {
        imap = {
          ok: false,
          error: error instanceof Error ? error.message : "IMAP connection failed",
        };
      }

      const mode = normalizeSendMode(account.sendMode);
      let send: MailAccountTestResult["send"];
      if (mode === "imap_draft") {
        send = {
          ok: imap.ok,
          mode,
          ...(imap.ok
            ? {
                hint: draftsExists
                  ? "Drafts folder ready. Outgoing mail will be saved as IMAP drafts."
                  : "IMAP connected; Drafts folder will be created on first draft.",
              }
            : { error: "IMAP connection must succeed before saving drafts." }),
        };
      } else if (mode === "http_relay") {
        try {
          if (!account.relayUrl || !secrets.relayApiKey) {
            throw new Error("HTTPS relay URL and Bearer API key are required");
          }
          await assertSafeRemoteUrl(account.relayUrl, deps.resolveHostname, {
            allowPrivateEndpoint: deps.allowPrivateEndpoint,
          });
          send = { ok: true, mode, hint: "HTTPS relay URL and Bearer key validated." };
        } catch (error) {
          send = {
            ok: false,
            mode,
            error: error instanceof Error ? error.message : "HTTPS relay validation failed",
          };
        }
      } else {
        const port = account.smtpPort ?? 465;
        let transport: SmtpTransportLike | undefined;
        try {
          if (!account.smtpHost || !account.smtpPort) {
            throw new Error("SMTP host and port are required");
          }
          await assertSafeMailHost(account.smtpHost, account.smtpPort, deps);
          transport = makeSmtp({
            host: account.smtpHost,
            port: account.smtpPort,
            secure: account.smtpSecure,
            user: account.smtpUsername?.trim() || account.imapUsername,
            pass: secrets.smtpPassword || secrets.imapPassword,
          });
          await transport.verify();
          send = { ok: true, mode: "smtp" };
        } catch (error) {
          send = {
            ok: false,
            mode: "smtp",
            error: error instanceof Error ? error.message : "SMTP verification failed",
            hint: blockedSmtpHint(error, port),
          };
        } finally {
          transport?.close?.();
        }
      }

      return {
        ok: imap.ok && send.ok,
        imap,
        send,
      };
    },
  };
}
