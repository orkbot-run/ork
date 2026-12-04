// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache-2.0 behavior is preserved. Personal Ork changes follow LICENSE.md.

import type { Actor, SpaceNavigation } from "@orkbot/contracts";
import type { createGroupRepos, createRepos, PrismaClient } from "@orkbot/db";
import {
  CannotDeleteDefaultSpaceError,
  CannotDeleteLastSpaceError,
  CannotDeleteSpaceAsNonOwnerError,
  CannotRenameSpaceAsNonOwnerError,
  canCreateSpace,
  createExternalConversationRepos,
  createSpaceForMember,
  InvalidSpaceNameError,
  IsolationError,
  recordAuditEvent,
  renameSpaceForMember,
  runAsSystem,
  runAsTenant,
  SPACE_DELETION_CLAIM_TIMEOUT_MS,
  SpaceDeletionInProgressError,
  SpaceLimitError,
  SpaceNotFoundError,
  setSpaceSettingOverride,
  spaceSettingOverrides,
  WorkspaceCreationForbiddenError,
  workspaceAdmissionBinding,
  workspaceNavigationFilter,
} from "@orkbot/db";
import { ORPCError } from "@orpc/server";
import { otherSpaceOfBot } from "#modules/bots/bot-space";
import type { RouterDeps } from "#modules/platform/router";
import type { RouterContext } from "#modules/platform/routes/context";
import { loadMeDto } from "#modules/platform/routes/shared";
import { listRoutinesDto } from "#modules/routines/routines";
import { resolveThreadTarget, threadSnapshot } from "#modules/threads/thread-target";
import { deleteSpaceWithContent } from "../space-deletion.js";

/**
 * Runs `fn` scoped to another of the actor's Spaces. Membership is checked first,
 * so a client-supplied Space id never opens that Space's rows on its own.
 */
async function asMemberOf<T>(
  prisma: PrismaClient,
  actor: Actor,
  spaceId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const member = await prisma.spaceMember.findFirst({
    where: {
      spaceId,
      userId: actor.userId,
      ...(spaceId !== actor.spaceId
        ? { space: await workspaceNavigationFilter(prisma, actor) }
        : {}),
    },
    select: { id: true },
  });
  if (!member) throw new ORPCError("NOT_FOUND", { message: new SpaceNotFoundError().message });
  return runAsTenant({ spaceId, userId: actor.userId }, fn);
}

