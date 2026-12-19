// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0

import type { Actor } from "@orkbot/contracts";
import {
  CannotDeleteLastOrganizationError,
  canManageWorkspace,
  createOrganizationForUser,
  firstOrganizationSpace,
  getOrganizationGeneralSettings,
  InvalidSpaceNameError,
  listMemberOrganizations,
  OrganizationLimitError,
  recordAuditEvent,
  renameOrganization,
  runAsSystem,
  SharedOrganizationError,
  SpaceDeletionInProgressError,
  updateOrganizationGeneralSettings,
  workspaceAdmissionBinding,
} from "@orkbot/db";
import { ORPCError } from "@orpc/server";
import type { RouterContext } from "#modules/platform/routes/context";
import { requireWorkspaceAdmin } from "#modules/platform/routes/shared";
import { deleteOrganization } from "../account-deletion.js";

async function canManageOrganizationGeneralSettings(
  ctx: RouterContext,
  actor: Actor,
  organizationId: string,
): Promise<boolean> {
  if (!canManageWorkspace(actor)) return false;
  if (await workspaceAdmissionBinding(ctx.deps.prisma, actor.spaceId)) return true;
  const member = await ctx.deps.prisma.member.findFirst({
    where: { organizationId, userId: actor.userId },
    select: { role: true },
  });
  return Boolean(member && (member.role.includes("owner") || member.role.includes("admin")));
}

async function requireLocalOrganizationManagement(
  ctx: RouterContext,
  spaceId: string,
  organizationId?: string,
) {
  const managed =
    (await workspaceAdmissionBinding(ctx.deps.prisma, spaceId)) ||
    (organizationId &&
      (await ctx.deps.prisma.centralWorkspaceBinding.findFirst({
        where: { localOrganizationId: organizationId },
        select: { id: true },
      })));
  if (managed) throw new ORPCError("FORBIDDEN");
}

export function organizationsRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    organizations: {
      list: authed.organizations.list.handler(({ context }) =>
        runAsSystem("list the organizations a user belongs to", () =>
          listMemberOrganizations(deps.prisma, context.actor),
        ),
      ),
      generalSettings: authed.organizations.generalSettings.handler(({ context }) =>
        runAsSystem("read organization general settings", async () => {
          const settings = await getOrganizationGeneralSettings(deps.prisma, context.actor);
          const canManage = await canManageOrganizationGeneralSettings(
            ctx,
            context.actor,
            settings.organizationId,
          );
          return { ...settings, canManage };
        }),
      ),
      updateGeneralSettings: authed.organizations.updateGeneralSettings.handler(
        ({ context, input }) => {
          requireWorkspaceAdmin(context.actor);
          return runAsSystem("update organization general settings", async () => {
            const current = await getOrganizationGeneralSettings(deps.prisma, context.actor);
            const canManage = await canManageOrganizationGeneralSettings(
              ctx,
              context.actor,
              current.organizationId,
            );
            if (!canManage) {
              throw new ORPCError("FORBIDDEN", {
                message: "Only organization admins can change these settings.",
              });
            }
            const updated = await updateOrganizationGeneralSettings(deps.prisma, {
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              organizationId: input.organizationId,
              defaultChatLanguage: input.defaultChatLanguage,
            });
            await recordAuditEvent({
              action: "organization.settings_updated",
              actor: { type: "user", id: context.actor.userId },
              organizationId: updated.organizationId,
              target: { type: "organization", id: updated.organizationId, label: current.name },
            });
            return updated;
          });
        },
      ),
      create: authed.organizations.create.handler(({ context, input }) =>
        runAsSystem("create an organization for its owner", async () => {
          await requireLocalOrganizationManagement(ctx, context.actor.spaceId);
          let organization: Awaited<ReturnType<typeof createOrganizationForUser>>;
          try {
            organization = await createOrganizationForUser(deps.prisma, {
              userId: context.actor.userId,
              name: input.name,
            });
          } catch (error) {
            if (error instanceof OrganizationLimitError)
              throw new ORPCError("BAD_REQUEST", { message: error.message });
            if (error instanceof InvalidSpaceNameError) throw invalidOrganizationName();
            throw error;
          }
          await recordAuditEvent({
            action: "organization.created",
            actor: { type: "user", id: context.actor.userId },
            organizationId: organization.id,
            target: { type: "organization", id: organization.id, label: organization.name },
          });
          return organization;
        }),
      ),
      rename: authed.organizations.rename.handler(({ context, input }) =>
        runAsSystem("rename an organization for its owner", async () => {
          await requireLocalOrganizationManagement(
            ctx,
            context.actor.spaceId,
            input.organizationId,
          );
          let renamed: { id: string; name: string };
          try {
            renamed = await renameOrganization(deps.prisma, {
              userId: context.actor.userId,
              organizationId: input.organizationId,
              name: input.name,
            });
          } catch (error) {
            if (error instanceof InvalidSpaceNameError) throw invalidOrganizationName();
            throw error;
          }
          await recordAuditEvent({
            action: "organization.renamed",
            actor: { type: "user", id: context.actor.userId },
            organizationId: renamed.id,
            target: { type: "organization", id: renamed.id, label: renamed.name },
          });
          return renamed;
        }),
      ),
      remove: authed.organizations.remove.handler(({ context, input }) =>
        runAsSystem("delete an organization with its content", async () => {
          await requireLocalOrganizationManagement(
            ctx,
            context.actor.spaceId,
            input.organizationId,
          );
          const { userId } = context.actor;
          try {
            await deleteOrganization(deps, userId, input.organizationId);
          } catch (error) {
            if (
              error instanceof CannotDeleteLastOrganizationError ||
              error instanceof SharedOrganizationError
            )
              throw new ORPCError("BAD_REQUEST", { message: error.message });
            if (error instanceof SpaceDeletionInProgressError)
              throw new ORPCError("CONFLICT", { message: error.message });
            throw error;
          }
          return {
            ok: true as const,
            activeSpaceId: await firstOrganizationSpace(deps.prisma, userId),
          };
        }),
      ),
    },
  };
}

function invalidOrganizationName() {
  return new ORPCError("BAD_REQUEST", {
    message: "Organization name must be readable and between 1 and 60 characters",
  });
}
