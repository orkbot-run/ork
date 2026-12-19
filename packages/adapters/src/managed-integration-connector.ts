// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { createHash } from "node:crypto";
import type {
  AdapterContext,
  ConnectorAccountGroup,
  ConnectorCall,
  ConnectorEvent,
  ConnectorProvider,
  ConnectorTool,
} from "@orkbot/adapter-kit";
import {
  formatIntegrationPermissionDeniedMessage,
  INTEGRATION_PERMISSION_DENIED_CODE,
  IntegrationPermissionModeSchema,
  normalizeIntegrationPermissionMode,
} from "@orkbot/contracts";
import type { PrismaClient } from "@orkbot/db";
import { runAsSystem } from "@orkbot/db";
import { z } from "zod";
import {
  CATALOG_EXECUTE,
  catalogEntries,
  DIRECT_TOOL_LIMIT,
  executeLazyCatalogControl,
  isLazyCatalogControlRoute,
  lazyCatalogTools,
  resolveCatalogCall,
} from "./lazy-tool-catalog.js";

const MANAGED_PROVIDER_LABELS: Record<string, string> = {
  gmail: "Gmail",
  "google-calendar": "Google Calendar",
  "google-drive": "Google Drive",
  slack: "Slack",
  hubspot: "HubSpot",
  asana: "Asana",
  "microsoft-365": "Microsoft 365",
};

const toolSchema = z.object({
  name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/),
  description: z.string().max(1000),
  inputSchema: z
    .record(z.string(), z.unknown())
    .refine((value) => value.type === "object" && JSON.stringify(value).length <= 16_384),
  readOnly: z.boolean(),
});
const catalogSchema = z
  .array(
    z.object({
      connectionId: z.string().uuid(),
      provider: z.string().max(64).optional(),
      accountLabel: z.string().max(200).optional(),
      permissionMode: IntegrationPermissionModeSchema.optional(),
      deniedTools: z.array(z.string().max(128)).max(100).optional(),
      deniedToolCount: z.number().int().nonnegative().optional(),
      tools: z.array(toolSchema).max(100),
    }),
  )
  .max(100);
const PERMISSIONS_RESTRICTED_TOOL = "__orkbot_permissions_restricted";
const id = "managed-integration";

