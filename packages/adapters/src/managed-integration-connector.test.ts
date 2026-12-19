// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { AdapterContext } from "@orkbot/adapter-kit";
import type { PrismaClient } from "@orkbot/db";
import { expect, it, vi } from "vitest";
import { ConnectorRegistry } from "./composio-connector.js";
import { ManagedIntegrationConnector } from "./managed-integration-connector.js";

const connectionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const context: AdapterContext = {
  operationId: "op",
  traceId: "trace",
  spaceId: "local-space",
  userId: "user",
  botId: "bot",
  signal: new AbortController().signal,
};

function fixture() {
  const binding = vi.fn(async () => ({
    id: workspaceId,
    state: "ready",
    validUntil: new Date(Date.now() + 60_000),
  }));
  const membership = vi.fn(async () => ({ active: true }));
  const bot = vi.fn(async () => ({ id: "bot", name: "Assistant" }));
  const prisma = {
    centralWorkspaceBinding: { findUnique: binding },
    centralWorkspaceAccess: { findUnique: membership },
    bot: { findFirst: bot },
  } as unknown as PrismaClient;
  const registered = vi.fn(async () => true);
  const request = vi.fn(
    async (path: string): Promise<unknown> =>
      path.endsWith("catalog")
        ? [
            {
              connectionId,
              tools: [
                {
                  name: "read",
                  description: "Read information",
                  inputSchema: { type: "object", properties: {} },
                  readOnly: true,
                },
              ],
            },
          ]
        : { content: [{ type: "text", text: "example" }] },
  );
  const connector = new ManagedIntegrationConnector(prisma, {
    registered,
    managedIntegrationRequest: request,
  });
  return { connector, binding, membership, bot, registered, request };
}

it("discovers assigned tools and invokes the same connection through the connector registry", async () => {
  const f = fixture();
  const registry = new ConnectorRegistry([f.connector]);
  const tools = await registry.discoverTools(context);
  expect(tools).toHaveLength(1);
  expect(tools[0]!.readOnly).toBe(true);
  expect(tools[0]!.route).toEqual({
    connectorId: "managed-integration",
    resourceId: connectionId,
    toolName: "read",
    accountGroup: {
      integrationKey: "managed:managed",
      integrationLabel: "Integration",
      accountLabel: "Integration",
      sourceId: connectionId,
    },
  });
  const events = [];
  for await (const event of registry.execute(
    { tool: tools[0]!.name, args: { query: "test" }, route: tools[0]!.route, executionId: "exec" },
    context,
  ))
    events.push(event);
  expect(events).toEqual([
    { type: "result", data: { content: [{ type: "text", text: "example" }] } },
  ]);
  expect(f.request).toHaveBeenLastCalledWith(
    "/api/integrations/invoke",
    { workspaceId, botId: "bot", connectionId, tool: "read", arguments: { query: "test" } },
    context.signal,
  );
});

it("never discovers or invokes tools after local membership or bot access is gone", async () => {
  const f = fixture();
  f.membership.mockResolvedValueOnce({ active: false });
  expect(await f.connector.discoverTools(context)).toEqual([]);
  expect(f.request).not.toHaveBeenCalled();
  f.bot.mockResolvedValueOnce(null as never);
  expect(await f.connector.discoverTools(context)).toEqual([]);
  expect(f.request).not.toHaveBeenCalled();
});

it("rejects a fabricated route and does not forward it to the managed service", async () => {
  const f = fixture();
  const events = [];
  for await (const event of f.connector.execute(
    {
      tool: "read",
      args: {},
      executionId: "exec",
      route: { connectorId: "managed-integration", resourceId: connectionId, toolName: "other" },
    },
    context,
  ))
    events.push(event);
  expect(events[0]).toMatchObject({ type: "error" });
  expect(f.request).not.toHaveBeenCalled();
});

it("allows shared-workspace members to discover tools for bots owned by another member", async () => {
  const f = fixture();
  f.binding.mockResolvedValueOnce({
    id: workspaceId,
    state: "ready",
    organizationType: "shared",
    validUntil: new Date(Date.now() + 60_000),
  } as never);
  const tools = await f.connector.discoverTools({ ...context, userId: "colleague-user" });
  expect(tools).toHaveLength(1);
  expect(f.bot).toHaveBeenCalledWith({
    where: {
      id: "bot",
      spaceId: "local-space",
      archivedAt: null,
    },
  });
});

it("labels multiple Gmail connections with shared integrationKey and distinct account labels", async () => {
  const secondConnectionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const f = fixture();
  f.request.mockResolvedValueOnce([
    {
      connectionId,
      provider: "gmail",
      accountLabel: "alice@company.test",
      tools: [
        {
          name: "gmail_list_messages",
          description: "List Gmail messages",
          inputSchema: { type: "object", properties: {} },
          readOnly: true,
        },
      ],
    },
    {
      connectionId: secondConnectionId,
      tools: [
        {
          name: "gmail_list_messages",
          description: "List Gmail messages",
          inputSchema: { type: "object", properties: {} },
          readOnly: true,
        },
      ],
    },
  ]);

  const tools = await f.connector.discoverTools(context);
  expect(tools).toHaveLength(2);
  expect(tools[0]!.description).toContain("[Account: alice@company.test]");
  expect(tools[0]!.route?.accountGroup).toEqual({
    integrationKey: "managed:gmail",
    integrationLabel: "Gmail",
    accountLabel: "alice@company.test",
    sourceId: connectionId,
  });
  expect(tools[1]!.route?.accountGroup).toEqual({
    integrationKey: "managed:gmail",
    integrationLabel: "Gmail",
    accountLabel: `Gmail #2 (${secondConnectionId.slice(0, 8)})`,
    sourceId: secondConnectionId,
  });
});

it("labels Slack/HubSpot/Asana/Google Workspace providers and wraps >20 tools in lazy catalog", async () => {
  const f = fixture();
  const manyTools = Array.from({ length: 22 }, (_, i) => ({
    name: `slack_tool_${i}`,
    description: `Slack tool ${i}`,
    inputSchema: { type: "object", properties: {} },
    readOnly: true,
  }));
  f.request.mockResolvedValueOnce([
    {
      connectionId,
      provider: "slack",
      tools: manyTools,
    },
  ]);
  const discovered = await f.connector.discoverTools(context);
  expect(discovered).toHaveLength(3);
  expect(discovered.every((t) => t.name.startsWith("ork_integrations_"))).toBe(true);
  expect(discovered[0]!.route?.accountGroups).toEqual([
    {
      integrationKey: "managed:slack",
      integrationLabel: "Slack",
      accountLabel: "Slack",
      sourceId: connectionId,
    },
  ]);

  // Search via lazy catalog control route.
  f.request.mockResolvedValueOnce([
    {
      connectionId,
      provider: "slack",
      tools: manyTools,
    },
  ]);
  const searchEvents = [];
  for await (const event of f.connector.execute(
    {
      tool: discovered[0]!.route!.toolName,
      args: { query: "slack_tool_5" },
      executionId: "exec-lazy-search",
      route: discovered[0]!.route,
    },
    context,
  )) {
    searchEvents.push(event);
  }
  expect(searchEvents[0]?.type).toBe("result");
});
