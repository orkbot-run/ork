// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { ManagedIntegrationsOverview } from "@orkbot/contracts";

export type ManagedIntegrationId =
  | "gmail"
  | "google-calendar"
  | "google-drive"
  | "slack"
  | "hubspot"
  | "asana"
  | "microsoft-365";

export type ManagedIntegrationPreset = {
  id: ManagedIntegrationId;
  name: string;
  vendorName: string;
  description: string;
  keywords: readonly string[];
};

export const MANAGED_INTEGRATION_PRESETS: readonly ManagedIntegrationPreset[] = [
  {
    id: "gmail",
    name: "Gmail",
    vendorName: "Google",
    description: "Search and read Gmail threads, messages, labels, and drafts.",
    keywords: ["google", "email", "mail", "inbox", "messages", "threads"],
  },
  {
    id: "google-calendar",
    name: "Google Calendar",
    vendorName: "Google",
    description: "List calendars and read, create, or update events.",
    keywords: ["google", "calendar", "events", "meetings", "schedule"],
  },
  {
    id: "google-drive",
    name: "Google Drive",
    vendorName: "Google",
    description: "Search and read Google Drive files, Docs, and Sheets.",
    keywords: ["google", "drive", "docs", "sheets", "files", "documents"],
  },
  {
    id: "slack",
    name: "Slack",
    vendorName: "Slack",
    description: "Search channels, read threads, access files, and post replies.",
    keywords: ["chat", "channels", "messages", "dm", "workspace"],
  },
  {
    id: "hubspot",
    name: "HubSpot",
    vendorName: "HubSpot",
    description: "Access CRM contacts, companies, deals, and tickets.",
    keywords: ["crm", "contacts", "deals", "companies", "sales", "tickets"],
  },
  {
    id: "asana",
    name: "Asana",
    vendorName: "Asana",
    description: "Read and manage Asana projects, tasks, and workspaces.",
    keywords: ["tasks", "projects", "tracker", "planning", "work"],
  },
  {
    id: "microsoft-365",
    name: "Microsoft 365",
    vendorName: "Microsoft",
    description: "Access Outlook mail, Calendar events, and OneDrive files.",
    keywords: ["microsoft", "outlook", "onedrive", "calendar", "office", "email"],
  },
];

export function findManagedIntegrationPreset(id: string): ManagedIntegrationPreset | undefined {
  return MANAGED_INTEGRATION_PRESETS.find((preset) => preset.id === id);
}

export function matchesManagedIntegrationQuery(
  preset: ManagedIntegrationPreset,
  rawQuery: string,
): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  return [preset.name, preset.vendorName, preset.id, preset.description, ...preset.keywords].some(
    (field) => field.toLowerCase().includes(query),
  );
}

/**
 * Determine which central OAuth providers appear as priority cards in the Apps grid.
 * When `enabledProviders` is reported by `ork-accounts`, show enabled providers plus any
 * already-connected provider. For older servers or Web-only sessions without the desktop
 * bridge, fall back to Gmail plus any connected provider.
 */
export function resolveVisibleManagedPresets(
  overview: ManagedIntegrationsOverview | null | undefined,
  isManagedWorkspace: boolean,
  hasOrgIntegrationsUrl: boolean,
): ManagedIntegrationPreset[] {
  if (!isManagedWorkspace) return [];
  const connectedIds = new Set(
    (overview?.connections ?? []).filter((conn) => conn.connected).map((conn) => conn.provider),
  );
  if (overview?.enabledProviders !== undefined) {
    const enabled = new Set(overview.enabledProviders);
    return MANAGED_INTEGRATION_PRESETS.filter(
      (preset) => enabled.has(preset.id) || connectedIds.has(preset.id),
    );
  }
  if (overview !== undefined || hasOrgIntegrationsUrl) {
    return MANAGED_INTEGRATION_PRESETS.filter(
      (preset) => preset.id === "gmail" || connectedIds.has(preset.id),
    );
  }
  return [];
}