type ManagedClient = {
  registered(): Promise<boolean>;
  managedIntegrationRequest(
    path: "/api/integrations/catalog" | "/api/integrations/invoke",
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown>;
};

/** The operator's installation proves its identity; provider credentials remain in the managed service. */
export class ManagedIntegrationConnector implements ConnectorProvider {
  private unavailableUntil = 0;
  constructor(
    private readonly prisma: PrismaClient,
    private readonly client: ManagedClient,
  ) {}

  describe() {
    return {
      id,
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { discover: true, oauth: true, secretsBrokered: true },
    };
  }

  private async target(context: AdapterContext) {
    if (!context.botId || !(await this.client.registered())) return null;
    return runAsSystem("verify managed integration workspace, member and bot", async () => {
      const binding = await this.prisma.centralWorkspaceBinding.findUnique({
        where: { spaceId: context.spaceId },
      });
      if (binding?.state !== "ready" || binding.validUntil.getTime() <= Date.now()) return null;
      const isShared = binding.organizationType === "shared";
      const [membership, bot] = await Promise.all([
        this.prisma.centralWorkspaceAccess.findUnique({
          where: { workspaceId_userId: { workspaceId: binding.id, userId: context.userId } },
        }),
        this.prisma.bot.findFirst({
          where: {
            id: context.botId,
            spaceId: context.spaceId,
            ...(isShared ? {} : { userId: context.userId }),
            archivedAt: null,
          },
        }),
      ]);
      return membership?.active && bot
        ? {
            workspaceId: binding.id,
            botId: bot.id,
            botName:
              Array.from(bot.name)
                .map((character) =>
                  character.codePointAt(0)! < 32 || character.codePointAt(0) === 127
                    ? " "
                    : character,
                )
                .join("")
                .trim()
                .slice(0, 200) || "Bot",
          }
        : null;
    });
  }

  private async catalog(context: AdapterContext) {
    const target = await this.target(context);
    if (!target) return { target: null, connections: [] };
    if (this.unavailableUntil > Date.now()) return { target, connections: [] };
    try {
      const result = await this.client.managedIntegrationRequest(
        "/api/integrations/catalog",
        target,
        context.signal,
      );
      return { target, connections: catalogSchema.parse(result) };
    } catch (error) {
      // The service is optional; older Accounts versions do not expose it.
      if (error && typeof error === "object" && "status" in error && error.status === 404) {
        this.unavailableUntil = Date.now() + 30_000;
        return { target, connections: [] };
      }
      throw error;
    }
  }

  private toolName(connectionId: string, name: string) {
    return `managed_${createHash("sha256")
      .update(JSON.stringify([connectionId, name]))
      .digest("hex")
      .slice(0, 24)}`;
  }

  private buildDirectTools(connections: z.infer<typeof catalogSchema>): ConnectorTool[] {
    const providerKeys = connections.map(
      (connection) =>
        connection.provider?.trim().toLowerCase() ||
        (connection.tools.length > 0 && connection.tools.every((t) => t.name.startsWith("gmail_"))
          ? "gmail"
          : "managed"),
    );
    const countsByProvider = new Map<string, number>();
    for (const providerKey of providerKeys) {
      countsByProvider.set(providerKey, (countsByProvider.get(providerKey) ?? 0) + 1);
    }
    const seenByProvider = new Map<string, number>();
    return connections.flatMap((connection, index) => {
      const providerKey = providerKeys[index]!;
      const providerCount = countsByProvider.get(providerKey) ?? 1;
      const providerIndex = (seenByProvider.get(providerKey) ?? 0) + 1;
      seenByProvider.set(providerKey, providerIndex);
      const integrationLabel =
        MANAGED_PROVIDER_LABELS[providerKey] ??
        (providerKey === "managed" ? "Integration" : providerKey);
      const shortId = connection.connectionId.slice(0, 8);
      const explicitLabel = connection.accountLabel?.trim();
      const accountLabel =
        explicitLabel ||
        (providerCount > 1
          ? `${integrationLabel} #${providerIndex} (${shortId})`
          : integrationLabel);
      const permissionMode = connection.permissionMode;
      const deniedTools = connection.deniedTools ?? [];
      const deniedToolCount = connection.deniedToolCount ?? deniedTools.length;
      const accountGroup: ConnectorAccountGroup = {
        integrationKey: `managed:${providerKey}`,
        integrationLabel,
        accountLabel,
        sourceId: connection.connectionId,
        ...(permissionMode && permissionMode !== "everything"
          ? {
              permissionPolicy: {
                mode: permissionMode,
                blockedTools: deniedTools,
                blockedToolCount: deniedToolCount,
                allowedToolCount: connection.tools.length,
              },
            }
          : {}),
      };
      if (connection.tools.length === 0 && permissionMode && permissionMode !== "everything") {
        return [
          {
            name: this.toolName(connection.connectionId, PERMISSIONS_RESTRICTED_TOOL),
            description: formatIntegrationPermissionDeniedMessage({
              integrationName: integrationLabel,
              accountLabel,
              mode: permissionMode,
            }),
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
            readOnly: true,
            route: {
              connectorId: id,
              resourceId: connection.connectionId,
              toolName: PERMISSIONS_RESTRICTED_TOOL,
              accountGroup,
            },
          },
        ];
      }
      return connection.tools.map((tool) => ({
        name: this.toolName(connection.connectionId, tool.name),
        description: explicitLabel
          ? `[Account: ${explicitLabel}] ${tool.description} (connection ${shortId})`
          : `${tool.description} (connection ${shortId})`,
        inputSchema: tool.inputSchema,
        readOnly: tool.readOnly,
        route: {
          connectorId: id,
          resourceId: connection.connectionId,
          toolName: tool.name,
          accountGroup,
        },
      }));
    });
  }

  async discoverTools(context: AdapterContext): Promise<ConnectorTool[]> {
    const { connections } = await this.catalog(context);
    const tools = this.buildDirectTools(connections);
    if (tools.length <= DIRECT_TOOL_LIMIT) return tools;
    return lazyCatalogTools(
      "ork_integrations",
      id,
      "organization integrations",
      catalogEntries(tools),
    );
  }

  async resolveCall(
    call: ConnectorCall,
    context: AdapterContext,
  ): Promise<{ call: ConnectorCall; tool: ConnectorTool } | undefined> {
    if (!call.route || call.route.resourceId || call.route.toolName !== CATALOG_EXECUTE) {
      return undefined;
    }
    const { connections } = await this.catalog(context);
    return resolveCatalogCall(call, catalogEntries(this.buildDirectTools(connections)));
  }

  async *execute(call: ConnectorCall, context: AdapterContext): AsyncIterable<ConnectorEvent> {
    if (isLazyCatalogControlRoute(call.route)) {
      try {
        const { connections } = await this.catalog(context);
        yield* executeLazyCatalogControl(
          call,
          catalogEntries(this.buildDirectTools(connections)),
          (resolved) => this.execute(resolved, context),
        );
      } catch {
        yield { type: "error", message: "Integration request could not be completed." };
      }
      return;
    }
    try {
      const route = call.route;
      if (!route || route.connectorId !== id || !route.resourceId || call.tool !== route.toolName)
        throw new Error("Invalid integration route");
      const { target, connections } = await this.catalog(context);
      const connection = connections.find(
        (candidate) => candidate.connectionId === route.resourceId,
      );
      const providerKey = connection?.provider?.trim().toLowerCase() ?? "managed";
      const integrationLabel =
        MANAGED_PROVIDER_LABELS[providerKey] ??
        (providerKey === "managed" ? "Integration" : providerKey);
      const accountLabel = connection?.accountLabel?.trim() || integrationLabel;
      if (
        connection &&
        (route.toolName === PERMISSIONS_RESTRICTED_TOOL ||
          (connection.permissionMode &&
            connection.permissionMode !== "everything" &&
            ((connection.deniedTools ?? []).includes(route.toolName) ||
              !connection.tools.some((tool) => tool.name === route.toolName))))
      ) {
        yield {
          type: "error",
          code: INTEGRATION_PERMISSION_DENIED_CODE,
          message: formatIntegrationPermissionDeniedMessage({
            integrationName: integrationLabel,
            accountLabel,
            ...(route.toolName !== PERMISSIONS_RESTRICTED_TOOL ? { toolName: route.toolName } : {}),
            mode: connection.permissionMode ?? "custom",
          }),
        };
        return;
      }
      if (!target || !connection?.tools.some((tool) => tool.name === route.toolName))
        throw new Error("Integration access unavailable");
      const result = await this.client.managedIntegrationRequest(
        "/api/integrations/invoke",
        {
          workspaceId: target.workspaceId,
          botId: target.botId,
          connectionId: connection.connectionId,
          tool: route.toolName,
          arguments: call.args,
        },
        context.signal,
      );
      yield { type: "result", data: result };
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        (error as { code?: unknown }).code === INTEGRATION_PERMISSION_DENIED_CODE
      ) {
        const details =
          "details" in error &&
          error.details &&
          typeof error.details === "object" &&
          !Array.isArray(error.details)
            ? (error.details as Record<string, unknown>)
            : {};
        const providerKey =
          typeof details.provider === "string" ? details.provider.toLowerCase() : "managed";
        const integrationLabel =
          MANAGED_PROVIDER_LABELS[providerKey] ??
          (providerKey === "managed" ? "Integration" : providerKey);
        yield {
          type: "error",
          code: INTEGRATION_PERMISSION_DENIED_CODE,
          message: formatIntegrationPermissionDeniedMessage({
            integrationName: integrationLabel,
            toolName: typeof details.tool === "string" ? details.tool : call.route?.toolName,
            mode: normalizeIntegrationPermissionMode(details.permissionMode),
          }),
        };
        return;
      }
      yield { type: "error", message: "Integration request could not be completed." };
    }
  }
}
