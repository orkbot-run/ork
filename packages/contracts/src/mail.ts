// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import * as z from "zod";
import { Id, IsoDate } from "./ids.js";
import { IntegrationPermissionModeSchema } from "./integration-permissions.js";

function hasControlOrWhitespace(value: string, allowSpace: boolean): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (!allowSpace && (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d)) {
      return true;
    }
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

export const MailHostSchema = z
  .string()
  .trim()
  .min(1, "Enter a mail server hostname")
  .max(253)
  .refine(
    (value) =>
      !hasControlOrWhitespace(value, false) &&
      !value.includes("://") &&
      !value.includes("/") &&
      !value.startsWith(".") &&
      !value.endsWith("."),
    "Enter a valid hostname without a protocol or path",
  );

export const MailRelayUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .url("Enter a valid HTTPS relay URL")
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.hash;
    } catch {
      return false;
    }
  }, "Relay URL must use HTTPS without embedded credentials or a fragment");

export const MailSendModeSchema = z.enum(["smtp", "http_relay", "imap_draft"]);
export type MailSendMode = z.infer<typeof MailSendModeSchema>;

export const MailAccountScopeSchema = z.enum(["personal", "organization"]);
export type MailAccountScope = z.infer<typeof MailAccountScopeSchema>;

export const MailScopeInputSchema = z
  .object({ scope: MailAccountScopeSchema.optional() })
  .optional();

export const MailAccountStatusSchema = z.enum(["unknown", "ok", "error"]);
export type MailAccountStatus = z.infer<typeof MailAccountStatusSchema>;

const MailLabelSchema = z
  .string()
  .trim()
  .min(1, "Enter an account label")
  .max(80)
  .refine((value) => !hasControlOrWhitespace(value, true), "Label contains invalid characters");

const MailDisplayNameSchema = z
  .string()
  .trim()
  .max(120)
  .refine(
    (value) => !hasControlOrWhitespace(value, true),
    "Display name contains invalid characters",
  );

const MailUsernameSchema = z
  .string()
  .trim()
  .min(1, "Enter a username")
  .max(320)
  .refine((value) => !hasControlOrWhitespace(value, false), "Username contains invalid characters");

