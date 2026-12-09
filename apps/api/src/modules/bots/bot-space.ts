// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0

import type { Actor } from "@orkbot/contracts";
import type { PrismaClient } from "@orkbot/db";
import { runAsSystem, workspaceNavigationFilter } from "@orkbot/db";

/** The other Space holding one of the caller's own bots, among the Spaces they belong to in any organization. */
export function otherSpaceOfBot(
  prisma: PrismaClient,
  actor: Actor,
  botId: string,
): Promise<string | undefined> {
  return runAsSystem("find which of the caller's Spaces holds their bot", async () => {
    const navigationScope = await workspaceNavigationFilter(prisma, actor);
    const bot = await prisma.bot.findFirst({
      where: {
        id: botId,
        archivedAt: null,
        spaceId: { not: actor.spaceId },
        AND: [
          {
            OR: [
              { userId: actor.userId },
              { space: { centralBinding: { organizationType: "shared" } } },
            ],
          },
        ],
        space: {
          ...navigationScope,
          deletingAt: null,
          memberships: { some: { userId: actor.userId } },
        },
      },
      select: { spaceId: true },
    });
    return bot?.spaceId;
  });
}
