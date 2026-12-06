// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// Inherited Apache material is preserved; neutral integration changes follow LICENSE.md.

import type { AdapterContext, ManagedConnectorProvider } from "@orkbot/adapter-kit";
import type { MessageBlock } from "@orkbot/contracts";
import { appConnectCard, matchAppCatalog, matchesAppConnection } from "@orkbot/core";
import type { PrismaClient, ThreadEvents } from "@orkbot/db";
import {
  appendEventInTransaction,
  availableInSpace,
  createThreadMessageInTransaction,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@orkbot/db";
import { legacyConnectorId } from "./connector-resolution.js";

const RECENT_MESSAGES = 50;

function normalizeAppKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** Catalog data is the only source of card content; serialize dedupe with the message write. */
export async function connectApp(
  deps: { prisma: PrismaClient; events: ThreadEvents },
  providers: ManagedConnectorProvider[],
  context: AdapterContext,
  target: { id: string; spaceId: string; threadId: string; botId: string },
  app: unknown,
  effectId: string,
) {
  if (typeof app !== "string" || !app.trim() || app.length > 100) {
    return { error: "Provide an app name or slug of at most 100 characters." };
  }
  const catalog = (
    await Promise.all(
      providers.map(async (provider) => {
        try {
          const query = await provider.catalog(context, app.trim());
          // A provider's text search may not recognize a featured alias such as gcal.
          const entries = matchAppCatalog(query, app) ? query : await provider.catalog(context);
          return entries.filter((entry) => entry.connectorId === provider.describe().id);
        } catch {
          return [];
        }
      }),
    )
  ).flat();
  // An app connected through any provider counts, even if another provider lists it first.
  const entry =
    matchAppCatalog(
      catalog.filter((item) => item.connected),
      app,
    ) ?? matchAppCatalog(catalog, app);
  if (entry?.connected)
    return {
      status: "connected",
      message: "This app is already connected and its tools are available.",
    };
  const appKey = normalizeAppKey(app.trim());
  const mcpServers =
    appKey && deps.prisma.mcpServer?.findMany
      ? await deps.prisma.mcpServer.findMany({
          where: {
            enabled: true,
            ...availableInSpace(context),
            AND: [{ OR: [{ allBots: true }, { assignments: { some: { botId: target.botId } } }] }],
          },
          select: { name: true, slug: true, healthStatus: true, healthMessage: true },
        })
      : [];
  const mcpMatches = mcpServers.filter(
    (server) => normalizeAppKey(server.slug) === appKey || normalizeAppKey(server.name) === appKey,
  );
  const healthyMcp = mcpMatches.find((server) => server.healthStatus !== "error");
  if (healthyMcp) {
    return {
      status: "connected",
      message: `${healthyMcp.name} is already connected as an MCP server (source "${healthyMcp.slug}") and its tools are available. If its tools are not listed directly, call connectors_search_tools with group "${healthyMcp.slug}".`,
    };
  }
  if (!entry && mcpMatches[0]) {
    const errored = mcpMatches[0];
    const detail = errored.healthMessage
      ?.replace(/[\p{Cc}\p{Cf}]+/gu, " ")
      .trim()
      .slice(0, 200);
    return {
      error: `MCP server "${errored.name}" is already configured for this bot, but is currently unavailable${detail ? ` (${detail})` : " (reconnect it in MCP settings)"}.`,
    };
  }
  if (!entry) return { error: "No such app is available in the connector catalog." };
  const block = appConnectCard(entry);
  const committed = await deps.prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM threads WHERE id = ${target.threadId} FOR UPDATE`;
    const nonce = `connect-app:${effectId}`;
    const replayed = await tx.message.findFirst({
      where: { threadId: target.threadId, clientNonce: nonce },
      select: { id: true },
    });
    if (replayed) return null;
    // Only recent cards count as already shown; an old one far up the chat should not block a new one.
    const recent = await tx.message.findMany({
      where: { threadId: target.threadId },
      select: { blocks: true },
      orderBy: { createdAt: "desc" },
      take: RECENT_MESSAGES,
    });
    if (
      recent.some((message) =>
        (message.blocks as MessageBlock[]).some(
          (candidate) =>
            matchesAppConnection(candidate, entry.connectorId, entry.slug, legacyConnectorId()) &&
            candidate.status === "pending",
        ),
      )
    )
      return null;
    const message = await createThreadMessageInTransaction(tx, {
      threadId: target.threadId,
      botId: target.botId,
      runId: target.id,
      role: "bot",
      blocks: [block],
      clientNonce: nonce,
    });
    const event = await appendEventInTransaction(tx, {
      spaceId: target.spaceId,
      threadId: target.threadId,
      botId: target.botId,
      runId: target.id,
      type: "thread.message.created",
      payload: { messageId: message.id, role: "bot", blocks: [block] },
    });
    return event;
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  if (committed)
    await deps.events.notify(
      target.threadId,
      committed.seq,
      committed.firstResponse ? target.id : undefined,
    );
  return {
    status: "pending",
    message: committed
      ? "Connection card shown. Wait for the user to connect the app."
      : "Connection card already shown. Wait for the user to connect the app.",
  };
}
