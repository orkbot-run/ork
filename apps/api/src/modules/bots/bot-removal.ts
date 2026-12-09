// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0

import { destroyBot } from "@orkbot/adapters";
import type { Actor } from "@orkbot/contracts";
import type { createRepos } from "@orkbot/db";
import type { RouterDeps } from "#modules/platform/router";

export function createBotRemoval(deps: RouterDeps, repos: ReturnType<typeof createRepos>) {
  const removeBot = async (
    actor: Actor,
    botId: string,
    options: Parameters<typeof destroyBot>[3],
  ) => {
    const bot = await repos.getBot(actor, botId, { includeArchived: true });
    await destroyBot(
      {
        prisma: deps.prisma,
        sandbox: deps.sandbox,
        home: deps.home,
        jobs: deps.jobs,
        artifacts: deps.artifacts,
        secretStore: deps.secrets,
        dataDir: deps.dataDir,
        messagingInstallations: deps.messagingInstallations,
      },
      bot,
      {
        operationId: "destroy",
        traceId: "destroy",
        spaceId: actor.spaceId,
        userId: actor.userId,
        ...(actor.sharedWorkspace ? { sharedWorkspace: true } : {}),
        botId: bot.id,
        signal: new AbortController().signal,
      },
      options,
    );
  };
  return removeBot;
}