export const MailAccountSchema = z.object({
  id: Id,
  spaceId: Id,
  scope: MailAccountScopeSchema,
  label: z.string(),
  email: z.string(),
  displayName: z.string(),
  imapHost: z.string(),
  imapPort: z.number().int(),
  imapSecure: z.boolean(),
  imapUsername: z.string(),
  sendMode: MailSendModeSchema,
  smtpHost: z.string().nullable(),
  smtpPort: z.number().int().nullable(),
  smtpSecure: z.boolean(),
  smtpUsername: z.string().nullable(),
  relayUrl: z.string().nullable(),
  hasImapPassword: z.boolean(),
  hasSmtpPassword: z.boolean(),
  hasRelayApiKey: z.boolean(),
  enabled: z.boolean(),
  isDefault: z.boolean(),
  allBots: z.boolean().default(true),
  botIds: z.array(Id).default([]),
  permissionMode: IntegrationPermissionModeSchema.default("everything"),
  allowedTools: z.array(z.string()).default([]),
  lastCheckedAt: IsoDate.nullable(),
  lastStatus: MailAccountStatusSchema,
  lastError: z.string().nullable(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type MailAccount = z.infer<typeof MailAccountSchema>;

export const CreateMailAccountInputSchema = z
  .object({
    scope: MailAccountScopeSchema.default("personal"),
    label: MailLabelSchema,
    email: z.string().trim().email("Enter a valid email address").max(320),
    displayName: MailDisplayNameSchema.default(""),
    imapHost: MailHostSchema,
    imapPort: z.number().int().min(1).max(65535).default(993),
    imapSecure: z.boolean().default(true),
    imapUsername: MailUsernameSchema,
    imapPassword: z.string().min(1, "Enter an IMAP password or app password").max(4096),
    sendMode: MailSendModeSchema.default("smtp"),
    smtpHost: MailHostSchema.nullish(),
    smtpPort: z.number().int().min(1).max(65535).nullish(),
    smtpSecure: z.boolean().default(true),
    smtpUsername: MailUsernameSchema.nullish(),
    smtpPassword: z.string().min(1).max(4096).nullish(),
    relayUrl: MailRelayUrlSchema.nullish(),
    relayApiKey: z.string().min(1).max(4096).nullish(),
    enabled: z.boolean().default(true),
    isDefault: z.boolean().default(false),
  })
  .superRefine((input, ctx) => {
    if (input.sendMode === "smtp") {
      if (!input.smtpHost) {
        ctx.addIssue({ code: "custom", path: ["smtpHost"], message: "Enter an SMTP host" });
      }
      if (!input.smtpPort) {
        ctx.addIssue({ code: "custom", path: ["smtpPort"], message: "Enter an SMTP port" });
      }
    }
    if (input.sendMode === "http_relay") {
      if (!input.relayUrl) {
        ctx.addIssue({ code: "custom", path: ["relayUrl"], message: "Enter an HTTPS relay URL" });
      }
      if (!input.relayApiKey?.trim()) {
        ctx.addIssue({
          code: "custom",
          path: ["relayApiKey"],
          message: "Enter a relay Bearer API key",
        });
      }
    }
  });
export type CreateMailAccountInput = z.infer<typeof CreateMailAccountInputSchema>;

export const UpdateMailAccountInputSchema = z
  .object({
    id: Id,
    label: MailLabelSchema.optional(),
    email: z.string().trim().email("Enter a valid email address").max(320).optional(),
    displayName: MailDisplayNameSchema.optional(),
    imapHost: MailHostSchema.optional(),
    imapPort: z.number().int().min(1).max(65535).optional(),
    imapSecure: z.boolean().optional(),
    imapUsername: MailUsernameSchema.optional(),
    imapPassword: z.string().min(1).max(4096).optional(),
    sendMode: MailSendModeSchema.optional(),
    smtpHost: MailHostSchema.nullish(),
    smtpPort: z.number().int().min(1).max(65535).nullish(),
    smtpSecure: z.boolean().optional(),
    smtpUsername: MailUsernameSchema.nullish(),
    smtpPassword: z.string().min(1).max(4096).nullish(),
    relayUrl: MailRelayUrlSchema.nullish(),
    relayApiKey: z.string().min(1).max(4096).nullish(),
    enabled: z.boolean().optional(),
    isDefault: z.boolean().optional(),
  })
  .superRefine((input, ctx) => {
    if (input.sendMode === "smtp" && input.smtpHost === null) {
      ctx.addIssue({ code: "custom", path: ["smtpHost"], message: "Enter an SMTP host" });
    }
    if (input.sendMode === "http_relay" && input.relayUrl === null) {
      ctx.addIssue({ code: "custom", path: ["relayUrl"], message: "Enter an HTTPS relay URL" });
    }
  });
export type UpdateMailAccountInput = z.infer<typeof UpdateMailAccountInputSchema>;

export const MailAccountTestResultSchema = z.object({
  ok: z.boolean(),
  imap: z.object({
    ok: z.boolean(),
    folders: z.number().int().optional(),
    error: z.string().optional(),
  }),
  send: z.object({
    ok: z.boolean(),
    mode: MailSendModeSchema,
    error: z.string().optional(),
    hint: z.string().optional(),
  }),
});
export type MailAccountTestResult = z.infer<typeof MailAccountTestResultSchema>;

export const MailMcpTokenSchema = z.object({
  id: Id,
  scope: MailAccountScopeSchema,
  label: z.string(),
  tokenPrefix: z.string(),
  lastUsedAt: IsoDate.nullable(),
  createdAt: IsoDate,
});
export type MailMcpToken = z.infer<typeof MailMcpTokenSchema>;

export const MailMcpEndpointInfoSchema = z.object({
  endpointPath: z.literal("/api/mcp/mail"),
  tokens: z.array(MailMcpTokenSchema),
});
export type MailMcpEndpointInfo = z.infer<typeof MailMcpEndpointInfoSchema>;

export const CreateMailMcpTokenInputSchema = z.object({
  scope: MailAccountScopeSchema.default("personal"),
  label: z
    .string()
    .trim()
    .min(1, "Enter a token label")
    .max(60)
    .refine((value) => !hasControlOrWhitespace(value, true), "Label contains invalid characters")
    .default("Default"),
});

export const CreateMailMcpTokenOutputSchema = z.object({
  token: MailMcpTokenSchema,
  bearerToken: z.string(),
});
export type CreateMailMcpTokenOutput = z.infer<typeof CreateMailMcpTokenOutputSchema>;
