// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { McpServer } from "@orkbot/contracts";

export type CuratedRemoteMcpId =
  | "notion"
  | "figma"
  | "linear"
  | "sentry"
  | "stripe"
  | "supabase"
  | "atlassian"
  | "cloudflare"
  | "vercel"
  | "gitlab"
  | "intercom"
  | "posthog"
  | "monday"
  | "clickup"
  | "airtable"
  | "miro"
  | "canva"
  | "dropbox"
  | "zapier"
  | "datadog"
  | "neon"
  | "paypal"
  | "square"
  | "webflow"
  | "attio"
  | "fireflies"
  | "granola"
  | "calcom"
  | "todoist"
  | "coda"
  | "make"
  | "resend"
  | "netlify"
  | "huggingface"
  | "tavily"
  | "context7"
  | "deepwiki"
  | "cloudflare-docs"
  | "microsoft-learn"
  | "aws-knowledge"
  | "health-vietnam"
  | "github"
  | "render"
  | "pagerduty"
  | "exa"
  | "firecrawl"
  | "pipedrive"
  | "browserbase"
  | "postiz";

export type CuratedRemoteMcpAuth = "oauth" | "none" | "bearer";
export type CuratedRemoteMcpGroup = "oauth" | "docs" | "api_key";

export type CuratedRemoteMcpPreset = {
  id: CuratedRemoteMcpId;
  slug: string;
  name: string;
  endpoint: string;
  description: string;
  keywords: readonly string[];
  auth: CuratedRemoteMcpAuth;
  group: CuratedRemoteMcpGroup;
  transport?: "streamable_http" | "sse";
  featured?: boolean;
  secretLabel?: string;
  secretPlaceholder?: string;
  secretHelpUrl?: string;
};

