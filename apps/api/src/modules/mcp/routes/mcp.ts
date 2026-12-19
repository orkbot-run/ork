// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache material is preserved; Ork changes consolidate database error matching.
// Inherited Apache-2.0 behavior is preserved. Personal Ork changes follow LICENSE.md.

import { createHash } from "node:crypto";
import { runContinueJob } from "@orkbot/adapter-kit";
import {
  ConnectorUnavailableError,
  createPluginMarketplace,
  isTransientFetchError,
  McpOAuthClientRequiredError,
  persistPreparedSecret,
  pluginPreviewDto,
  prepareApiInstall,
  prepareGraphqlInstall,
  previewPluginInstall,
  recordMcpServerHealth,
  resolveLegacySourceConfig,
  resolveSourcePresetInstall,
  sanitizeConnectorError,
  sourcePresets,
  verifyMcpInstall,
} from "@orkbot/adapters";
import type { Actor } from "@orkbot/contracts";
import {
  MCP_OAUTH_REDIRECT_MISMATCH,
  normalizeIntegrationAllowedTools,
  signupSurveyAsksTeamSize,
} from "@orkbot/contracts";
import { comparePlugins, containsSecret, matchesPluginQuery } from "@orkbot/core";
import type { Prisma } from "@orkbot/db";
import {
  AVAILABILITY_SELECT,
  availableInSpace,
  IsolationError,
  isUniqueViolation,
  itemSecretIn,
  itemSecretSpace,
  spaceAvailability,
  workspaceOwnerWhere,
} from "@orkbot/db";
import { getLogger } from "@orkbot/logging";
import { ORPCError } from "@orpc/server";
import { requireAdmin } from "#modules/accounts/admins";
import {
  chooseFocus,
  dismissFocus,
  markAppConnected,
  promptFocus,
  startOnboarding,
} from "#modules/accounts/onboarding";
import { ensureOnboardingBot } from "#modules/accounts/onboarding-bot";
import { enqueueBotIntroRun } from "#modules/bots/routes/bots";
import { searchIntegrationCatalog } from "#modules/integrations/integration-catalog";
import {
  installPlugin,
  lockPluginInstalls,
  setPluginParts,
} from "#modules/integrations/plugin-installs";
import {
  approvedPluginEntries,
  listPluginSubmissions,
  reviewPluginSubmission,
} from "#modules/integrations/plugin-submissions";
import type { RouterContext } from "#modules/platform/routes/context";
import { computerContext, meDto, requireWorkspaceAdmin } from "#modules/platform/routes/shared";
import { throttleKey, windowCounter } from "#modules/platform/window-counter";
import {
  assertNameFreeWhereAvailable,
  installVisibility,
  lockOwner,
  serverAvailability,
  serverSecretSpace,
} from "#modules/spaces/availability";
import {
  queueMcpConnectedRun,
  resolveMcpApprovalCards,
  revertConnectedMcpApprovals,
} from "../mcp-approval.js";
import { buildMcpUpdateMaterial, legacyMcpArgs } from "../mcp-material.js";
import {
  assertMcpOAuthTemplates,
  assertMcpRemoteEndpoint,
  assertMcpStdioAdmin,
  assertMcpStdioCommand,
  MCP_OAUTH_PENDING_MESSAGE,
  mayUsePrivateEndpoint,
  mcpAssignmentDto,
  mcpServerDto,
} from "../mcp-servers.js";

