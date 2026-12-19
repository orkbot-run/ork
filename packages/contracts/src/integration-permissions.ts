// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import * as z from "zod";
import { Id } from "./ids.js";

export const INTEGRATION_PERMISSION_MODES = [
  "read_only",
  "write_only",
  "everything",
  "custom",
] as const;

export const IntegrationPermissionModeSchema = z.enum(INTEGRATION_PERMISSION_MODES);
export type IntegrationPermissionMode = z.infer<typeof IntegrationPermissionModeSchema>;

export interface IntegrationPermissionPolicy {
  permissionMode: IntegrationPermissionMode;
  allowedTools: readonly string[];
}

export const INTEGRATION_PERMISSION_DENIED_CODE = "integration_permission_denied";

export const IntegrationToolInfoSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().default(""),
  readOnly: z.boolean(),
});
export type IntegrationToolInfo = z.infer<typeof IntegrationToolInfoSchema>;

export const IntegrationPermissionsInputSchema = z.object({
  id: Id,
  permissionMode: IntegrationPermissionModeSchema,
  allowedTools: z.array(z.string().min(1).max(200)).max(500).default([]),
});
export type IntegrationPermissionsInput = z.infer<typeof IntegrationPermissionsInputSchema>;

export const MAIL_ACCOUNT_TOOLS: readonly (IntegrationToolInfo & { label: string })[] = [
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

const READ_ONLY_TOOL_NAME_RE =
  /(^|[_-])(get|list|search|find|read|fetch|view|describe|inspect|query|lookup|check)([_-]|$)/i;
const MUTATING_TOOL_NAME_RE =
  /(^|[_-])(accept|add|approve|archive|assign|buy|cancel|charge|checkout|close|commit|copy|create|delete|deploy|disable|enable|execute|forward|grant|invite|link|mark|merge|modify|move|patch|pay|post|publish|purchase|put|register|reject|remove|rename|replace|reply|reset|revoke|run|schedule|send|set|share|start|stop|submit|subscribe|trigger|unassign|unlink|unsubscribe|update|upload|upsert|write)([_-]|$)/i;
const COMPOUND_TOOL_NAME_RE = /[_-](and|or|then)[_-]/i;

export function normalizeIntegrationPermissionMode(value: unknown): IntegrationPermissionMode {
  if (
    typeof value === "string" &&
    (INTEGRATION_PERMISSION_MODES as readonly string[]).includes(value)
  ) {
    return value as IntegrationPermissionMode;
  }
  return "everything";
}

export function normalizeIntegrationAllowedTools(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 200 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= 500) break;
  }
  return out;
}

export function isIntegrationToolReadOnly(name: string, readOnlyHint?: boolean): boolean {
  if (typeof readOnlyHint === "boolean") return readOnlyHint;
  if (MUTATING_TOOL_NAME_RE.test(name)) return false;
  if (COMPOUND_TOOL_NAME_RE.test(name)) return false;
  return READ_ONLY_TOOL_NAME_RE.test(name);
}

export function isIntegrationToolAllowed(
  tool: { name: string; readOnly?: boolean },
  policy: IntegrationPermissionPolicy,
): boolean {
  switch (policy.permissionMode) {
    case "everything":
      return true;
    case "read_only":
      return tool.readOnly === true;
    case "write_only":
      return tool.readOnly !== true;
    case "custom":
      return policy.allowedTools.includes(tool.name);
  }
}

export function formatIntegrationPermissionMode(mode: IntegrationPermissionMode): string {
  switch (mode) {
    case "read_only":
      return "Read-only";
    case "write_only":
      return "Write-only";
    case "custom":
      return "Custom";
    default:
      return "Everything";
  }
}

export function formatIntegrationPermissionDeniedMessage(input: {
  integrationName: string;
  accountLabel?: string;
  toolName?: string;
  mode: IntegrationPermissionMode;
}): string {
  const target =
    input.accountLabel && input.accountLabel !== input.integrationName
      ? `${input.integrationName} (${input.accountLabel})`
      : input.integrationName;
  const action = input.toolName ? `"${input.toolName}" on ` : "";
  const modeLabel = formatIntegrationPermissionMode(input.mode);
  return `Action denied by integration permissions: ${action}${target} is set to "${modeLabel}". This restriction applies to every user regardless of role. Do not attempt workarounds; notify the user that this action is denied by the integration account's permission settings.`;
}