export const CURATED_REMOTE_MCP_PRESETS: readonly CuratedRemoteMcpPreset[] = [
  // Original 6 public OAuth (DCR) presets
  {
    id: "notion",
    slug: "notion",
    name: "Notion",
    endpoint: "https://mcp.notion.com/mcp",
    description: "Search, read, and update Notion pages and databases.",
    keywords: ["docs", "wiki", "notes", "database", "pages"],
    auth: "oauth",
    group: "oauth",
    featured: true,
  },
  {
    id: "figma",
    slug: "figma",
    name: "Figma",
    endpoint: "https://mcp.figma.com/mcp",
    description: "Inspect Figma design files, frames, components, and Dev Mode context.",
    keywords: ["design", "ui", "ux", "frames", "prototype"],
    auth: "oauth",
    group: "oauth",
    featured: true,
  },
  {
    id: "linear",
    slug: "linear",
    name: "Linear",
    endpoint: "https://mcp.linear.app/mcp",
    description: "Track and update Linear issues, projects, and cycles.",
    keywords: ["issues", "tickets", "tasks", "tracker", "project"],
    auth: "oauth",
    group: "oauth",
    featured: true,
  },
  {
    id: "sentry",
    slug: "sentry",
    name: "Sentry",
    endpoint: "https://mcp.sentry.dev/mcp",
    description: "Inspect Sentry errors, stack traces, and releases.",
    keywords: ["errors", "monitoring", "bugs", "logs", "traces"],
    auth: "oauth",
    group: "oauth",
    featured: true,
  },
  {
    id: "stripe",
    slug: "stripe",
    name: "Stripe",
    endpoint: "https://mcp.stripe.com",
    description: "Look up Stripe customers, payments, invoices, and subscriptions.",
    keywords: ["payments", "billing", "invoices", "subscriptions"],
    auth: "oauth",
    group: "oauth",
    featured: true,
  },
  {
    id: "supabase",
    slug: "supabase",
    name: "Supabase",
    endpoint: "https://mcp.supabase.com/mcp",
    description: "Query Supabase databases, inspect schemas, and manage projects.",
    keywords: ["database", "postgres", "sql", "backend", "auth"],
    auth: "oauth",
    group: "oauth",
    featured: true,
  },

  // Tier 1 public OAuth (DCR) additions
  {
    id: "atlassian",
    slug: "atlassian",
    name: "Atlassian",
    endpoint: "https://mcp.atlassian.com/v2/mcp",
    description: "Search and update Jira issues, sprints, and Confluence wiki pages.",
    keywords: ["jira", "confluence", "issues", "sprints", "wiki"],
    auth: "oauth",
    group: "oauth",
    featured: true,
  },
  {
    id: "cloudflare",
    slug: "cloudflare",
    name: "Cloudflare",
    endpoint: "https://mcp.cloudflare.com/mcp",
    description: "Inspect and manage Cloudflare Workers, DNS, R2, D1, and KV.",
    keywords: ["workers", "dns", "r2", "d1", "cdn", "edge"],
    auth: "oauth",
    group: "oauth",
    featured: true,
  },
  {
    id: "vercel",
    slug: "vercel",
    name: "Vercel",
    endpoint: "https://mcp.vercel.com",
    description: "Inspect Vercel deployments, build logs, projects, and domains.",
    keywords: ["deploy", "deployments", "logs", "hosting", "frontend"],
    auth: "oauth",
    group: "oauth",
    featured: true,
  },
  {
    id: "gitlab",
    slug: "gitlab",
    name: "GitLab",
    endpoint: "https://gitlab.com/api/v4/mcp",
    description: "Access GitLab repositories, issues, merge requests, and pipelines.",
    keywords: ["git", "repos", "issues", "merge requests", "ci"],
    auth: "oauth",
    group: "oauth",
    featured: true,
  },
  {
    id: "intercom",
    slug: "intercom",
    name: "Intercom",
    endpoint: "https://mcp.intercom.com/mcp",
    description: "Search support conversations, customer contacts, and Help Center articles.",
    keywords: ["support", "customers", "chat", "tickets", "help"],
    auth: "oauth",
    group: "oauth",
    featured: true,
  },
  {
    id: "posthog",
    slug: "posthog",
    name: "PostHog",
    endpoint: "https://mcp.posthog.com/mcp",
    description: "Query product analytics, feature flags, experiments, and insights.",
    keywords: ["analytics", "events", "feature flags", "metrics"],
    auth: "oauth",
    group: "oauth",
    featured: true,
  },
  {
    id: "monday",
    slug: "monday",
    name: "Monday.com",
    endpoint: "https://mcp.monday.com/mcp",
    description: "Read and update Monday.com boards, items, columns, and updates.",
    keywords: ["boards", "tasks", "project", "workflow"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "clickup",
    slug: "clickup",
    name: "ClickUp",
    endpoint: "https://mcp.clickup.com/mcp",
    description: "Manage ClickUp tasks, docs, lists, spaces, and time entries.",
    keywords: ["tasks", "docs", "lists", "project"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "airtable",
    slug: "airtable",
    name: "Airtable",
    endpoint: "https://mcp.airtable.com/mcp",
    description: "Search and edit Airtable bases, tables, and structured records.",
    keywords: ["database", "spreadsheet", "records", "crm", "tables"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "miro",
    slug: "miro",
    name: "Miro",
    endpoint: "https://mcp.miro.com/",
    description: "Inspect and create content on collaborative Miro whiteboards.",
    keywords: ["whiteboard", "diagrams", "sticky notes", "design"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "canva",
    slug: "canva",
    name: "Canva",
    endpoint: "https://mcp.canva.com/mcp",
    description: "Search Canva designs, brand assets, presentations, and exports.",
    keywords: ["design", "presentations", "graphics", "brand"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "dropbox",
    slug: "dropbox",
    name: "Dropbox",
    endpoint: "https://mcp.dropbox.com/mcp",
    description: "Search and read files and metadata stored in Dropbox.",
    keywords: ["files", "storage", "cloud", "drive"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "zapier",
    slug: "zapier",
    name: "Zapier",
    endpoint: "https://mcp.zapier.com/api/v1/connect",
    description: "Run automated actions configured across apps in your Zapier account.",
    keywords: ["automation", "zaps", "workflows", "integrations"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "datadog",
    slug: "datadog",
    name: "Datadog",
    endpoint: "https://mcp.datadoghq.com/api/unstable/mcp-server/mcp",
    description: "Query Datadog logs, APM metrics, monitors, and incidents.",
    keywords: ["logs", "metrics", "apm", "monitoring", "alerts"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "neon",
    slug: "neon",
    name: "Neon",
    endpoint: "https://mcp.neon.tech/mcp",
    description: "Manage Neon serverless Postgres branches, databases, and SQL queries.",
    keywords: ["postgres", "database", "sql", "branches"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "paypal",
    slug: "paypal",
    name: "PayPal",
    endpoint: "https://mcp.paypal.com/mcp",
    description: "Inspect PayPal orders, invoices, disputes, and payouts.",
    keywords: ["payments", "invoices", "orders", "commerce"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "square",
    slug: "square",
    name: "Square",
    endpoint: "https://mcp.squareup.com/sse",
    description: "Look up Square catalog items, orders, payments, and customers.",
    keywords: ["payments", "pos", "orders", "retail"],
    auth: "oauth",
    group: "oauth",
    transport: "sse",
  },
  {
    id: "webflow",
    slug: "webflow",
    name: "Webflow",
    endpoint: "https://mcp.webflow.com/mcp",
    description: "Manage Webflow sites, CMS collections, items, and publishing.",
    keywords: ["cms", "website", "pages", "publishing"],
    auth: "oauth",
    group: "oauth",
  },

  // Tier 2 public OAuth (DCR) additions
  {
    id: "attio",
    slug: "attio",
    name: "Attio",
    endpoint: "https://mcp.attio.com/mcp",
    description: "Query and update Attio CRM records, deals, companies, and notes.",
    keywords: ["crm", "deals", "sales", "contacts"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "fireflies",
    slug: "fireflies",
    name: "Fireflies.ai",
    endpoint: "https://api.fireflies.ai/mcp",
    description: "Search meeting transcripts, summaries, and action items in Fireflies.",
    keywords: ["meetings", "transcripts", "notes", "summaries"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "granola",
    slug: "granola",
    name: "Granola",
    endpoint: "https://mcp.granola.ai/mcp",
    description: "Access meeting notes and transcripts captured with Granola.",
    keywords: ["meetings", "notes", "transcripts"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "calcom",
    slug: "calcom",
    name: "Cal.com",
    endpoint: "https://mcp.cal.com/mcp",
    description: "Inspect scheduling links, bookings, and calendar availability in Cal.com.",
    keywords: ["calendar", "scheduling", "bookings", "appointments"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "todoist",
    slug: "todoist",
    name: "Todoist",
    endpoint: "https://ai.todoist.net/mcp",
    description: "Manage Todoist tasks, projects, labels, and due dates.",
    keywords: ["tasks", "todo", "productivity"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "coda",
    slug: "coda",
    name: "Coda",
    endpoint: "https://coda.io/apis/mcp",
    description: "Read and update Coda docs, pages, and structured tables.",
    keywords: ["docs", "tables", "wiki", "notes"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "make",
    slug: "make",
    name: "Make",
    endpoint: "https://mcp.make.com/mcp",
    description: "Inspect and run Make automation scenarios across connected tools.",
    keywords: ["automation", "workflows", "scenarios"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "resend",
    slug: "resend",
    name: "Resend",
    endpoint: "https://mcp.resend.com/mcp",
    description: "Send transactional emails and inspect domains and audiences in Resend.",
    keywords: ["email", "transactional", "domains", "smtp"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "netlify",
    slug: "netlify",
    name: "Netlify",
    endpoint: "https://mcp.netlify.com/mcp",
    description: "Inspect Netlify sites, builds, deploys, and environment settings.",
    keywords: ["hosting", "deploy", "builds", "sites"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "huggingface",
    slug: "huggingface",
    name: "Hugging Face",
    endpoint: "https://huggingface.co/mcp",
    description: "Search models, datasets, research papers, and Spaces on Hugging Face.",
    keywords: ["ai", "models", "datasets", "papers", "ml"],
    auth: "oauth",
    group: "oauth",
  },
  {
    id: "tavily",
    slug: "tavily",
    name: "Tavily",
    endpoint: "https://mcp.tavily.com/mcp/",
    description: "Run live web search and structured content extraction via Tavily.",
    keywords: ["search", "web", "research", "scrape"],
    auth: "oauth",
    group: "oauth",
  },

  // Zero-auth public docs & knowledge MCP servers
  {
    id: "context7",
    slug: "context7",
    name: "Context7 Docs",
    endpoint: "https://mcp.context7.com/mcp",
    description: "Look up up-to-date library and SDK documentation without API keys.",
    keywords: ["docs", "documentation", "sdk", "libraries", "code"],
    auth: "none",
    group: "docs",
    featured: true,
  },
  {
    id: "deepwiki",
    slug: "deepwiki",
    name: "DeepWiki",
    endpoint: "https://mcp.deepwiki.com/mcp",
    description: "Explore architecture docs and Q&A for public GitHub repositories.",
    keywords: ["docs", "github", "repositories", "architecture", "wiki"],
    auth: "none",
    group: "docs",
    featured: true,
  },
  {
    id: "cloudflare-docs",
    slug: "cloudflare-docs",
    name: "Cloudflare Docs",
    endpoint: "https://docs.mcp.cloudflare.com/mcp",
    description: "Search official Cloudflare developer documentation.",
    keywords: ["docs", "cloudflare", "workers", "reference"],
    auth: "none",
    group: "docs",
  },
  {
    id: "microsoft-learn",
    slug: "microsoft-learn",
    name: "Microsoft Learn",
    endpoint: "https://learn.microsoft.com/api/mcp",
    description: "Search official Azure, Microsoft 365, and .NET documentation.",
    keywords: ["docs", "azure", "microsoft", "dotnet", "learn"],
    auth: "none",
    group: "docs",
  },
  {
    id: "aws-knowledge",
    slug: "aws-knowledge",
    name: "AWS Knowledge",
    endpoint: "https://knowledge-mcp.global.api.aws",
    description: "Query official AWS documentation and architectural guidance.",
    keywords: ["docs", "aws", "cloud", "architecture"],
    auth: "none",
    group: "docs",
  },
  {
    id: "health-vietnam",
    slug: "health-vietnam",
    name: "Health Vietnam",
    endpoint: "https://healthvietnam.com/mcp",
    description:
      "WHO Asia-Pacific clinical calculators, medical guides, and healthcare directory (read-only).",
    keywords: ["docs", "health", "medical", "clinical", "vietnam", "calculators"],
    auth: "none",
    group: "docs",
    transport: "streamable_http",
  },

  // Stage 3 user-supplied API key / PAT remote MCP presets
  {
    id: "github",
    slug: "github",
    name: "GitHub (PAT)",
    endpoint: "https://api.githubcopilot.com/mcp/",
    description: "Access GitHub repositories, issues, pull requests, and code via your PAT.",
    keywords: ["git", "repos", "pull requests", "issues", "code", "pat"],
    auth: "bearer",
    group: "api_key",
    featured: true,
    secretLabel: "Personal Access Token",
    secretPlaceholder: "github_pat_...",
    secretHelpUrl: "https://github.com/settings/personal-access-tokens",
  },
  {
    id: "render",
    slug: "render",
    name: "Render",
    endpoint: "https://mcp.render.com/mcp",
    description:
      "Inspect Render services, deploys, logs, and Postgres instances with your API key.",
    keywords: ["hosting", "deploy", "logs", "services", "postgres"],
    auth: "bearer",
    group: "api_key",
    featured: true,
    secretLabel: "API key",
    secretPlaceholder: "rnd_...",
    secretHelpUrl: "https://dashboard.render.com/u/settings#api-keys",
  },
  {
    id: "pagerduty",
    slug: "pagerduty",
    name: "PagerDuty",
    endpoint: "https://mcp.pagerduty.com/mcp",
    description: "Inspect PagerDuty incidents, on-call schedules, and escalation policies.",
    keywords: ["incidents", "oncall", "alerts", "ops"],
    auth: "bearer",
    group: "api_key",
    featured: true,
    secretLabel: "API token",
    secretHelpUrl: "https://support.pagerduty.com/main/docs/api-access-keys",
  },
  {
    id: "exa",
    slug: "exa",
    name: "Exa",
    endpoint: "https://mcp.exa.ai/mcp",
    description: "Run neural web search and deep page research using your Exa API key.",
    keywords: ["search", "web", "research", "news"],
    auth: "bearer",
    group: "api_key",
    featured: true,
    secretLabel: "API key",
    secretHelpUrl: "https://dashboard.exa.ai/api-keys",
  },
  {
    id: "firecrawl",
    slug: "firecrawl",
    name: "Firecrawl",
    endpoint: "https://mcp.firecrawl.dev/v2/mcp",
    description: "Crawl websites and extract clean Markdown or structured data with Firecrawl.",
    keywords: ["scrape", "crawl", "markdown", "web", "extract"],
    auth: "bearer",
    group: "api_key",
    featured: true,
    secretLabel: "API key",
    secretPlaceholder: "fc-...",
    secretHelpUrl: "https://www.firecrawl.dev/app/api-keys",
  },
  {
    id: "pipedrive",
    slug: "pipedrive",
    name: "Pipedrive",
    endpoint: "https://mcp.pipedrive.com/mcp",
    description: "Read and update Pipedrive deals, contacts, leads, and activities.",
    keywords: ["crm", "sales", "deals", "leads"],
    auth: "bearer",
    group: "api_key",
    featured: true,
    secretLabel: "API token",
  },
  {
    id: "browserbase",
    slug: "browserbase",
    name: "Browserbase",
    endpoint: "https://mcp.browserbase.com/mcp",
    description: "Automate remote headless browser sessions using your Browserbase API key.",
    keywords: ["browser", "automation", "playwright", "web"],
    auth: "bearer",
    group: "api_key",
    secretLabel: "API key",
  },
  {
    id: "postiz",
    slug: "postiz",
    name: "Postiz",
    endpoint: "https://api.postiz.com/mcp",
    description: "Schedule and inspect social media posts via your Postiz API key.",
    keywords: ["social", "marketing", "scheduling", "posts"],
    auth: "bearer",
    group: "api_key",
    secretLabel: "API key",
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

/** Find all standalone MCP server records matching a curated preset, oldest first. */
export function findServersForCuratedPreset(
  preset: CuratedRemoteMcpPreset,
  servers: readonly McpServer[],
): McpServer[] {
  const normalizedTarget = normalizeMcpEndpoint(preset.endpoint);
  const seen = new Set<string>();
  const matches: McpServer[] = [];
  for (const server of servers) {
    if (server.installId || seen.has(server.id)) continue;
    const sameEndpoint =
      Boolean(server.endpoint) && normalizeMcpEndpoint(server.endpoint) === normalizedTarget;
    if (sameEndpoint || server.slug === preset.slug) {
      seen.add(server.id);
      matches.push(server);
    }
  }
  return matches.sort(
    (a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.id.localeCompare(b.id),
  );
}

/** Find an existing standalone MCP server record matching a curated preset. */
export function findServerForCuratedPreset(
  preset: CuratedRemoteMcpPreset,
  servers: readonly McpServer[],
): McpServer | undefined {
  return findServersForCuratedPreset(preset, servers)[0];
}

function slugifyMcpSegment(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/** Choose a unique slug and display name for a new account added under a curated preset. */
export function nextPresetAccountIdentity(
  preset: CuratedRemoteMcpPreset,
  allServers: readonly McpServer[],
  customName?: string,
): { slug: string; name: string } {
  const existingSlugs = new Set(allServers.map((server) => server.slug));
  const existingForPreset = findServersForCuratedPreset(preset, allServers);
  const usedNames = new Set(existingForPreset.map((server) => server.name.trim().toLowerCase()));
  const trimmedCustom = customName?.trim() ?? "";

  let name = trimmedCustom;
  if (!name) {
    if (existingForPreset.length === 0) {
      name = preset.name;
    } else {
      let index = 2;
      while (usedNames.has(`${preset.name} #${index}`.toLowerCase())) {
        index += 1;
      }
      name = `${preset.name} #${index}`;
    }
  }

  let candidate: string;
  if (existingForPreset.length === 0 && !existingSlugs.has(preset.slug)) {
    candidate = preset.slug;
  } else {
    const customSlug = trimmedCustom ? slugifyMcpSegment(trimmedCustom) : "";
    if (customSlug) {
      candidate =
        customSlug === preset.slug || customSlug.startsWith(`${preset.slug}-`)
          ? customSlug
          : `${preset.slug}-${customSlug}`;
    } else {
      let index = Math.max(2, existingForPreset.length + 1);
      while (existingSlugs.has(`${preset.slug}-${index}`)) {
        index += 1;
      }
      candidate = `${preset.slug}-${index}`;
    }
  }

  const baseSlug = candidate.slice(0, 56).replace(/-+$/g, "") || preset.slug;
  let uniqueSlug = baseSlug;
  let suffix = 2;
  while (existingSlugs.has(uniqueSlug)) {
    const ending = `-${suffix}`;
    uniqueSlug = `${baseSlug.slice(0, 64 - ending.length).replace(/-+$/g, "")}${ending}`;
    suffix += 1;
  }

  return { slug: uniqueSlug, name };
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