export function spacesRoutes(ctx: RouterContext) {
  const { deps, repos, groupRepos, authed } = ctx;
  return {
    spaceSettings: {
      overrides: authed.spaceSettings.overrides.handler(({ context }) =>
        spaceSettingOverrides(deps.prisma, context.actor),
      ),
      setOverride: authed.spaceSettings.setOverride.handler(({ context, input }) =>
        setSpaceSettingOverride(deps.prisma, context.actor, input.setting, input.enabled),
      ),
    },
    spaces: {
      list: authed.spaces.list.handler(async ({ context }) =>
        spaceNavigationDto(deps, context.actor, repos, groupRepos, context.sessionId),
      ),
      accessStatus: authed.spaces.accessStatus.handler(({ context, input }) => {
        if (!context.sessionId || !deps.workspaceAuthority?.spaceAccessStatus) return "unknown";
        return deps.workspaceAuthority.spaceAccessStatus(
          context.sessionId,
          context.actor.userId,
          input.spaceId,
        );
      }),
      // Seeds a Space whose id does not exist yet; the member limit is checked inside.
      create: authed.spaces.create.handler(({ context, input }) =>
        runAsSystem("create a Space for its member", async () => {
          let space: { id: string; name: string };
          try {
            space = await createSpaceForMember(deps.prisma, {
              currentSpaceId: context.actor.spaceId,
              userId: context.actor.userId,
              name: input.name,
            });
          } catch (error) {
            if (error instanceof WorkspaceCreationForbiddenError)
              throw new ORPCError("FORBIDDEN", { message: error.message });
            if (error instanceof SpaceLimitError || error instanceof InvalidSpaceNameError) {
              throw new ORPCError("BAD_REQUEST", { message: error.message });
            }
            if (error instanceof SpaceDeletionInProgressError) {
              throw new ORPCError("CONFLICT", { message: error.message });
            }
            throw error;
          }
          await recordAuditEvent({
            action: "space.created",
            actor: { type: "user", id: context.actor.userId },
            spaceId: space.id,
            target: { type: "space", id: space.id, label: space.name },
          });
          return {
            id: space.id,
            name: space.name,
            isDefault: false,
            hasContent: false,
            canRename: true,
            canDelete: true,
            botCount: 0,
            bots: [],
            groups: [],
            externalConversations: [],
            botSections: [],
          };
        }),
      ),
      // Renames another of the member's Spaces; membership is checked inside.
      rename: authed.spaces.rename.handler(({ context, input }) =>
        asMemberOf(deps.prisma, context.actor, input.spaceId, async () => {
          try {
            const renamed = await renameSpaceForMember(deps.prisma, {
              currentSpaceId: context.actor.spaceId,
              userId: context.actor.userId,
              spaceId: input.spaceId,
              name: input.name,
            });
            await recordAuditEvent({
              action: "space.renamed",
              actor: { type: "user", id: context.actor.userId },
              spaceId: renamed.id,
              target: { type: "space", id: renamed.id, label: renamed.name },
            });
            return renamed;
          } catch (error) {
            if (error instanceof SpaceNotFoundError) {
              throw new ORPCError("NOT_FOUND", { message: error.message });
            }
            if (error instanceof CannotRenameSpaceAsNonOwnerError) {
              throw new ORPCError("FORBIDDEN", { message: error.message });
            }
            if (error instanceof InvalidSpaceNameError) {
              throw new ORPCError("BAD_REQUEST", { message: error.message });
            }
            if (error instanceof SpaceDeletionInProgressError) {
              throw new ORPCError("CONFLICT", { message: error.message });
            }
            throw error;
          }
        }),
      ),
      // Acts on the Space being deleted, not the current one, so its teardown sees
      // that Space's rows. Ownership is checked inside.
      remove: authed.spaces.remove.handler(({ context, input }) =>
        asMemberOf(deps.prisma, context.actor, input.spaceId, async () => {
          try {
            const space = await deps.prisma.space.findUnique({
              where: { id: input.spaceId },
              select: { organizationId: true, name: true },
            });
            const { activeSpaceId } = await deleteSpaceWithContent(
              deps,
              context.actor,
              input.spaceId,
              context.signal,
            );
            if (space) {
              await recordAuditEvent({
                action: "space.deleted",
                actor: { type: "user", id: context.actor.userId },
                spaceId: input.spaceId,
                organizationId: space.organizationId,
                spaceName: space.name,
                target: { type: "space", id: input.spaceId, label: space.name },
              });
            }
            return { ok: true as const, activeSpaceId };
          } catch (error) {
            if (error instanceof SpaceNotFoundError) {
              throw new ORPCError("NOT_FOUND", { message: error.message });
            }
            if (error instanceof CannotDeleteSpaceAsNonOwnerError) {
              throw new ORPCError("FORBIDDEN", { message: error.message });
            }
            if (error instanceof SpaceDeletionInProgressError) {
              throw new ORPCError("CONFLICT", { message: error.message });
            }
            if (
              error instanceof CannotDeleteDefaultSpaceError ||
              error instanceof CannotDeleteLastSpaceError
            ) {
              throw new ORPCError("BAD_REQUEST", { message: error.message });
            }
            throw error;
          }
        }),
      ),
    },
    bootstrap: authed.bootstrap.handler(async ({ context, input }) => {
      const actor = context.actor;
      const identity = loadMeDto(deps, actor);
      // Only the profile write must precede roster reads; model setup and computer
      // diagnostics can finish while navigation and the selected thread are loaded.
      const navigationReady = identity.profileReady.then(() =>
        spaceNavigationDto(deps, actor, repos, groupRepos, context.sessionId),
      );
      const entryReady = navigationReady.then(async (navigation) => {
        const bots = navigation.current.bots;
        const requested = bots.find((bot) => bot.id === input.botId);
        const active = requested ?? bots[0];
        const [thread, routines, botSpaceId] = await Promise.all([
          active
            ? resolveThreadTarget(deps.prisma, actor, { botId: active.id }).then((target) =>
                threadSnapshot(deps, target),
              )
            : null,
          active ? listRoutinesDto(deps, actor, active.id) : [],
          input.botId && !requested ? otherSpaceOfBot(deps.prisma, actor, input.botId) : undefined,
        ]);
        return { thread, routines, botSpaceId };
      });
      // Attach every branch to the response immediately, including failure paths.
      const [me, navigation, archivedBots, archivedGroups, entry] = await Promise.all([
        identity.me,
        navigationReady,
        repos.listBots(actor, { archived: true }),
        groupRepos.listGroups(actor, { archived: true }),
        entryReady,
      ]);
      const { bots, groups, botSections } = navigation.current;
      const { thread, routines, botSpaceId } = entry;
      return {
        me,
        bots,
        groups,
        botSections,
        archivedBots,
        archivedGroups,
        thread,
        routines,
        spaces: navigation.spaces,
        canCreateSpace: navigation.canCreateSpace,
        ...(botSpaceId ? { botSpaceId } : {}),
      };
    }),
  };
}

