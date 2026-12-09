// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache material is preserved; Ork changes consolidate database error matching.

import type { PrismaClient } from "./client.js";
import { Prisma } from "./client.js";
import { isUniqueViolation } from "./database-errors.js";

export async function resolveNextArtifactVersion(
  prisma: Pick<PrismaClient, "artifact">,
  params: {
    spaceId: string;
    userId: string;
    sharedWorkspace?: boolean;
    botId: string;
    groupId?: string | null;
    name: string;
  },
): Promise<{ rootArtifactId: string | null; version: number }> {
  const previous = await prisma.artifact.findFirst({
    where: {
      spaceId: params.spaceId,
      ...(params.sharedWorkspace ? {} : { userId: params.userId }),
      botId: params.botId,
      groupId: params.groupId ?? null,
      name: { equals: params.name, mode: "insensitive" },
    },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
    select: { id: true, rootArtifactId: true, version: true },
  });
  if (!previous) return { rootArtifactId: null, version: 1 };
  return {
    rootArtifactId: previous.rootArtifactId ?? previous.id,
    version: previous.version + 1,
  };
}

const MAX_VERSION_ALLOCATION_ATTEMPTS = 5;

type ArtifactVersionWrite = {
  rootArtifactId: string | null;
  version: number;
};

/** Join an existing content transaction without committing artifact metadata separately. */
export async function resolveArtifactVersionInTransaction(
  tx: Prisma.TransactionClient,
  params: Parameters<typeof resolveNextArtifactVersion>[1],
): Promise<ArtifactVersionWrite> {
  await tx.$queryRaw(Prisma.sql`
    SELECT pg_advisory_xact_lock(hashtextextended(${artifactVersionLockKey(params)}, 0))::text AS "lock"
  `);
  return resolveNextArtifactVersion(tx, params);
}

// Advisory lock queues same-name publishes; retry a unique family-version clash.
export async function withResolvedArtifactVersion<T>(
  prisma: Pick<PrismaClient, "$transaction">,
  params: {
    spaceId: string;
    userId: string;
    sharedWorkspace?: boolean;
    botId: string;
    groupId?: string | null;
    name: string;
  },
  attempt: (db: Prisma.TransactionClient, version: ArtifactVersionWrite) => Promise<T>,
): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < MAX_VERSION_ALLOCATION_ATTEMPTS; i++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const version = await resolveArtifactVersionInTransaction(tx, params);
        return await attempt(tx, version);
      });
    } catch (error) {
      if (!isArtifactVersionConflict(error)) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

// Same identity as the name lookup, so those publishes share one lock.
function artifactVersionLockKey(params: {
  spaceId: string;
  userId: string;
  sharedWorkspace?: boolean;
  botId: string;
  groupId?: string | null;
  name: string;
}): string {
  return [
    params.spaceId,
    params.sharedWorkspace ? "" : params.userId,
    params.botId,
    params.groupId ?? "",
    params.name.toLowerCase(),
  ].join("\u001f");
}

function isArtifactVersionConflict(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && isUniqueViolation(error);
}
