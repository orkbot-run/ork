// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { randomBytes } from "node:crypto";
import type { MailAccountRecord, MailAccountSecrets } from "@orkbot/adapters";
import {
  collectMailSecretValues,
  createMailOperations,
  MailAccountSecretSchema,
  parseMailAccountSecrets,
  persistPreparedSecret,
  redactConnectorPayload,
  sanitizeConnectorError,
} from "@orkbot/adapters";
import type {
  Actor,
  MailAccount,
  MailAccountScope,
  MailAccountStatus,
  MailAccountTestResult,
  MailMcpToken,
  MailSendMode,
} from "@orkbot/contracts";
import {
  normalizeIntegrationAllowedTools,
  normalizeIntegrationPermissionMode,
} from "@orkbot/contracts";
import {
  canManageWorkspace,
  IsolationError,
  isUniqueViolation,
  workspaceOwnerWhere,
} from "@orkbot/db";
import { ORPCError } from "@orpc/server";
import { hashMailMcpToken } from "#modules/mail/http";
import { mayUsePrivateEndpoint } from "#modules/mcp/mcp-servers";
import type { RouterContext } from "#modules/platform/routes/context";
import { computerContext, requireWorkspaceAdmin } from "#modules/platform/routes/shared";

interface MailAccountRowWithSecret {
  id: string;
  spaceId: string;
  userId: string;
  scope?: string;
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
  assignments?: Array<{ botId: string }>;
  permissionMode?: string;
  allowedTools?: unknown;
  lastCheckedAt: Date | null;
  lastStatus: string;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
  secret?: { id: string; ciphertext: string } | null;
}

interface SecretFlags {
  hasImapPassword: boolean;
  hasSmtpPassword: boolean;
  hasRelayApiKey: boolean;
}

function normalizeSendMode(value: string): MailSendMode {
  if (value === "http_relay" || value === "imap_draft") return value;
  return "smtp";
}

function normalizeMailScope(value: string | undefined): MailAccountScope {
  return value === "organization" ? "organization" : "personal";
}

function scopeDefaultWhere(actor: Actor, scope: MailAccountScope) {
  return scope === "organization"
    ? { spaceId: actor.spaceId, scope: "organization" }
    : { spaceId: actor.spaceId, userId: actor.userId, scope: "personal" };
}

function normalizeAccountStatus(value: string): MailAccountStatus {
  if (value === "ok" || value === "error") return value;
  return "unknown";
}

function secretFlagsFromSecrets(secrets: MailAccountSecrets | null): SecretFlags {
  return {
    hasImapPassword: Boolean(secrets?.imapPassword),
    hasSmtpPassword: Boolean(secrets?.smtpPassword),
    hasRelayApiKey: Boolean(secrets?.relayApiKey),
  };
}

