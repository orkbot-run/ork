// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { McpServer } from "@orkbot/contracts";

export type CuratedRemoteMcpId = "notion" | "figma" | "linear" | "sentry" | "stripe" | "supabase";

export type CuratedRemoteMcpPreset = {
  id: CuratedRemoteMcpId;
  slug: string;
  name: string;
  endpoint: string;
  description: string;
  keywords: readonly string[];
};

export const CURATED_REMOTE_MCP_PRESETS: readonly CuratedRemoteMcpPreset[] = [
  {
    id: "notion",
    slug: "notion",
    name: "Notion",
    endpoint: "https://mcp.notion.com/mcp",
    description: "Search, read, and update Notion pages and databases.",
    keywords: ["docs", "wiki", "notes", "database", "pages"],
  },
  {
    id: "figma",
    slug: "figma",
    name: "Figma",
    endpoint: "https://mcp.figma.com/mcp",
    description: "Inspect Figma design files, frames, components, and Dev Mode context.",
    keywords: ["design", "ui", "ux", "frames", "prototype"],
  },
  {
    id: "linear",
    slug: "linear",
    name: "Linear",
    endpoint: "https://mcp.linear.app/mcp",
    description: "Track and update Linear issues, projects, and cycles.",
    keywords: ["issues", "tickets", "tasks", "tracker", "project"],
  },
  {
    id: "sentry",
    slug: "sentry",
    name: "Sentry",
    endpoint: "https://mcp.sentry.dev/mcp",
    description: "Inspect Sentry errors, stack traces, and releases.",
    keywords: ["errors", "monitoring", "bugs", "logs", "traces"],
  },
  {
    id: "stripe",
    slug: "stripe",
    name: "Stripe",
    endpoint: "https://mcp.stripe.com",
    description: "Look up Stripe customers, payments, invoices, and subscriptions.",
    keywords: ["payments", "billing", "invoices", "subscriptions"],
  },
  {
    id: "supabase",
    slug: "supabase",
    name: "Supabase",
    endpoint: "https://mcp.supabase.com/mcp",
    description: "Query Supabase databases, inspect schemas, and manage projects.",
    keywords: ["database", "postgres", "sql", "backend", "auth"],
  },
] as const;

/** Normalize a remote MCP URL so matching ignores trailing slashes and host casing. */
export function normalizeMcpEndpoint(endpoint: string | null | undefined): string {
  const trimmed = endpoint?.trim() ?? "";
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const pathname = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin.toLowerCase()}${pathname}${parsed.search}`;
  } catch {
    return trimmed.replace(/\/+$/, "").toLowerCase();
  }
}

/** Find an existing standalone MCP server record matching a curated preset. */
export function findServerForCuratedPreset(
  preset: CuratedRemoteMcpPreset,
  servers: readonly McpServer[],
): McpServer | undefined {
  const normalizedTarget = normalizeMcpEndpoint(preset.endpoint);
  const byEndpoint = servers.find(
    (server) =>
      !server.installId &&
      server.endpoint &&
      normalizeMcpEndpoint(server.endpoint) === normalizedTarget,
  );
  if (byEndpoint) return byEndpoint;
  return servers.find((server) => !server.installId && server.slug === preset.slug);
}

/** Find a curated remote MCP preset matching a standalone MCP server record. */
export function findCuratedPresetForServer(
  server: Pick<McpServer, "endpoint" | "slug" | "installId">,
): CuratedRemoteMcpPreset | undefined {
  if (server.installId) return undefined;
  const normalized = normalizeMcpEndpoint(server.endpoint);
  if (normalized) {
    const byEndpoint = CURATED_REMOTE_MCP_PRESETS.find(
      (preset) => normalizeMcpEndpoint(preset.endpoint) === normalized,
    );
    if (byEndpoint) return byEndpoint;
  }
  return CURATED_REMOTE_MCP_PRESETS.find((preset) => preset.slug === server.slug);
}

/** Extract an HTTP(S) origin from a remote MCP endpoint for favicon resolution. */
export function mcpServerSiteOrigin(endpoint: string | null | undefined): string | null {
  const trimmed = endpoint?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

/** Match a curated remote MCP preset against a search query. */
export function matchesCuratedMcpQuery(preset: CuratedRemoteMcpPreset, query: string): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;
  const haystacks = [preset.name, preset.slug, preset.description, ...preset.keywords];
  return haystacks.some((value) => value.toLowerCase().includes(trimmed));
}
