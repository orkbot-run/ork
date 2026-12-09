// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0

import type { Actor } from "@orkbot/contracts";
import type { PrismaClient } from "@orkbot/db";
import { IsolationError, workspaceOwnerWhere } from "@orkbot/db";

export type BotThreadDeps = {
  prisma: PrismaClient;
};

export async function requireBotThread(deps: BotThreadDeps, actor: Actor, botId: string) {
  const bot = await deps.prisma.bot.findFirst({
    where: { id: botId, ...workspaceOwnerWhere(actor) },
    include: { thread: true },
  });
  if (!bot?.thread) throw new IsolationError();
  return { bot, thread: bot.thread };
}