function toMailAccountDto(row: MailAccountRowWithSecret, flags: SecretFlags): MailAccount {
  return {
    id: row.id,
    spaceId: row.spaceId,
    scope: normalizeMailScope(row.scope),
    label: row.label,
    email: row.email,
    displayName: row.displayName,
    imapHost: row.imapHost,
    imapPort: row.imapPort,
    imapSecure: row.imapSecure,
    imapUsername: row.imapUsername,
    sendMode: normalizeSendMode(row.sendMode),
    smtpHost: row.smtpHost,
    smtpPort: row.smtpPort,
    smtpSecure: row.smtpSecure,
    smtpUsername: row.smtpUsername,
    relayUrl: row.relayUrl,
    hasImapPassword: flags.hasImapPassword,
    hasSmtpPassword: flags.hasSmtpPassword,
    hasRelayApiKey: flags.hasRelayApiKey,
    enabled: row.enabled,
    isDefault: row.isDefault,
    allBots: row.allBots ?? true,
    botIds: (row.assignments ?? []).map((item) => item.botId),
    permissionMode: normalizeIntegrationPermissionMode(row.permissionMode),
    allowedTools: normalizeIntegrationAllowedTools(row.allowedTools),
    lastCheckedAt: row.lastCheckedAt ? row.lastCheckedAt.toISOString() : null,
    lastStatus: normalizeAccountStatus(row.lastStatus),
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toMailAccountRecord(row: MailAccountRowWithSecret): MailAccountRecord {
  return {
    id: row.id,
    spaceId: row.spaceId,
    userId: row.userId,
    scope: normalizeMailScope(row.scope),
    label: row.label,
    email: row.email,
    displayName: row.displayName,
    imapHost: row.imapHost,
    imapPort: row.imapPort,
    imapSecure: row.imapSecure,
    imapUsername: row.imapUsername,
    sendMode: normalizeSendMode(row.sendMode),
    smtpHost: row.smtpHost,
    smtpPort: row.smtpPort,
    smtpSecure: row.smtpSecure,
    smtpUsername: row.smtpUsername,
    relayUrl: row.relayUrl,
    secretId: row.secretId,
    enabled: row.enabled,
    isDefault: row.isDefault,
    permissionMode: normalizeIntegrationPermissionMode(row.permissionMode),
    allowedTools: normalizeIntegrationAllowedTools(row.allowedTools),
  };
}

function toMailMcpTokenDto(row: {
  id: string;
  scope?: string;
  label: string;
  tokenPrefix: string;
  lastUsedAt: Date | null;
  createdAt: Date;
}): MailMcpToken {
  return {
    id: row.id,
    scope: normalizeMailScope(row.scope),
    label: row.label,
    tokenPrefix: row.tokenPrefix,
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function readSecretFlags(
  ctx: RouterContext,
  secretRow: { id: string; ciphertext: string } | null | undefined,
  signal?: AbortSignal,
): Promise<SecretFlags> {
  if (!secretRow) {
    return { hasImapPassword: false, hasSmtpPassword: false, hasRelayApiKey: false };
  }
  try {
    const raw = await ctx.deps.secrets.load(secretRow.ciphertext, {
      recordId: secretRow.id,
      signal,
    });
    return secretFlagsFromSecrets(parseMailAccountSecrets(raw));
  } catch {
    return { hasImapPassword: false, hasSmtpPassword: false, hasRelayApiKey: false };
  }
}

function buildMailSecretsPayload(input: {
  imapPassword: string;
  smtpPassword?: string | null;
  relayApiKey?: string | null;
}): MailAccountSecrets {
  const smtpPassword = input.smtpPassword?.trim();
  const relayApiKey = input.relayApiKey?.trim();
  return MailAccountSecretSchema.parse({
    imapPassword: input.imapPassword,
    ...(smtpPassword ? { smtpPassword } : {}),
    ...(relayApiKey ? { relayApiKey } : {}),
  });
}

function validateSendModeConfig(config: {
  sendMode: MailSendMode;
  smtpHost: string | null;
  smtpPort: number | null;
  relayUrl: string | null;
  relayApiKey?: string;
}): void {
  if (config.sendMode === "smtp") {
    if (!config.smtpHost) {
      throw new ORPCError("BAD_REQUEST", { message: "Enter an SMTP host for SMTP send mode" });
    }
    if (!config.smtpPort) {
      throw new ORPCError("BAD_REQUEST", { message: "Enter an SMTP port for SMTP send mode" });
    }
  }
  if (config.sendMode === "http_relay") {
    if (!config.relayUrl) {
      throw new ORPCError("BAD_REQUEST", {
        message: "Enter an HTTPS relay URL for HTTP relay send mode",
      });
    }
    if (!config.relayApiKey?.trim()) {
      throw new ORPCError("BAD_REQUEST", {
        message: "Enter a relay Bearer API key for HTTP relay send mode",
      });
    }
  }
}

function redactErrorText(
  message: string | undefined,
  secrets: readonly string[],
): string | undefined {
  if (!message) return undefined;
  const sanitized = sanitizeConnectorError(message);
  return String(redactConnectorPayload(sanitized, [...secrets]));
}

function summarizeTestError(result: MailAccountTestResult): string | null {
  if (result.ok) return null;
  const parts = [
    result.imap.ok ? null : `IMAP: ${result.imap.error ?? "Connection failed"}`,
    result.send.ok ? null : `Send: ${result.send.error ?? "Connection failed"}`,
  ].filter((part): part is string => Boolean(part));
  return parts.join(" | ").slice(0, 500) || "Connection test failed";
}

export function mailRoutes(ctx: RouterContext) {
  const { authed, deps } = ctx;

  const findManageableAccount = async (actor: Actor, id: string) => {
    const existing = (await deps.prisma.mailAccount.findFirst({
      where: {
        id,
        spaceId: actor.spaceId,
        OR: [{ scope: "personal", userId: actor.userId }, { scope: "organization" }],
      },
      include: {
        secret: { select: { id: true, ciphertext: true } },
        assignments: { select: { botId: true } },
      },
    })) as MailAccountRowWithSecret | null;
    if (!existing) {
      throw new ORPCError("NOT_FOUND", { message: "Mail account not found" });
    }
    const scope = normalizeMailScope(existing.scope);
    if (scope === "organization") {
      requireWorkspaceAdmin(actor);
    } else if (existing.userId !== actor.userId) {
      throw new ORPCError("NOT_FOUND", { message: "Mail account not found" });
    }
    return { existing, scope };
  };

  return {
    mail: {
      accounts: {
        list: authed.mail.accounts.list.handler(async ({ context, input }) => {
          const requestedScope = input?.scope;
          const where =
            requestedScope === "personal"
              ? {
                  spaceId: context.actor.spaceId,
                  userId: context.actor.userId,
                  scope: "personal",
                }
              : requestedScope === "organization"
                ? { spaceId: context.actor.spaceId, scope: "organization" }
                : {
                    spaceId: context.actor.spaceId,
                    OR: [
                      { scope: "personal", userId: context.actor.userId },
                      { scope: "organization" },
                    ],
                  };
          const rows = (await deps.prisma.mailAccount.findMany({
            where,
            include: {
              secret: { select: { id: true, ciphertext: true } },
              assignments: { select: { botId: true } },
            },
            orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
          })) as MailAccountRowWithSecret[];

          return Promise.all(
            rows.map(async (row) => {
              const flags = await readSecretFlags(ctx, row.secret, context.signal);
              return toMailAccountDto(row, flags);
            }),
          );
        }),

        create: authed.mail.accounts.create.handler(async ({ context, input }) => {
          const scope = input.scope;
          if (scope === "organization") {
            requireWorkspaceAdmin(context.actor);
          }
          const email = input.email.trim().toLowerCase();
          const smtpHost = input.smtpHost?.trim() || null;
          const smtpPort = input.smtpPort ?? null;
          const smtpUsername = input.smtpUsername?.trim() || null;
          const relayUrl = input.relayUrl?.trim() || null;
          const secretPayload = buildMailSecretsPayload({
            imapPassword: input.imapPassword,
            smtpPassword: input.smtpPassword,
            relayApiKey: input.relayApiKey,
          });
          validateSendModeConfig({
            sendMode: input.sendMode,
            smtpHost,
            smtpPort,
            relayUrl,
            relayApiKey: secretPayload.relayApiKey,
          });

          const stored = await deps.secrets.put(
            JSON.stringify(secretPayload),
            computerContext(context.actor, "mail", "mail.create"),
          );

          try {
            const defaultScope = scopeDefaultWhere(context.actor, scope);
            const created = await persistPreparedSecret(
              deps.prisma,
              deps.secrets,
              stored,
              async () =>
                deps.prisma.$transaction(async (tx) => {
                  const existingCount = await tx.mailAccount.count({ where: defaultScope });
                  const shouldBeDefault = input.isDefault || existingCount === 0;
                  if (shouldBeDefault && existingCount > 0) {
                    await tx.mailAccount.updateMany({
                      where: { ...defaultScope, isDefault: true },
                      data: { isDefault: false },
                    });
                  }

                  await tx.secret.create({
                    data: {
                      id: stored.id,
                      spaceId: context.actor.spaceId,
                      userId: context.actor.userId,
                      kind: "mail_account",
                      ciphertext: stored.ciphertext,
                    },
                  });

                  return tx.mailAccount.create({
                    data: {
                      spaceId: context.actor.spaceId,
                      userId: context.actor.userId,
                      scope,
                      label: input.label.trim(),
                      email,
                      displayName: input.displayName.trim(),
                      imapHost: input.imapHost.trim(),
                      imapPort: input.imapPort,
                      imapSecure: input.imapSecure,
                      imapUsername: input.imapUsername.trim(),
                      sendMode: input.sendMode,
                      smtpHost,
                      smtpPort,
                      smtpSecure: input.smtpSecure,
                      smtpUsername,
                      relayUrl,
                      secretId: stored.id,
                      enabled: input.enabled,
                      isDefault: shouldBeDefault,
                    },
                  });
                }),
            );

            return toMailAccountDto(created, secretFlagsFromSecrets(secretPayload));
          } catch (error) {
            if (isUniqueViolation(error)) {
              throw new ORPCError("CONFLICT", {
                message:
                  scope === "organization"
                    ? "This email address is already configured for this organization"
                    : "This email address is already configured in your personal mailboxes",
              });
            }
            throw error;
          }
        }),

        update: authed.mail.accounts.update.handler(async ({ context, input }) => {
          const { existing, scope } = await findManageableAccount(context.actor, input.id);
          if (!existing.secret) {
            throw new ORPCError("BAD_REQUEST", {
              message: "Stored mail credentials are missing; re-enter your passwords",
            });
          }

          const rawSecret = await deps.secrets.load(existing.secret.ciphertext, {
            recordId: existing.secret.id,
            signal: context.signal,
          });
          const currentSecrets = parseMailAccountSecrets(rawSecret);

          const secretsChanged =
            input.imapPassword !== undefined ||
            input.smtpPassword !== undefined ||
            input.relayApiKey !== undefined;
          const nextSecrets = buildMailSecretsPayload({
            imapPassword:
              input.imapPassword !== undefined ? input.imapPassword : currentSecrets.imapPassword,
            smtpPassword:
              input.smtpPassword === null
                ? null
                : input.smtpPassword !== undefined
                  ? input.smtpPassword
                  : currentSecrets.smtpPassword,
            relayApiKey:
              input.relayApiKey === null
                ? null
                : input.relayApiKey !== undefined
                  ? input.relayApiKey
                  : currentSecrets.relayApiKey,
          });

          const nextSendMode = input.sendMode ?? normalizeSendMode(existing.sendMode);
          const nextSmtpHost =
            input.smtpHost !== undefined ? input.smtpHost?.trim() || null : existing.smtpHost;
          const nextSmtpPort =
            input.smtpPort !== undefined ? (input.smtpPort ?? null) : existing.smtpPort;
          const nextSmtpUsername =
            input.smtpUsername !== undefined
              ? input.smtpUsername?.trim() || null
              : existing.smtpUsername;
          const nextRelayUrl =
            input.relayUrl !== undefined ? input.relayUrl?.trim() || null : existing.relayUrl;

          validateSendModeConfig({
            sendMode: nextSendMode,
            smtpHost: nextSmtpHost,
            smtpPort: nextSmtpPort,
            relayUrl: nextRelayUrl,
            relayApiKey: nextSecrets.relayApiKey,
          });

          const nextStored = secretsChanged
            ? await deps.secrets.put(
                JSON.stringify(nextSecrets),
                computerContext(context.actor, "mail", "mail.update"),
              )
            : undefined;

          try {
            const defaultScope = scopeDefaultWhere(context.actor, scope);
            const updated = await persistPreparedSecret(
              deps.prisma,
              deps.secrets,
              nextStored,
              async () =>
                deps.prisma.$transaction(async (tx) => {
                  if (input.isDefault === true) {
                    await tx.mailAccount.updateMany({
                      where: {
                        ...defaultScope,
                        isDefault: true,
                        id: { not: existing.id },
                      },
                      data: { isDefault: false },
                    });
                  }

                  if (nextStored) {
                    await tx.secret.create({
                      data: {
                        id: nextStored.id,
                        spaceId: context.actor.spaceId,
                        userId: context.actor.userId,
                        kind: "mail_account",
                        ciphertext: nextStored.ciphertext,
                      },
                    });
                  }

                  const saved = await tx.mailAccount.update({
                    where: { id: existing.id },
                    data: {
                      ...(input.label !== undefined ? { label: input.label.trim() } : {}),
                      ...(input.email !== undefined
                        ? { email: input.email.trim().toLowerCase() }
                        : {}),
                      ...(input.displayName !== undefined
                        ? { displayName: input.displayName.trim() }
                        : {}),
                      ...(input.imapHost !== undefined ? { imapHost: input.imapHost.trim() } : {}),
                      ...(input.imapPort !== undefined ? { imapPort: input.imapPort } : {}),
                      ...(input.imapSecure !== undefined ? { imapSecure: input.imapSecure } : {}),
                      ...(input.imapUsername !== undefined
                        ? { imapUsername: input.imapUsername.trim() }
                        : {}),
                      ...(input.sendMode !== undefined ? { sendMode: input.sendMode } : {}),
                      ...(input.smtpHost !== undefined ? { smtpHost: nextSmtpHost } : {}),
                      ...(input.smtpPort !== undefined ? { smtpPort: nextSmtpPort } : {}),
                      ...(input.smtpSecure !== undefined ? { smtpSecure: input.smtpSecure } : {}),
                      ...(input.smtpUsername !== undefined
                        ? { smtpUsername: nextSmtpUsername }
                        : {}),
                      ...(input.relayUrl !== undefined ? { relayUrl: nextRelayUrl } : {}),
                      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
                      ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
                      ...(nextStored ? { secretId: nextStored.id } : {}),
                    },
                    include: { assignments: { select: { botId: true } } },
                  });

                  if (nextStored) {
                    await tx.secret.deleteMany({
                      where: {
                        id: existing.secretId,
                        spaceId: context.actor.spaceId,
                        ...(scope === "personal" ? { userId: existing.userId } : {}),
                      },
                    });
                  }

                  return saved;
                }),
            );

            if (nextStored && existing.secret) {
              await deps.secrets
                .delete(existing.secret.ciphertext, existing.secret.id)
                .catch(() => undefined);
            }

            return toMailAccountDto(updated, secretFlagsFromSecrets(nextSecrets));
          } catch (error) {
            if (isUniqueViolation(error)) {
              throw new ORPCError("CONFLICT", {
                message:
                  scope === "organization"
                    ? "This email address is already configured for this organization"
                    : "This email address is already configured in your personal mailboxes",
              });
            }
            throw error;
          }
        }),

        remove: authed.mail.accounts.remove.handler(async ({ context, input }) => {
          const { scope } = await findManageableAccount(context.actor, input.id);
          const removedSecret = await deps.prisma.$transaction(async (tx) => {
            const existing = await tx.mailAccount.findFirst({
              where: {
                id: input.id,
                spaceId: context.actor.spaceId,
                ...(scope === "personal" ? { userId: context.actor.userId } : {}),
              },
              include: { secret: { select: { id: true, ciphertext: true } } },
            });
            if (!existing) {
              throw new ORPCError("NOT_FOUND", { message: "Mail account not found" });
            }

            await tx.mailAccount.delete({ where: { id: existing.id } });
            await tx.secret.deleteMany({
              where: {
                id: existing.secretId,
                spaceId: context.actor.spaceId,
                ...(scope === "personal" ? { userId: existing.userId } : {}),
              },
            });

            if (existing.isDefault) {
              const replacement = await tx.mailAccount.findFirst({
                where: scopeDefaultWhere(context.actor, scope),
                orderBy: [{ enabled: "desc" }, { createdAt: "asc" }],
                select: { id: true },
              });
              if (replacement) {
                await tx.mailAccount.update({
                  where: { id: replacement.id },
                  data: { isDefault: true },
                });
              }
            }

            return existing.secret ?? null;
          });

          if (removedSecret) {
            await deps.secrets
              .delete(removedSecret.ciphertext, removedSecret.id)
              .catch(() => undefined);
          }

          return { ok: true as const };
        }),

        test: authed.mail.accounts.test.handler(async ({ context, input }) => {
          const { existing } = await findManageableAccount(context.actor, input.id);
          if (!existing.secret) {
            throw new ORPCError("BAD_REQUEST", { message: "Mail account credentials are missing" });
          }

          const rawSecret = await deps.secrets.load(existing.secret.ciphertext, {
            recordId: existing.secret.id,
            signal: context.signal,
          });
          const secrets = parseMailAccountSecrets(rawSecret);
          const secretValues = collectMailSecretValues(secrets);
          const mailOps =
            deps.mailOperations ??
            createMailOperations({ allowPrivateEndpoint: mayUsePrivateEndpoint(deps) });

          const rawResult = await mailOps.testConnection({
            account: toMailAccountRecord(existing),
            secrets,
            signal: context.signal,
            input: {},
          });

          const result: MailAccountTestResult = {
            ok: rawResult.ok,
            imap: {
              ok: rawResult.imap.ok,
              ...(rawResult.imap.folders !== undefined ? { folders: rawResult.imap.folders } : {}),
              ...(rawResult.imap.error
                ? { error: redactErrorText(rawResult.imap.error, secretValues) }
                : {}),
            },
            send: {
              ok: rawResult.send.ok,
              mode: rawResult.send.mode,
              ...(rawResult.send.error
                ? { error: redactErrorText(rawResult.send.error, secretValues) }
                : {}),
              ...(rawResult.send.hint
                ? { hint: redactErrorText(rawResult.send.hint, secretValues) }
                : {}),
            },
          };

          await deps.prisma.mailAccount.update({
            where: { id: existing.id },
            data: {
              lastCheckedAt: new Date(),
              lastStatus: result.ok ? "ok" : "error",
              lastError: summarizeTestError(result),
            },
          });

          return result;
        }),

        agents: authed.mail.accounts.agents.handler(async ({ context, input }) => {
          const { existing } = await findManageableAccount(context.actor, input.id);
          const owner = workspaceOwnerWhere(context.actor);
          const updated = (await deps.prisma.$transaction(async (tx) => {
            await tx.mailAccount.update({
              where: { id: existing.id },
              data: { allBots: input.allBots },
            });
            if (!input.allBots) {
              const botIds = [...new Set(input.botIds)];
              const bots = await tx.bot.findMany({
                where: { ...owner, id: { in: botIds } },
                select: { id: true },
              });
              if (bots.length !== botIds.length) throw new IsolationError();
              const previous = await tx.botMailAccount.findMany({
                where: { mailAccountId: existing.id },
                select: { botId: true },
              });
              const removed = previous
                .map((row) => row.botId)
                .filter((botId) => !botIds.includes(botId));
              if (removed.length > 0) {
                await tx.botMailAccount.deleteMany({
                  where: { mailAccountId: existing.id, botId: { in: removed } },
                });
              }
              if (botIds.length > 0) {
                await tx.botMailAccount.createMany({
                  data: botIds.map((botId) => ({
                    spaceId: context.actor.spaceId,
                    userId: context.actor.userId,
                    botId,
                    mailAccountId: existing.id,
                  })),
                  skipDuplicates: true,
                });
              }
            }
            return tx.mailAccount.findFirst({
              where: { id: existing.id },
              include: {
                secret: { select: { id: true, ciphertext: true } },
                assignments: { select: { botId: true } },
              },
            });
          })) as MailAccountRowWithSecret | null;
          if (!updated) throw new IsolationError();
          const flags = await readSecretFlags(ctx, updated.secret, context.signal);
          return toMailAccountDto(updated, flags);
        }),

        permissions: authed.mail.accounts.permissions.handler(async ({ context, input }) => {
          const { existing } = await findManageableAccount(context.actor, input.id);
          const allowedTools =
            input.permissionMode === "custom"
              ? normalizeIntegrationAllowedTools(input.allowedTools)
              : [];
          const updated = (await deps.prisma.mailAccount.update({
            where: { id: existing.id },
            data: {
              permissionMode: input.permissionMode,
              allowedTools,
            },
            include: {
              secret: { select: { id: true, ciphertext: true } },
              assignments: { select: { botId: true } },
            },
          })) as MailAccountRowWithSecret;
          const flags = await readSecretFlags(ctx, updated.secret, context.signal);
          return toMailAccountDto(updated, flags);
        }),
      },

      mcp: {
        info: authed.mail.mcp.info.handler(async ({ context, input }) => {
          const scope = input?.scope ?? "personal";
          if (scope === "organization" && !canManageWorkspace(context.actor)) {
            return {
              endpointPath: "/api/mcp/mail" as const,
              tokens: [],
            };
          }
          const tokens = await deps.prisma.mailMcpToken.findMany({
            where: {
              spaceId: context.actor.spaceId,
              scope,
              ...(scope === "personal" ? { userId: context.actor.userId } : {}),
            },
            orderBy: { createdAt: "desc" },
            select: {
              id: true,
              scope: true,
              label: true,
              tokenPrefix: true,
              lastUsedAt: true,
              createdAt: true,
            },
          });

          return {
            endpointPath: "/api/mcp/mail" as const,
            tokens: tokens.map(toMailMcpTokenDto),
          };
        }),

        createToken: authed.mail.mcp.createToken.handler(async ({ context, input }) => {
          const scope = input.scope;
          if (scope === "organization") {
            requireWorkspaceAdmin(context.actor);
          }
          const bearerToken = `ork_mail_${randomBytes(24).toString("base64url")}`;
          const tokenPrefix = bearerToken.slice(0, 14);
          const tokenHash = hashMailMcpToken(bearerToken);

          const created = await deps.prisma.mailMcpToken.create({
            data: {
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              scope,
              label: input.label.trim(),
              tokenPrefix,
              tokenHash,
            },
            select: {
              id: true,
              scope: true,
              label: true,
              tokenPrefix: true,
              lastUsedAt: true,
              createdAt: true,
            },
          });

          return {
            token: toMailMcpTokenDto(created),
            bearerToken,
          };
        }),

        revokeToken: authed.mail.mcp.revokeToken.handler(async ({ context, input }) => {
          const matches = await deps.prisma.mailMcpToken.findMany({
            where: { id: input.id, spaceId: context.actor.spaceId },
            select: { id: true, userId: true, scope: true },
          });
          const existing = matches[0];
          if (!existing) {
            throw new ORPCError("NOT_FOUND", { message: "Token not found" });
          }
          const scope = normalizeMailScope(existing.scope);
          if (scope === "organization") {
            requireWorkspaceAdmin(context.actor);
          } else if (existing.userId !== context.actor.userId) {
            throw new ORPCError("NOT_FOUND", { message: "Token not found" });
          }
          const deleted = await deps.prisma.mailMcpToken.deleteMany({
            where: {
              id: existing.id,
              spaceId: context.actor.spaceId,
              ...(scope === "personal" ? { userId: context.actor.userId } : {}),
            },
          });
          if (deleted.count === 0) {
            throw new ORPCError("NOT_FOUND", { message: "Token not found" });
          }

          return { ok: true as const };
        }),
      },
    },
  };
}