export function mcpRoutes(ctx: RouterContext) {
  const {
    deps,
    onboardingDeps,
    mcpOAuth,
    mcpAwaitsOAuth,
    probeMcpServer,
    beginMcpProbe,
    removeMcpServerInTransaction,
    prepareMcpServer,
    insertMcpServer,
    announceMcpServer,
    authed,
  } = ctx;
  const pluginMarketplace = createPluginMarketplace(deps.pluginMarketplaceRead);
  const integrationRequests = windowCounter(60 * 60 * 1000);
  /** Removes an install and, for a plugin, the servers, secrets and skills it added. */
  const removeInstall = async (actor: Actor, id: string) => {
    const notify: Array<{ threadId: string; seq: number }> = [];
    await deps.prisma.$transaction(async (tx) => {
      // Parts changes hold this lock while adding children; reading them without it could
      // miss a connector committed meanwhile and leave its secret behind.
      await lockPluginInstalls(tx, actor);
      const scope = await installVisibility(tx, actor);
      const existing = await tx.capabilityInstall.findFirst({ where: { id, ...scope.where } });
      if (!existing) return;
      if (existing.kind === "plugin") {
        const servers = await tx.mcpServer.findMany({
          where: {
            installId: existing.id,
            ...(actor.sharedWorkspace ? {} : { userId: actor.userId }),
          },
          select: { id: true, secretId: true },
        });
        for (const server of servers) {
          notify.push(...(await removeMcpServerInTransaction(tx, actor, server)));
        }
        await tx.agentSkill.deleteMany({ where: { installId: existing.id } });
      }
      await tx.capabilityInstall.delete({ where: { id: existing.id } });
      if (existing.secretId) {
        const shared = await tx.capabilityInstall.count({
          where: { secretId: existing.secretId },
        });
        if (shared === 0) {
          await tx.secret.deleteMany({
            where: { id: existing.secretId, ...itemSecretIn(actor) },
          });
        }
      }
    });
    for (const event of notify) await deps.events.notify(event.threadId, event.seq);
  };
  return {
    marketplace: {
      catalog: authed.marketplace.catalog.handler(async ({ input }) => {
        const publicCatalogEnabled =
          Boolean(deps.pluginMarketplaceRead) || deps.publicPluginMarketplaceEnabled === true;
        const [catalog, approved] = await Promise.all([
          publicCatalogEnabled
            ? pluginMarketplace.catalog(input.query)
            : Promise.resolve({ entries: [], unavailableRegistries: [], skippedEntries: 0 }),
          approvedPluginEntries(deps.prisma),
        ]);
        // A plugin also listed by another registry shows once, as the version we reviewed.
        const reviewed = new Set(approved.map((entry) => entry.installedSource));
        return {
          ...catalog,
          entries: [
            ...approved.filter((entry) => matchesPluginQuery(entry, input.query)),
            ...catalog.entries.filter((entry) => !reviewed.has(entry.installedSource)),
          ].sort(comparePlugins),
        };
      }),
      submissions: authed.marketplace.submissions.handler(async ({ context, input }) => {
        await requireAdmin(deps, context.actor.userId);
        return listPluginSubmissions(deps.prisma, input.status);
      }),
      review: authed.marketplace.review.handler(async ({ context, input }) => {
        await requireAdmin(deps, context.actor.userId);
        return reviewPluginSubmission(deps, input, context.signal);
      }),
    },
    capabilities: {
      sourcePresets: authed.capabilities.sourcePresets.handler(() => sourcePresets()),
      list: authed.capabilities.list.handler(async ({ context }) => {
        const { rows, isolated } = await deps.prisma.$transaction(async (tx) => {
          const scope = await installVisibility(tx, context.actor);
          return {
            isolated: scope.isolated,
            rows: await tx.capabilityInstall.findMany({
              where: scope.where,
              include: { availableIn: AVAILABILITY_SELECT },
            }),
          };
        });
        return rows.map((row) => ({
          id: row.id,
          kind: row.kind as "skill" | "plugin" | "mcp" | "api" | "connection",
          name: row.name,
          source: row.source,
          version: row.version,
          digest: row.digest,
          secretConfigured: Boolean(row.secretId),
          config: row.config as Record<string, unknown>,
          availability: isolated ? undefined : spaceAvailability(row),
          createdAt: row.createdAt.toISOString(),
        }));
      }),
      catalogSearch: authed.capabilities.catalogSearch.handler(async ({ context, input }) => {
        const baseUrl =
          deps.env.integrationsCatalogUrl ??
          (input.usePublicCatalog ? "https://integrations.sh" : undefined);
        if (!baseUrl) return { enabled: false, results: [] };
        try {
          const results = await searchIntegrationCatalog({
            baseUrl,
            query: input.query,
            signal: context.signal ?? new AbortController().signal,
            fetch: deps.remoteConnectors?.fetch,
          });
          return { enabled: true, results };
        } catch (error) {
          throw new ORPCError("BAD_GATEWAY", {
            message: error instanceof Error ? error.message : "Integration catalog search failed",
          });
        }
      }),
      install: authed.capabilities.install.handler(async ({ context, input: request }) => {
        requireWorkspaceAdmin(context.actor);
        const input = (() => {
          try {
            return request.presetId === undefined ? request : resolveSourcePresetInstall(request);
          } catch (error) {
            throw new ORPCError("BAD_REQUEST", { message: sanitizeConnectorError(error) });
          }
        })();
        if (input.kind === "plugin") {
          return installPlugin(
            {
              prisma: deps.prisma,
              secrets: deps.secrets,
              fetcher: deps.pluginRepoFetcher,
              assertEndpoint: (endpoint) => assertMcpRemoteEndpoint(endpoint, deps),
            },
            context.actor,
            input,
            context.signal,
          );
        }
        let { source, config } = resolveLegacySourceConfig(
          input.kind,
          input.source.trim(),
          input.config,
        );
        const credential = input.credential?.trim() || undefined;
        if (
          credential &&
          credential.length >= 8 &&
          (source.includes(credential) || containsSecret(config, [credential]))
        ) {
          throw new ORPCError("BAD_REQUEST", {
            message: "Put credentials only in the encrypted credential field",
          });
        }
        if (JSON.stringify(config).length > 2_000_000) {
          throw new ORPCError("BAD_REQUEST", { message: "Capability configuration is too large" });
        }
        if (
          credential &&
          input.kind !== "mcp" &&
          input.kind !== "api" &&
          input.kind !== "graphql"
        ) {
          throw new ORPCError("BAD_REQUEST", {
            message: "Credentials are only accepted for MCP, API, and GraphQL tool sources",
          });
        }
        try {
          if (input.kind === "mcp") {
            const verified = await verifyMcpInstall({
              source,
              config,
              credential,
              signal: context.signal,
              remote: deps.remoteConnectors,
              allowPrivateEndpoint: mayUsePrivateEndpoint(deps),
            });
            config = verified.config;
          }
          if (input.kind === "api") {
            const prepared = await prepareApiInstall({
              source,
              config,
              credential,
              signal: context.signal,
              remote: deps.remoteConnectors,
              allowPrivateEndpoint: mayUsePrivateEndpoint(deps),
            });
            source = prepared.source;
            config = prepared.config;
          }
          if (input.kind === "graphql") {
            const prepared = await prepareGraphqlInstall({
              source,
              config,
              credential,
              signal: context.signal,
              remote: deps.remoteConnectors,
              allowPrivateEndpoint: mayUsePrivateEndpoint(deps),
            });
            source = prepared.source;
            config = prepared.config;
          }
        } catch (error) {
          const message = sanitizeConnectorError(error);
          throw new ORPCError("BAD_REQUEST", {
            message: credential ? message.split(credential).join("[redacted]") : message,
          });
        }
        const stored = credential
          ? await deps.secrets.put(credential, {
              operationId: "capabilities.install",
              traceId: "capabilities.install",
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              signal: context.signal ?? new AbortController().signal,
            })
          : undefined;
        const digest = `sha256:${createHash("sha256")
          .update(JSON.stringify({ kind: input.kind, source, config }))
          .digest("hex")}`;
        const row = await deps.prisma.$transaction(async (tx) => {
          const scope = await installVisibility(tx, context.actor);
          if (stored) {
            // A source the user adds reaches all their spaces unless in a shared workspace.
            await tx.secret.create({
              data: {
                id: stored.id,
                spaceId: await itemSecretSpace(
                  tx,
                  context.actor.spaceId,
                  !context.actor.sharedWorkspace,
                ),
                userId: context.actor.userId,
                kind: "connector",
                ciphertext: stored.ciphertext,
              },
            });
          }
          return tx.capabilityInstall.create({
            data: {
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              allSpaces: !scope.isolated,
              kind: input.kind,
              name: input.name.trim(),
              source,
              secretId: stored?.id,
              config: config as Prisma.InputJsonValue,
              digest,
              version: "1.0.0",
            },
          });
        });
        return {
          id: row.id,
          kind: row.kind as "skill" | "plugin" | "mcp" | "api" | "connection",
          name: row.name,
          source: row.source,
          version: row.version,
          digest: row.digest,
          secretConfigured: Boolean(row.secretId),
          config: row.config as Record<string, unknown>,
          availability: spaceAvailability(row),
          createdAt: row.createdAt.toISOString(),
        };
      }),
      pluginPreview: authed.capabilities.pluginPreview.handler(async ({ context, input }) => {
        try {
          const preview = await previewPluginInstall({
            source: input.source,
            signal: context.signal,
            fetcher: deps.pluginRepoFetcher,
          });
          for (const server of preview.mcpServers) {
            await assertMcpRemoteEndpoint(server.endpoint, deps);
          }
          // Browse lists only plugins that install completely; one that turns out partial leaves it.
          if (preview.skipped.some((part) => part.kind !== "unsupported_field"))
            pluginMarketplace.markUnreadable(input.source);
          else pluginMarketplace.clearUnreadable(input.source);
          return {
            ...pluginPreviewDto(preview),
            pinnedSource: `${preview.source.gitUrl}@${preview.resolvedSha}${preview.source.subdir ? `#${preview.source.subdir}` : ""}`,
            installedSource: `${preview.source.gitUrl}${preview.source.subdir ? `#${preview.source.subdir}` : ""}`,
          };
        } catch (error) {
          // Only content we can't support leaves browse; a slow or failing GitHub is retried.
          if (!isTransientFetchError(error)) pluginMarketplace.markUnreadable(input.source);
          throw new ORPCError("BAD_REQUEST", {
            message: "Could not preview a supported plugin from this repository",
          });
        }
      }),
      remove: authed.capabilities.remove.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        await removeInstall(context.actor, input.id);
        return { ok: true as const };
      }),
      pluginParts: authed.capabilities.pluginParts.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        const notify: Array<{ threadId: string; seq: number }> = [];
        const install = await setPluginParts(
          {
            prisma: deps.prisma,
            secrets: deps.secrets,
            fetcher: deps.pluginRepoFetcher,
            assertEndpoint: (endpoint) => assertMcpRemoteEndpoint(endpoint, deps),
            removeServer: async (tx, server) =>
              notify.push(...(await removeMcpServerInTransaction(tx, context.actor, server))),
          },
          context.actor,
          input,
          context.signal,
        );
        for (const event of notify) await deps.events.notify(event.threadId, event.seq);
        if (!install) await removeInstall(context.actor, input.id);
        return { install };
      }),
      requestIntegration: authed.capabilities.requestIntegration.handler(
        async ({ context, input }) => {
          if (integrationRequests(throttleKey(context.actor.userId)) > 5) {
            throw new ORPCError("TOO_MANY_REQUESTS", {
              message: "Too many integration requests. Please try again later.",
            });
          }
          getLogger().info("capabilities.integration_requested", {
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
            name: input.name,
            hasDetails: Boolean(input.details?.trim()),
          });
          const admins = deps.env?.adminEmails ?? [];
          if (deps.email && admins.length > 0) {
            const requester = await deps.prisma?.user
              ?.findUnique({
                where: { id: context.actor.userId },
                select: { email: true, name: true },
              })
              .catch(() => null);
            const requesterLabel =
              requester?.name && requester?.email
                ? `${requester.name} <${requester.email}>`
                : (requester?.email ?? context.actor.email ?? context.actor.userId);
            const text = [
              `Integration requested: ${input.name}`,
              `Requested by: ${requesterLabel}`,
              `Workspace: ${context.actor.spaceId}`,
              input.details?.trim() ? `\nDetails:\n${input.details.trim()}` : "",
            ]
              .filter(Boolean)
              .join("\n");
            const email = deps.email;
            for (const admin of admins) {
              void email
                .send({
                  to: admin,
                  subject: `Integration request: ${input.name}`,
                  text,
                })
                .catch((error) => deps.onEmailError?.(error));
            }
          }
          return { ok: true } as const;
        },
      ),
    },
    mcp: {
      servers: {
        list: authed.mcp.servers.list.handler(async ({ context }) => {
          const rows = await deps.prisma.mcpServer.findMany({
            where: availableInSpace(context.actor),
            include: { availableIn: AVAILABILITY_SELECT },
            orderBy: [{ name: "asc" }, { createdAt: "asc" }],
          });
          const secretIds = rows.flatMap((row) => (row.secretId ? [row.secretId] : []));
          const secrets = secretIds.length
            ? await deps.prisma.secret.findMany({
                where: {
                  id: { in: secretIds },
                  ...itemSecretIn(context.actor),
                },
                select: { id: true, ciphertext: true },
              })
            : [];
          const ciphertextById = new Map(secrets.map((secret) => [secret.id, secret.ciphertext]));
          return Promise.all(
            rows.map(async (row) =>
              mcpServerDto(
                row,
                await mcpOAuth.summaryForCiphertext(
                  row.secretId ? ciphertextById.get(row.secretId) : undefined,
                  row.secretId ?? undefined,
                ),
              ),
            ),
          );
        }),
        create: authed.mcp.servers.create.handler(async ({ context, input }) => {
          requireWorkspaceAdmin(context.actor);
          const stored = await prepareMcpServer(context.actor, input);
          const row = await deps.prisma
            .$transaction((tx) =>
              insertMcpServer(tx, context.actor, input, stored, { everywhere: true }),
            )
            .catch((error: unknown) => {
              // The slug comes from the name, so this is a second server with the same name.
              if (isUniqueViolation(error)) {
                throw new ORPCError("CONFLICT", {
                  message: "An MCP server with that name already exists.",
                });
              }
              throw error;
            });
          return announceMcpServer(row, context.actor);
        }),
        update: authed.mcp.servers.update.handler(async ({ context, input }) => {
          requireWorkspaceAdmin(context.actor);
          if ("name" in input) {
            const updated = await deps.prisma.$transaction(async (tx) => {
              const existing = await tx.mcpServer.findFirst({
                where: { id: input.id, ...availableInSpace(context.actor) },
                select: { id: true },
              });
              if (!existing) throw new IsolationError();
              return tx.mcpServer.update({
                where: { id: existing.id },
                data: { name: input.name.trim() },
                include: { availableIn: AVAILABILITY_SELECT },
              });
            });
            const oauth = await mcpOAuth.summaryFor(updated, context.actor);
            return mcpServerDto(updated, oauth);
          }
          for (let attempt = 0; attempt < 5; attempt++) {
            const { existing, existingSecret } = await deps.prisma.$transaction(async (tx) => {
              const existing = await tx.mcpServer.findFirst({
                where: {
                  id: input.id,
                  ...availableInSpace(context.actor),
                },
              });
              if (!existing) throw new IsolationError();
              const existingSecret = existing.secretId
                ? await tx.secret.findFirst({
                    where: {
                      id: existing.secretId,
                      ...itemSecretIn(context.actor),
                    },
                  })
                : null;
              return { existing, existingSecret };
            });
            let existingMaterial: Record<string, unknown> = {};
            if (existingSecret) {
              try {
                const value = JSON.parse(
                  await deps.secrets.load(existingSecret.ciphertext, existingSecret.id),
                );
                if (value && typeof value === "object" && !Array.isArray(value))
                  existingMaterial = value as Record<string, unknown>;
              } catch {
                /* Existing malformed secrets are replaced only when new credentials are supplied. */
              }
            }
            const config =
              "config" in input
                ? input.config
                : {
                    slug: existing.slug,
                    name: existing.name,
                    description: existing.description,
                    enabled: existing.enabled,
                    verbatimResults: existing.verbatimResults,
                    transport: existing.transport as "streamable_http" | "sse",
                    endpoint: existing.endpoint!,
                    headers: (existingMaterial.headers ?? {}) as Record<string, string>,
                    secret: input.secret,
                  };
            if (!("config" in input) && existing.transport === "stdio") {
              throw new ORPCError("BAD_REQUEST", { message: "A remote MCP server is required" });
            }
            const nextEndpoint = "endpoint" in config ? config.endpoint : null;
            if (existing.endpoint !== nextEndpoint) {
              await assertMcpRemoteEndpoint(nextEndpoint, deps);
            }
            if (config.transport === "stdio") {
              await assertMcpStdioCommand(config.command, context.actor, deps);
              await assertMcpRemoteEndpoint(config.oauthClient?.authorizationServer, deps);
            } else if (existing.transport === "stdio") {
              await assertMcpStdioAdmin(context.actor, deps);
            }
            const endpointChanged = existing.endpoint !== nextEndpoint;
            existingMaterial.args ??= legacyMcpArgs(existing.args);
            const update = buildMcpUpdateMaterial(existingMaterial, config, {
              clearOAuth: endpointChanged,
              endpointChanged,
              commandChanged: existing.command !== ("command" in config ? config.command : null),
            });
            if (update.action === "store" && config.transport === "stdio") {
              await assertMcpRemoteEndpoint(
                update.material.oauthClient?.authorization_server,
                deps,
              );
              assertMcpOAuthTemplates(
                update.material.env ?? {},
                update.material.files ?? {},
                Boolean(update.material.oauthClient),
              );
            }
            const stored =
              update.action === "store" && Object.keys(update.material).length > 0
                ? await deps.secrets.put(
                    JSON.stringify(update.material),
                    computerContext(context.actor, "mcp", "mcp.update"),
                  )
                : null;
            const clearing = update.action === "store" && Object.keys(update.material).length === 0;
            const row = await persistPreparedSecret(
              deps.prisma,
              deps.secrets,
              stored ?? undefined,
              () =>
                deps.prisma.$transaction(async (tx) => {
                  // A rename claims a name; availability changes take that lock before the secret,
                  // so this takes it first too and the two can never wait on each other.
                  if (config.slug !== existing.slug)
                    await lockOwner(
                      tx,
                      context.actor.sharedWorkspace
                        ? `space:${context.actor.spaceId}`
                        : context.actor.userId,
                      "names:mcpServer",
                    );
                  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('mcp-oauth-material'), hashtext(${input.id}))`;
                  const current = await tx.mcpServer.findFirst({
                    where: {
                      id: input.id,
                      ...availableInSpace(context.actor),
                    },
                  });
                  if (!current) throw new IsolationError();
                  if (
                    current.revision !== existing.revision ||
                    current.secretId !== existing.secretId ||
                    current.endpoint !== existing.endpoint
                  )
                    return null;
                  if (current.secretId)
                    await tx.$queryRaw`SELECT id FROM secrets WHERE id = ${current.secretId} FOR UPDATE`;
                  const secret = current.secretId
                    ? await tx.secret.findFirst({
                        where: {
                          id: current.secretId,
                          ...itemSecretIn(context.actor),
                        },
                      })
                    : null;
                  if (secret?.ciphertext !== existingSecret?.ciphertext) return null;
                  if (config.slug !== current.slug)
                    await assertNameFreeWhereAvailable(
                      tx,
                      "mcpServer",
                      context.actor,
                      config.slug,
                      await serverAvailability(tx, current),
                      current.id,
                    );
                  if (stored) {
                    await tx.secret.create({
                      data: {
                        id: stored.id,
                        userId: context.actor.userId,
                        spaceId:
                          (await serverSecretSpace(tx, current)) ??
                          (await itemSecretSpace(
                            tx,
                            context.actor.spaceId,
                            !context.actor.sharedWorkspace,
                          )),
                        kind: "mcp",
                        ciphertext: stored.ciphertext,
                      },
                    });
                  }
                  const updated = await tx.mcpServer.update({
                    where: { id: existing.id },
                    data: {
                      slug: config.slug,
                      name: config.name,
                      description: config.description,
                      transport: config.transport,
                      endpoint: nextEndpoint,
                      command: "command" in config ? config.command : null,
                      args: [],
                      hasArgs: update.action === "store" && Boolean(update.material.args?.length),
                      env: ("env" in config
                        ? Object.fromEntries(Object.keys(config.env).map((key) => [key, true]))
                        : {}) as Prisma.InputJsonValue,
                      // Omitted files are kept in the material, so the keys follow it.
                      ...(update.action === "store"
                        ? {
                            files: Object.fromEntries(
                              Object.keys(update.material.files ?? {}).map((key) => [key, true]),
                            ) as Prisma.InputJsonValue,
                          }
                        : {}),
                      headers: ("headers" in config
                        ? Object.fromEntries(Object.keys(config.headers).map((key) => [key, true]))
                        : {}) as Prisma.InputJsonValue,
                      enabled: config.enabled,
                      verbatimResults: config.verbatimResults,
                      revision: { increment: 1 },
                      // The old verdict is about the old config.
                      healthStatus: "unknown",
                      healthMessage: null,
                      healthToolCount: null,
                      healthCheckedAt: null,
                      ...(stored ? { secretId: stored.id } : clearing ? { secretId: null } : {}),
                    },
                  });
                  if ((stored || clearing) && existing.secretId)
                    await tx.secret.deleteMany({
                      where: {
                        id: existing.secretId,
                        ...itemSecretIn(context.actor),
                      },
                    });
                  return updated;
                }),
            );
            if (row) {
              const oauth = await mcpOAuth.summaryFor(row, context.actor);
              return mcpServerDto(await beginMcpProbe(row, context.actor, oauth), oauth);
            }
          }
          throw new ORPCError("CONFLICT", { message: "MCP credentials changed; retry" });
        }),
        test: authed.mcp.servers.test.handler(async ({ context, input }) => {
          requireWorkspaceAdmin(context.actor);
          const scope = { id: input.id, ...availableInSpace(context.actor) };
          const server = await deps.prisma.mcpServer.findFirst({ where: scope });
          if (!server) throw new IsolationError();
          const oauth = await mcpOAuth.summaryFor(server, context.actor);
          if (!deps.mcp) {
            await recordMcpServerHealth(deps.prisma, server.id, {
              status: "error",
              message: "This server cannot be checked from here.",
            });
          } else if (await mcpAwaitsOAuth(server, context.actor, oauth)) {
            await recordMcpServerHealth(deps.prisma, server.id, {
              status: "unknown",
              message: MCP_OAUTH_PENDING_MESSAGE,
            });
          } else {
            await probeMcpServer(server, context.actor);
          }
          const fresh = await deps.prisma.mcpServer.findFirst({ where: scope });
          if (!fresh) throw new IsolationError();
          return mcpServerDto(fresh, oauth);
        }),
        tools: authed.mcp.servers.tools.handler(async ({ context, input }) => {
          const scope = { id: input.id, ...availableInSpace(context.actor) };
          const server = await deps.prisma.mcpServer.findFirst({ where: scope });
          if (!server) throw new IsolationError();
          if (!deps.mcp?.listServerTools || !server.enabled) return [];
          const oauth = await mcpOAuth.summaryFor(server, context.actor);
          if (
            oauth.status === "reconnect" ||
            (await mcpAwaitsOAuth(server, context.actor, oauth))
          ) {
            return [];
          }
          try {
            return await deps.mcp.listServerTools(server, {
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              sharedWorkspace: context.actor.sharedWorkspace,
              signal: context.signal,
            });
          } catch {
            getLogger().warn("mcp.servers.tools failed", { "mcp.server.id": server.id });
            return [];
          }
        }),
        agents: authed.mcp.servers.agents.handler(async ({ context, input }) => {
          requireWorkspaceAdmin(context.actor);
          const owner = workspaceOwnerWhere(context.actor);
          const { server, assignments, seqs } = await deps.prisma.$transaction(async (tx) => {
            const existing = await tx.mcpServer.findFirst({
              where: { id: input.id, ...availableInSpace(context.actor) },
              select: { id: true },
            });
            if (!existing) throw new IsolationError();
            const server = await tx.mcpServer.update({
              where: { id: existing.id },
              data: { allBots: input.allBots },
              include: { availableIn: AVAILABILITY_SELECT },
            });
            let seqs: Array<{ threadId: string; seq: number }> = [];
            // Under allBots the assignments stay as they were, so choosing agents again restores them.
            if (!input.allBots) {
              const botIds = [...new Set(input.botIds)];
              const bots = await tx.bot.findMany({
                where: { ...owner, id: { in: botIds } },
                select: { id: true },
              });
              if (bots.length !== botIds.length) throw new IsolationError();
              const previous = await tx.botMcpServer.findMany({
                where: { ...owner, serverId: server.id },
                select: { botId: true },
              });
              const removed = previous
                .map((row) => row.botId)
                .filter((botId) => !botIds.includes(botId));
              await tx.botMcpServer.deleteMany({
                where: { ...owner, serverId: server.id, botId: { in: removed } },
              });
              await tx.botMcpServer.createMany({
                data: botIds.map((botId) => ({
                  spaceId: context.actor.spaceId,
                  userId: context.actor.userId,
                  botId,
                  serverId: server.id,
                })),
                skipDuplicates: true,
              });
              seqs = (
                await Promise.all(
                  removed.map((botId) =>
                    revertConnectedMcpApprovals(
                      onboardingDeps,
                      context.actor,
                      { botId, serverId: server.id, status: "pending" },
                      tx,
                    ),
                  ),
                )
              ).flat();
            }
            const assignments = await tx.botMcpServer.findMany({
              where: { ...owner, serverId: server.id },
              orderBy: { createdAt: "asc" },
            });
            return { server, assignments, seqs };
          });
          for (const event of seqs) await deps.events.notify(event.threadId, event.seq);
          const oauth = await mcpOAuth.summaryFor(server, context.actor);
          return {
            server: mcpServerDto(server, oauth),
            assignments: assignments.map(mcpAssignmentDto),
          };
        }),
        permissions: authed.mcp.servers.permissions.handler(async ({ context, input }) => {
          requireWorkspaceAdmin(context.actor);
          const allowedTools =
            input.permissionMode === "custom"
              ? normalizeIntegrationAllowedTools(input.allowedTools)
              : [];
          const updated = await deps.prisma.$transaction(async (tx) => {
            const existing = await tx.mcpServer.findFirst({
              where: { id: input.id, ...availableInSpace(context.actor) },
              select: { id: true },
            });
            if (!existing) throw new IsolationError();
            return tx.mcpServer.update({
              where: { id: existing.id },
              data: {
                permissionMode: input.permissionMode,
                allowedTools: allowedTools as Prisma.InputJsonValue,
              },
              include: { availableIn: AVAILABILITY_SELECT },
            });
          });
          const oauth = await mcpOAuth.summaryFor(updated, context.actor);
          return mcpServerDto(updated, oauth);
        }),
        remove: authed.mcp.servers.remove.handler(async ({ context, input }) => {
          requireWorkspaceAdmin(context.actor);
          const server = await deps.prisma.mcpServer.findFirst({
            where: {
              id: input.id,
              ...availableInSpace(context.actor),
            },
            select: { id: true, secretId: true },
          });
          if (!server) throw new IsolationError();
          // Assignments cascade; the encrypted credential must go with the server.
          // Cards are closed first, including ones that were never assigned.
          const seqs = await deps.prisma.$transaction((tx) =>
            removeMcpServerInTransaction(tx, context.actor, server),
          );
          for (const event of seqs) await deps.events.notify(event.threadId, event.seq);
          return { ok: true as const };
        }),
      },
      assignments: {
        all: authed.mcp.assignments.all.handler(async ({ context }) => {
          const rows = await deps.prisma.botMcpServer.findMany({
            where: {
              ...workspaceOwnerWhere(context.actor),
              bot: { archivedAt: null },
              server: availableInSpace(context.actor),
            },
            orderBy: { createdAt: "asc" },
          });
          return rows.map(mcpAssignmentDto);
        }),
        list: authed.mcp.assignments.list.handler(async ({ context, input }) => {
          const bot = await deps.prisma.bot.findFirst({
            where: {
              id: input.botId,
              ...workspaceOwnerWhere(context.actor),
            },
            select: { id: true },
          });
          if (!bot) throw new IsolationError();
          const rows = await deps.prisma.botMcpServer.findMany({
            where: {
              botId: bot.id,
              ...workspaceOwnerWhere(context.actor),
              server: availableInSpace(context.actor),
            },
            orderBy: { createdAt: "asc" },
          });
          return rows.map(mcpAssignmentDto);
        }),
        approve: authed.mcp.assignments.approve.handler(async ({ context, input }) => {
          requireWorkspaceAdmin(context.actor);
          const row = await resolveMcpApprovalCards(
            onboardingDeps,
            context.actor,
            {
              botId: input.botId,
              serverId: input.serverId,
              status: "connected",
              threadId: input.threadId,
            },
            async (tx, decision) => {
              if (!decision.assign) throw new IsolationError();
              const [bot, server] = await Promise.all([
                tx.bot.findFirst({
                  where: {
                    id: input.botId,
                    ...workspaceOwnerWhere(context.actor),
                  },
                  select: { id: true },
                }),
                tx.mcpServer.findFirst({
                  where: {
                    id: input.serverId,
                    ...availableInSpace(context.actor),
                    enabled: true,
                  },
                  select: { id: true },
                }),
              ]);
              if (!bot || !server) throw new IsolationError();
              const assignment = await tx.botMcpServer.upsert({
                where: { botId_serverId: { botId: bot.id, serverId: server.id } },
                create: {
                  spaceId: context.actor.spaceId,
                  userId: context.actor.userId,
                  botId: bot.id,
                  serverId: server.id,
                  allowAllTools: true,
                  allowedTools: [],
                },
                update: {},
              });
              const runId =
                input.threadId && decision.resolved
                  ? await queueMcpConnectedRun(tx, context.actor, {
                      botId: bot.id,
                      serverId: server.id,
                      threadId: input.threadId,
                    })
                  : null;
              return { assignment, runId };
            },
          );
          if (!row) throw new IsolationError();
          if (row.runId) {
            // The queued run is durable; a missed wake is repaired by the reconciler.
            await deps.jobs.enqueue(runContinueJob(row.runId)).catch((error) => {
              getLogger().error("mcp connected enqueue", error);
            });
          }
          return mcpAssignmentDto(row.assignment);
        }),
        dismiss: authed.mcp.assignments.dismiss.handler(async ({ context, input }) => {
          requireWorkspaceAdmin(context.actor);
          // Not now resolves the card only. Assignments are never touched
          // here: a stale card must not delete a live connection, and server
          // removal belongs to the MCP settings surface.
          await resolveMcpApprovalCards(onboardingDeps, context.actor, {
            botId: input.botId,
            serverId: input.serverId,
            status: "dismissed",
            threadId: input.threadId,
          });
          return { ok: true as const };
        }),
        replace: authed.mcp.assignments.replace.handler(async ({ context, input }) => {
          requireWorkspaceAdmin(context.actor);
          const { rows, seqs } = await deps.prisma.$transaction(async (tx) => {
            const bot = await tx.bot.findFirst({
              where: {
                id: input.botId,
                ...workspaceOwnerWhere(context.actor),
              },
              select: { id: true },
            });
            if (!bot) throw new IsolationError();
            const servers = await tx.mcpServer.findMany({
              where: {
                id: { in: input.assignments.map((assignment) => assignment.serverId) },
                ...availableInSpace(context.actor),
              },
              select: { id: true },
            });
            if (servers.length !== input.assignments.length) throw new IsolationError();
            const previous = await tx.botMcpServer.findMany({
              where: {
                botId: bot.id,
                ...workspaceOwnerWhere(context.actor),
              },
              select: { serverId: true },
            });
            const nextIds = new Set(input.assignments.map((assignment) => assignment.serverId));
            const removed = previous
              .map((row) => row.serverId)
              .filter((serverId) => !nextIds.has(serverId));
            await tx.botMcpServer.deleteMany({
              where: {
                botId: bot.id,
                ...workspaceOwnerWhere(context.actor),
              },
            });
            if (input.assignments.length)
              await tx.botMcpServer.createMany({
                data: input.assignments.map((assignment) => ({
                  spaceId: context.actor.spaceId,
                  userId: context.actor.userId,
                  botId: bot.id,
                  serverId: assignment.serverId,
                  allowAllTools: assignment.allowAllTools,
                  allowedTools: assignment.allowedTools as Prisma.InputJsonValue,
                })),
              });
            const seqs = (
              await Promise.all(
                removed.map((serverId) =>
                  revertConnectedMcpApprovals(
                    onboardingDeps,
                    context.actor,
                    { botId: bot.id, serverId, status: "pending" },
                    tx,
                  ),
                ),
              )
            ).flat();
            const rows = await tx.botMcpServer.findMany({
              where: {
                botId: bot.id,
                ...workspaceOwnerWhere(context.actor),
              },
              orderBy: { createdAt: "asc" },
            });
            return { rows, seqs };
          });
          for (const event of seqs) await deps.events.notify(event.threadId, event.seq);
          return rows.map(mcpAssignmentDto);
        }),
      },
      oauth: {
        begin: authed.mcp.oauth.begin.handler(async ({ context, input }) => {
          requireWorkspaceAdmin(context.actor);
          try {
            const expectedRedirect = new URL("/mcp/oauth/callback", deps.env.webOrigin).toString();
            // Native clients omit the redirect; the registered web callback is always used.
            if (input.redirectUri && new URL(input.redirectUri).toString() !== expectedRedirect) {
              throw new ORPCError(MCP_OAUTH_REDIRECT_MISMATCH, {
                status: 400,
                message: "The sign-in address does not match this server's configuration.",
              });
            }
            if (input.redirectUri && input.loopbackPort !== undefined) {
              throw new ORPCError(MCP_OAUTH_REDIRECT_MISMATCH, {
                status: 400,
                message: "The sign-in address does not match this server's configuration.",
              });
            }
            const loopbackRedirectUri =
              input.loopbackPort !== undefined
                ? `http://127.0.0.1:${input.loopbackPort}/mcp/oauth/callback`
                : undefined;
            return await mcpOAuth.begin({
              serverId: input.serverId,
              redirectUri: expectedRedirect,
              ...(loopbackRedirectUri ? { loopbackRedirectUri } : {}),
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              sharedWorkspace: context.actor.sharedWorkspace,
            });
          } catch (error) {
            if (error instanceof ORPCError) throw error;
            if (error instanceof McpOAuthClientRequiredError) {
              await recordMcpServerHealth(
                deps.prisma,
                input.serverId,
                { status: "error", message: error.message },
                error.revision,
              );
              throw new ORPCError(error.code, { status: 400, message: error.message });
            }
            throw new ORPCError("BAD_REQUEST", {
              message: error instanceof Error ? error.message : "Could not start MCP OAuth",
            });
          }
        }),
        complete: authed.mcp.oauth.complete.handler(async ({ context, input }) => {
          requireWorkspaceAdmin(context.actor);
          try {
            // complete() consumes the session, so which server it belongs to is read first.
            const session = deps.mcp
              ? await deps.prisma.mcpOAuthSession
                  .findFirst({
                    where: {
                      id: input.sessionId,
                      spaceId: context.actor.spaceId,
                      userId: context.actor.userId,
                    },
                    select: { serverId: true },
                  })
                  .catch(() => null)
              : null;
            await mcpOAuth.complete({
              ...input,
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              sharedWorkspace: context.actor.sharedWorkspace,
            });
            if (session) {
              // The account is connected now: check the server so it shows ok/error.
              void (async () => {
                const server = await deps.prisma.mcpServer.findFirst({
                  where: {
                    id: session.serverId,
                    ...availableInSpace(context.actor),
                  },
                });
                if (server)
                  await beginMcpProbe(
                    server,
                    context.actor,
                    await mcpOAuth.summaryFor(server, context.actor),
                  );
              })().catch((error) =>
                getLogger().error("mcp server probe after oauth failed", error),
              );
            }
            return { ok: true as const };
          } catch (error) {
            throw new ORPCError("BAD_REQUEST", {
              message: error instanceof Error ? error.message : "Could not complete MCP OAuth",
            });
          }
        }),
        disconnect: authed.mcp.oauth.disconnect.handler(async ({ context, input }) => {
          requireWorkspaceAdmin(context.actor);
          await mcpOAuth.disconnect({
            ...input,
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
            sharedWorkspace: context.actor.sharedWorkspace,
          });
          // A health check from before the disconnect would otherwise still read as connected.
          const server = await deps.prisma.mcpServer.findFirst({
            where: {
              id: input.serverId,
              ...availableInSpace(context.actor),
            },
            select: { id: true },
          });
          if (server)
            await recordMcpServerHealth(deps.prisma, server.id, {
              status: "unknown",
              message: MCP_OAUTH_PENDING_MESSAGE,
            });
          return { ok: true as const };
        }),
      },
    },
    onboarding: {
      ensureFirstBot: authed.onboarding.ensureFirstBot.handler(async ({ context }) => {
        const me = await meDto(deps, context.actor);
        const bot = await ensureOnboardingBot(
          deps.prisma,
          ctx.repos,
          context.actor,
          !me.needsModel,
        );
        if (bot) {
          await enqueueBotIntroRun(deps, context.actor, bot).catch((error) => {
            getLogger().error("primary Ork intro enqueue", error);
          });
        }
        return bot;
      }),
      signupSurvey: authed.onboarding.signupSurvey.handler(async ({ context, input }) => {
        const answers = {
          reason: input.reason || null,
          use: input.use ?? null,
          teamSize: signupSurveyAsksTeamSize(input.use) ? (input.teamSize ?? null) : null,
          source: input.source || null,
        };
        const saved = await deps.prisma.signupSurvey.upsert({
          where: { userId: context.actor.userId },
          create: { userId: context.actor.userId, ...answers },
          update: answers,
        });
        deps.analytics?.capture(
          context.actor.userId,
          {
            name: "signup_survey_answered",
            skipped: Object.values(answers).every((answer) => answer === null),
            ...(answers.use ? { use: answers.use } : {}),
            ...(answers.teamSize ? { teamSize: answers.teamSize } : {}),
          },
          // The first save's time keeps a resubmission a duplicate of the same event.
          { id: context.actor.userId, at: saved.createdAt },
        );
        return { ok: true as const };
      }),
      start: authed.onboarding.start.handler(async ({ context, input }) => {
        await startOnboarding(onboardingDeps, context.actor, input.botId);
        return { ok: true as const };
      }),
      promptFocus: authed.onboarding.promptFocus.handler(async ({ context, input }) => {
        await promptFocus(onboardingDeps, context.actor, input.botId);
        return { ok: true as const };
      }),
      choose: authed.onboarding.choose.handler(async ({ context, input }) => {
        await chooseFocus(onboardingDeps, context.actor, input.botId, input.optionId);
        return { ok: true as const };
      }),
      dismissFocus: authed.onboarding.dismissFocus.handler(async ({ context, input }) => {
        await dismissFocus(onboardingDeps, context.actor, input.botId);
        return { ok: true as const };
      }),
      appConnected: authed.onboarding.appConnected.handler(async ({ context, input }) => {
        try {
          await markAppConnected(
            onboardingDeps,
            context.actor,
            input.botId,
            input.provider,
            input.connectorId,
            input.threadId,
            input.messageId,
          );
        } catch (error) {
          if (error instanceof ConnectorUnavailableError)
            throw new ORPCError("BAD_REQUEST", { message: error.message });
          throw error;
        }
        return { ok: true as const };
      }),
    },
    integrationSetup: {
      get: authed.integrationSetup.get.handler(async () => ({
        canConfigure: false,
        needsSetup: false,
        webUrl: new URL("/integrations/setup", deps.env.webOrigin).toString(),
        providers: (await deps.connectors.configuredProviders()).map((provider) => ({
          ...provider,
          configured: true,
        })),
      })),
      save: authed.integrationSetup.save.handler(() => {
        throw new ORPCError("FORBIDDEN");
      }),
    },
  };
}