function spaceNavigationDto(
  deps: RouterDeps,
  actor: Actor,
  repos: ReturnType<typeof createRepos>,
  groupRepos: ReturnType<typeof createGroupRepos>,
  sessionId?: string,
): Promise<SpaceNavigation> {
  return runAsSystem("space navigation across the member's Spaces", () =>
    memberSpaceNavigation(deps, actor, repos, groupRepos, sessionId),
  );
}

/** Migrated Accounts mappings remain visible by name, with their data loaded only on entry. */
async function legacyWorkspaceEntries(
  deps: RouterDeps,
  actor: Actor,
  listed: string[],
  sessionId?: string,
) {
  const { prisma, workspaceAuthority } = deps;
  if (!sessionId || !workspaceAuthority) return [];
  const binding = await workspaceAdmissionBinding(prisma, actor.spaceId);
  if (!binding) return [];
  const access = await prisma.centralWorkspaceAccess.findUnique({
    where: { workspaceId_userId: { workspaceId: binding.id, userId: actor.userId } },
    select: { centralSubject: true, active: true },
  });
  if (!access?.active) return [];
  const peers = await prisma.centralWorkspaceBinding.findMany({
    where: {
      id: { not: binding.id },
      localOrganizationId: binding.localOrganizationId,
      centralOrganizationId: binding.centralOrganizationId,
      serverId: binding.serverId,
      bindingVersion: binding.bindingVersion,
      state: "ready",
      validUntil: { gt: new Date() },
      accessEntries: {
        some: { userId: actor.userId, centralSubject: access.centralSubject, active: true },
      },
    },
    select: { id: true, spaceId: true },
  });
  const permitted = (
    await Promise.all(
      peers.map(async (peer) =>
        (await workspaceAuthority.session(sessionId, actor.userId, peer.spaceId)) ? peer : null,
      ),
    )
  ).filter((peer) => peer !== null);
  if (!permitted.length) return [];
  const memberships = await prisma.spaceMember.findMany({
    where: {
      userId: actor.userId,
      organizationId: binding.localOrganizationId,
      spaceId: { notIn: listed },
      space: {
        deletingAt: null,
        OR: [
          { id: { in: permitted.map((row) => row.spaceId) } },
          { admissionWorkspaceId: { in: permitted.map((row) => row.id) }, centralBinding: null },
        ],
      },
    },
    select: {
      spaceId: true,
      space: {
        select: { name: true, isDefault: true, centralBinding: { select: { id: true } } },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  return memberships.map(({ spaceId, space }) => ({
    id: spaceId,
    name: space.name,
    isDefault: space.isDefault,
    centralWorkspaceId: space.centralBinding?.id ?? null,
    hasContent: false,
    canRename: false,
    canDelete: false,
    bots: [],
    groups: [],
    botSections: [],
    externalConversations: [],
  }));
}

async function memberSpaceNavigation(
  deps: RouterDeps,
  actor: Actor,
  repos: ReturnType<typeof createRepos>,
  groupRepos: ReturnType<typeof createGroupRepos>,
  sessionId?: string,
): Promise<SpaceNavigation> {
  const [currentSpace, navigationScope, mayCreateSpace] = await Promise.all([
    deps.prisma.space.findUnique({
      where: { id: actor.spaceId },
      select: { organizationId: true },
    }),
    workspaceNavigationFilter(deps.prisma, actor),
    canCreateSpace(deps.prisma, actor),
  ]);
  if (!currentSpace) throw new IsolationError();
  const memberships = await deps.prisma.spaceMember.findMany({
    where: {
      userId: actor.userId,
      organizationId: currentSpace.organizationId,
      space: navigationScope,
    },
    select: {
      spaceId: true,
      role: true,
      space: {
        select: {
          name: true,
          isDefault: true,
          deletingAt: true,
          centralBinding: { select: { id: true } },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  const currentMembership = memberships.find((membership) => membership.spaceId === actor.spaceId);
  if (!currentMembership) throw new IsolationError();
  const spaceIds = memberships.map((membership) => membership.spaceId);
  const inactiveSpaceIds = spaceIds.filter((spaceId) => spaceId !== actor.spaceId);
  const [
    currentBots,
    currentGroups,
    inactiveBots,
    inactiveGroups,
    botSections,
    externalConversations,
    contentBots,
    contentGroups,
    peerSpaces,
  ] = await Promise.all([
    repos.listBots(actor),
    groupRepos.listGroups(actor),
    repos.listSpaceBotsForSpaces(actor, inactiveSpaceIds),
    groupRepos.listSpaceGroupsForSpaces(actor, inactiveSpaceIds),
    repos.listBotSectionsForSpaces(actor, spaceIds),
    createExternalConversationRepos(deps.prisma).listForSpaces(actor, spaceIds),
    // Active-only navigation lists miss archived content in other spaces; count any
    // bot/group in the actor's spaces (including another member's) so a shared
    // non-empty space cannot look empty for onboarding redirects.
    deps.prisma.bot.groupBy({
      by: ["spaceId"],
      where: { spaceId: { in: spaceIds } },
      _count: { _all: true },
    }),
    deps.prisma.chatGroup.findMany({
      where: { spaceId: { in: spaceIds } },
      select: { spaceId: true },
      distinct: ["spaceId"],
    }),
    legacyWorkspaceEntries(deps, actor, spaceIds, sessionId),
  ]);
  const botCounts = new Map(contentBots.map((row) => [row.spaceId, row._count._all]));
  const spacesWithContent = new Set([
    ...contentBots.map((row) => row.spaceId),
    ...contentGroups.map((row) => row.spaceId),
  ]);
  const botsBySpace = partitionBySpace([...currentBots, ...inactiveBots]);
  const groupsBySpace = partitionBySpace([...currentGroups, ...inactiveGroups]);
  const sectionsBySpace = partitionBySpace(botSections);
  const botsFor = (spaceId: string) => botsBySpace.get(spaceId) ?? [];
  const groupsFor = (spaceId: string) => groupsBySpace.get(spaceId) ?? [];
  const sectionsFor = (spaceId: string) => sectionsBySpace.get(spaceId) ?? [];
  const staleClaimBefore = new Date(Date.now() - SPACE_DELETION_CLAIM_TIMEOUT_MS);

  return {
    canCreateSpace: mayCreateSpace,
    current: {
      id: actor.spaceId,
      name: currentMembership.space.name,
      bots: currentBots,
      groups: currentGroups,
      externalConversations: externalConversations.filter(
        (conversation) => conversation.spaceId === actor.spaceId,
      ),
      botSections: sectionsFor(actor.spaceId),
    },
    spaces: [
      ...memberships.map((membership) => {
        const spaceBots = botsFor(membership.spaceId);
        const spaceGroups = groupsFor(membership.spaceId);
        return {
          id: membership.spaceId,
          name: membership.space.name,
          isDefault: membership.space.isDefault,
          centralWorkspaceId: membership.space.centralBinding?.id ?? null,
          hasContent: spacesWithContent.has(membership.spaceId),
          botCount: botCounts.get(membership.spaceId) ?? 0,
          canRename: membership.role === "owner" && membership.space.deletingAt === null,
          canDelete:
            membership.role === "owner" &&
            !membership.space.isDefault &&
            memberships.length > 1 &&
            (membership.space.deletingAt === null ||
              membership.space.deletingAt < staleClaimBefore),
          bots: spaceBots.map((bot) => ({
            id: bot.id,
            parentBotId: bot.parentBotId,
            spaceId: bot.spaceId,
            name: bot.name,
            title: "",
            color: bot.color,
            avatarSet: bot.avatarSet,
            avatarSeed: bot.avatarSeed ?? null,
            notifyOnFinish: bot.notifyOnFinish,
            pinned: bot.pinned,
            sectionId: bot.sectionId,
            unread: bot.unread,
            snoozedUntil: bot.snoozedUntil,
            preview: bot.preview,
            status: bot.status,
            threadStatus: bot.threadStatus,
            liveActivity: bot.liveActivity,
            runErrorId: bot.runErrorId,
            updatedAt: bot.updatedAt,
          })),
          groups: spaceGroups.map((group) => ({
            id: group.id,
            spaceId: group.spaceId,
            name: group.name,
            pinned: group.pinned,
            sectionId: group.sectionId,
            members: group.members,
            preview: group.preview,
            unread: group.unread,
            snoozedUntil: group.snoozedUntil,
            updatedAt: group.updatedAt,
          })),
          externalConversations: externalConversations.filter(
            (conversation) => conversation.spaceId === membership.spaceId,
          ),
          botSections: sectionsFor(membership.spaceId),
        };
      }),
      ...peerSpaces,
    ],
  };
}

function partitionBySpace<T extends { spaceId: string }>(rows: T[]): Map<string, T[]> {
  const partitioned = new Map<string, T[]>();
  for (const row of rows) {
    const spaceRows = partitioned.get(row.spaceId) ?? [];
    spaceRows.push(row);
    partitioned.set(row.spaceId, spaceRows);
  }
  return partitioned;
}
