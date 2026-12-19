// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { McpServer } from "@orkbot/contracts";
import { describe, expect, it } from "vitest";
import {
  CURATED_REMOTE_MCP_PRESETS,
  findCuratedPresetForServer,
  findServerForCuratedPreset,
  findServersForCuratedPreset,
  matchesCuratedMcpQuery,
  mcpServerSiteOrigin,
  nextPresetAccountIdentity,
  normalizeMcpEndpoint,
} from "./remote-mcp-presets";

function fakeServer(overrides: Partial<McpServer>): McpServer {
  return {
    id: "srv-1",
    spaceId: "space-1",
    name: "Fixture",
    slug: "fixture",
    description: "",
    transport: "streamable_http",
    endpoint: "https://example.test/mcp",
    command: null,
    installId: null,
    allBots: true,
    enabled: true,
    oauthStatus: "none",
    oauthClientId: null,
    hasSecret: false,
    hasArgs: false,
    headerKeys: [],
    envKeys: [],
    fileKeys: [],
    verbatimResults: false,
    revision: 1,
    permissionMode: "everything",
    allowedTools: [],
    health: { status: "unknown", message: null, toolCount: null, checkedAt: null },
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    ...overrides,
  };
}

describe("curated remote MCP presets", () => {
  it("defines unique slugs, normalized HTTPS endpoints, and valid auth metadata", () => {
    const slugs = new Set<string>();
    const endpoints = new Set<string>();
    for (const preset of CURATED_REMOTE_MCP_PRESETS) {
      expect(preset.endpoint.startsWith("https://")).toBe(true);
      expect(["oauth", "none", "bearer"]).toContain(preset.auth);
      expect(["oauth", "docs", "api_key"]).toContain(preset.group);
      if (preset.transport) {
        expect(["streamable_http", "sse"]).toContain(preset.transport);
      }
      expect(slugs.has(preset.slug)).toBe(false);
      expect(endpoints.has(normalizeMcpEndpoint(preset.endpoint))).toBe(false);
      slugs.add(preset.slug);
      endpoints.add(normalizeMcpEndpoint(preset.endpoint));
    }
    for (const expected of [
      "notion",
      "figma",
      "linear",
      "sentry",
      "stripe",
      "supabase",
      "atlassian",
      "cloudflare",
      "vercel",
      "gitlab",
      "square",
      "context7",
      "deepwiki",
      "github",
      "render",
      "pagerduty",
      "exa",
      "firecrawl",
    ]) {
      expect(slugs.has(expected)).toBe(true);
    }
    // Stage 2 Closed OAuth apps remain deferred.
    for (const deferred of ["slack", "hubspot", "asana", "box"]) {
      expect(slugs.has(deferred)).toBe(false);
    }
    expect(CURATED_REMOTE_MCP_PRESETS.find((preset) => preset.id === "square")?.transport).toBe(
      "sse",
    );
  });

  it("normalizes endpoints ignoring host case and trailing slashes", () => {
    expect(normalizeMcpEndpoint("HTTPS://MCP.NOTION.COM/mcp/")).toBe("https://mcp.notion.com/mcp");
    expect(normalizeMcpEndpoint("https://mcp.stripe.com/")).toBe("https://mcp.stripe.com");
    expect(normalizeMcpEndpoint(null)).toBe("");
  });

  it("matches existing standalone servers by normalized endpoint or slug and ignores plugin servers", () => {
    const figma = CURATED_REMOTE_MCP_PRESETS.find((preset) => preset.id === "figma")!;
    const pluginOwned = fakeServer({
      id: "srv-plugin",
      slug: "figma",
      endpoint: "https://mcp.figma.com/mcp",
      installId: "inst-1",
    });
    const standaloneByEndpoint = fakeServer({
      id: "srv-endpoint",
      slug: "custom-figma",
      endpoint: "https://MCP.FIGMA.COM/mcp/",
    });
    const standaloneBySlug = fakeServer({
      id: "srv-slug",
      slug: "figma",
      endpoint: "https://other.example.test/mcp",
    });

    expect(findServerForCuratedPreset(figma, [pluginOwned])).toBeUndefined();
    expect(
      findServerForCuratedPreset(figma, [pluginOwned, standaloneBySlug, standaloneByEndpoint])?.id,
    ).toBe("srv-endpoint");
    expect(findServerForCuratedPreset(figma, [standaloneBySlug])?.id).toBe("srv-slug");
  });

  it("matches queries across name, slug, description, and keywords", () => {
    const figma = CURATED_REMOTE_MCP_PRESETS.find((preset) => preset.id === "figma")!;
    const supabase = CURATED_REMOTE_MCP_PRESETS.find((preset) => preset.id === "supabase")!;
    const context7 = CURATED_REMOTE_MCP_PRESETS.find((preset) => preset.id === "context7")!;
    const github = CURATED_REMOTE_MCP_PRESETS.find((preset) => preset.id === "github")!;
    expect(matchesCuratedMcpQuery(figma, "fig")).toBe(true);
    expect(matchesCuratedMcpQuery(figma, "design")).toBe(true);
    expect(matchesCuratedMcpQuery(supabase, "postgres")).toBe(true);
    expect(matchesCuratedMcpQuery(figma, "postgres")).toBe(false);
    expect(matchesCuratedMcpQuery(context7, "documentation")).toBe(true);
    expect(matchesCuratedMcpQuery(github, "pat")).toBe(true);
  });

  it("reverse-matches curated presets from server records and extracts site origins", () => {
    const notion = fakeServer({
      id: "srv-notion",
      slug: "custom-notion",
      endpoint: "https://mcp.notion.com/mcp/",
    });
    const pluginOwned = fakeServer({
      id: "srv-plugin",
      slug: "notion",
      endpoint: "https://mcp.notion.com/mcp",
      installId: "inst-1",
    });
    expect(findCuratedPresetForServer(notion)?.id).toBe("notion");
    expect(findCuratedPresetForServer(pluginOwned)).toBeUndefined();
    expect(mcpServerSiteOrigin("https://mcp.notion.com/mcp")).toBe("https://mcp.notion.com");
    expect(mcpServerSiteOrigin("not-a-url")).toBeNull();
  });

  it("lists all standalone accounts for a preset sorted by createdAt and generates unique slugs/names", () => {
    const notion = CURATED_REMOTE_MCP_PRESETS.find((preset) => preset.id === "notion")!;
    const first = fakeServer({
      id: "srv-1",
      slug: "notion",
      name: "Notion",
      endpoint: "https://mcp.notion.com/mcp",
      createdAt: "2026-01-01T00:00:00Z",
    });
    const second = fakeServer({
      id: "srv-2",
      slug: "notion-work",
      name: "Notion — Work",
      endpoint: "HTTPS://MCP.NOTION.COM/mcp/",
      createdAt: "2026-01-02T00:00:00Z",
    });
    const pluginOwned = fakeServer({
      id: "srv-plugin",
      slug: "notion-plugin",
      name: "Notion Plugin",
      endpoint: "https://mcp.notion.com/mcp",
      installId: "inst-1",
    });
    expect(
      findServersForCuratedPreset(notion, [second, pluginOwned, first]).map((s) => s.id),
    ).toEqual(["srv-1", "srv-2"]);

    expect(nextPresetAccountIdentity(notion, [])).toEqual({
      slug: "notion",
      name: "Notion",
    });
    expect(nextPresetAccountIdentity(notion, [first])).toEqual({
      slug: "notion-2",
      name: "Notion #2",
    });
    expect(nextPresetAccountIdentity(notion, [first], "Work")).toEqual({
      slug: "notion-work",
      name: "Work",
    });
    expect(nextPresetAccountIdentity(notion, [first, second], "Work")).toEqual({
      slug: "notion-work-2",
      name: "Work",
    });
  });
});
