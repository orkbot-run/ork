// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0

import type { CodexLiveCatalog } from "@orkbot/adapters";
import { mcpStdioRefusal, providerCatalogCache, validateBotModelChange } from "@orkbot/adapters";
import type { Actor } from "@orkbot/contracts";
import { canonicalPiProviderId, ModelConnectInputSchema } from "@orkbot/contracts";
import type { createRepos } from "@orkbot/db";
import { findModelCredential, Prisma, workspaceOwnerWhere } from "@orkbot/db";
import { getLogger } from "@orkbot/logging";
import { isAdmin } from "#modules/accounts/admins";
import type { createMcpServers } from "#modules/mcp/mcp-servers";
import { mcpCredentialRecords, mcpStdioPolicy } from "#modules/mcp/mcp-servers";
import type { createModelConnector } from "#modules/models/model-credentials";
import {
  createImportedModelCredential,
  prepareModelCredential,
} from "#modules/models/model-credentials";
import type { RouterDeps } from "#modules/platform/router";
import { withSerializableRetry } from "#modules/platform/serializable-retry";
import type { createRoutineAnnouncer } from "#modules/routines/routines";
import {
  assertRoutineSchedule,
  routineNextRunAt,
  routineRowData,
} from "#modules/routines/routines";
import type { AgentImportServices } from "./agent-import.js";

export function createAgentImportServices({
  deps,
  repos,
  codexCatalog,
  verifyModelConnection,
  botModelValidation,
  prepareMcpServer,
  insertMcpServer,
  announceRoutine,
}: {
  deps: RouterDeps;
  repos: ReturnType<typeof createRepos>;
  codexCatalog: CodexLiveCatalog;
  verifyModelConnection: ReturnType<typeof createModelConnector>["verifyModelConnection"];
  botModelValidation: (actor: Actor) => Parameters<typeof validateBotModelChange>[0];
  prepareMcpServer: ReturnType<typeof createMcpServers>["prepareMcpServer"];
  insertMcpServer: ReturnType<typeof createMcpServers>["insertMcpServer"];
  announceRoutine: ReturnType<typeof createRoutineAnnouncer>;
}) {
  type ImportKey = {
    credential: Parameters<typeof prepareModelCredential>[2];
    prepared: Awaited<ReturnType<typeof prepareModelCredential>>;
  };
  const agentImportServices: AgentImportServices<ImportKey> = {
    prisma: deps.prisma,
    // Serializable so the create-only key check cannot race a connection saved meanwhile.
    createBot: (actor, input) =>
      withSerializableRetry(() =>
        repos.createBot(actor, {
          ...input,
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        }),
      ),
    hasModelConnection: async (actor, provider) =>
      Boolean(await findModelCredential(deps.prisma, actor, provider)),
    mcpCredentialValues: async (actor, server) => {
      const secret = await deps.prisma.secret.findFirst({
        where: { id: server.secretId, ...workspaceOwnerWhere(actor) },
      });
      if (!secret) return null;
      // A decrypt or parse error can quote the secret, so it is neither rethrown nor logged.
      try {
        return mcpCredentialRecords(
          JSON.parse(await deps.secrets.load(secret.ciphertext, { recordId: secret.id })),
        );
      } catch {
        getLogger().warn("imported mcp server credential could not be read", {
          "mcp.server.id": server.id,
        });
        return null;
      }
    },
    connectedProviders: async (actor, providers) => {
      const rows = await deps.prisma.userModelCredential.findMany({
        where: { userId: actor.userId },
        select: { provider: true },
      });
      const have = new Set(rows.map((row) => canonicalPiProviderId(row.provider)));
      return new Set(providers.filter((provider) => have.has(canonicalPiProviderId(provider))));
    },
    validateBotModel: async (actor, provider, modelId) => {
      const result = await validateBotModelChange(botModelValidation(actor), {
        userId: actor.userId,
        spaceId: actor.spaceId,
        provider,
        model: modelId,
        thinkingLevel: undefined,
        current: { provider: null, model: null },
      });
      return result.ok ? null : result.error;
    },
    stdioAllowed: async (actor) => {
      const admin = await isAdmin(deps, actor.userId);
      return (command) => admin && !mcpStdioRefusal(command, mcpStdioPolicy(deps));
    },
    prepareModelKey: async (actor, input, signal) => {
      const connect = ModelConnectInputSchema.parse({ ...input, credentialId: null });
      const { plaintext } = await verifyModelConnection(actor, connect, signal);
      const credential = {
        provider: input.provider,
        credentialId: null,
        plaintext,
        modelId: input.modelId,
        signal,
        keepExistingDefault: true,
      };
      return {
        credential,
        prepared: await prepareModelCredential(deps, actor, credential, codexCatalog),
      };
    },
    writeModelKey: async (tx, actor, key) => {
      const row = await createImportedModelCredential(tx, actor, key.credential, key.prepared);
      return row && { id: row.id, secretId: row.secretId, provider: row.provider };
    },
    afterModelKey: (provider) =>
      (deps.providerCatalog ?? providerCatalogCache).invalidate(canonicalPiProviderId(provider)),
    prepareMcpServer,
    insertMcpServer,
    findBot: async (actor, botId) =>
      (await repos.listBots(actor)).find((bot) => bot.id === botId) ?? null,
    assertRoutineSchedule,
    routineNextRunAt,
    routineRowData,
    announceRoutine,
    notifyThread: (threadId, seq) => deps.events.notify(threadId, seq),
  };
  return agentImportServices;
}
