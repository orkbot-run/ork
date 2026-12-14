// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { randomUUID } from "node:crypto";
import type { SecretStore } from "@orkbot/adapter-kit";
import type { BotSecretDestination } from "@orkbot/contracts";
import {
  BotSecretAuth,
  commandVariableName,
  decodeCardSecret,
  decodeLoginSecret,
} from "@orkbot/contracts";
import type { Prisma, PrismaClient } from "@orkbot/db";
import { runAsSystem, runAsSystemInTransaction, workspaceAdmissionBinding } from "@orkbot/db";
import {
  canReplaceLoginSite,
  itemPreview,
  nextFreeVaultItemSlug,
  normalizeSecretDestination,
  SECRET_ALREADY_SAVED,
  sameSecretDestination,
  validateBotSecretValue,
  vaultItemNameStem,
  vaultItemTitle,
} from "./bot-secrets.js";
import { persistPreparedSecret } from "./secret-persistence.js";
import type { AIActor } from "./server-ai-catalog.js";

const forbidden = (): never => {
  throw new Error("Organization vault access denied");
};

const ADMIN_REQUIRED_FOR_VAULT =
  "Only organization administrators can manage the organization vault";

export async function isOrganizationVaultAdmin(
  prisma: PrismaClient,
  scope: { userId: string; spaceId: string },
): Promise<boolean> {
  if (typeof prisma.installationIdentity?.findUnique !== "function") return false;
  try {
    return await runAsSystem("check organization vault admin status", () =>
      prisma.$transaction(async (tx) => {
        await resolveOrganizationVaultAdmin(tx, scope, ADMIN_REQUIRED_FOR_VAULT, false);
        return true;
      }),
    );
  } catch {
    return false;
  }
}

export const UNGRANTED_ORGANIZATION_COMMAND_VARIABLE_CONFLICT = Symbol(
  "ungranted-organization-command-variable-conflict",
);

export type CommandVariableConflict =
  | string
  | typeof UNGRANTED_ORGANIZATION_COMMAND_VARIABLE_CONFLICT;

export async function findOrganizationCommandVariableConflict(
  prisma: PrismaClient,
  organizationId: string,
  destination: BotSecretDestination,
  spaceId?: string,
): Promise<CommandVariableConflict | undefined> {
  if (destination.auth.type !== "command") return undefined;
  const variable = commandVariableName(destination.name);
  const rows = await runAsSystem("check organization vault command variable collision", () =>
    prisma.organizationVaultCredential.findMany({
      where: { organizationId, name: { not: destination.name } },
      select: { name: true, auth: true },
    }),
  );
  const conflict = rows.find(
    (row) =>
      BotSecretAuth.safeParse(row.auth).data?.type === "command" &&
      commandVariableName(row.name) === variable,
  );
  if (!conflict) return undefined;
  if (spaceId) {
    const granted = await runAsSystem("check organization vault command variable grant", () =>
      prisma.organizationVaultCredential.findFirst({
        where: { organizationId, name: conflict.name, grants: { some: { spaceId } } },
        select: { name: true },
      }),
    );
    if (!granted) return UNGRANTED_ORGANIZATION_COMMAND_VARIABLE_CONFLICT;
  }
  return conflict.name;
}

export async function newOrganizationBotSecretName(
  prisma: PrismaClient,
  scope: { userId: string; spaceId: string },
  stem: string,
): Promise<string> {
  const taken = await runAsSystem("list organization vault item names", () =>
    prisma.$transaction(async (tx) => {
      const admin = await resolveOrganizationVaultAdmin(tx, scope, ADMIN_REQUIRED_FOR_VAULT, false);
      const rows = await tx.organizationVaultCredential.findMany({
        where: { organizationId: admin.organizationId, name: { startsWith: stem } },
        select: { name: true },
      });
      return new Set(rows.map((row) => row.name));
    }),
  );
  return nextFreeVaultItemSlug(stem, taken);
}

export async function relabelOrganizationBotSecret(
  prisma: PrismaClient,
  scope: { userId: string; spaceId: string },
  name: string,
  labels: { title?: string; note?: string },
): Promise<boolean> {
  return runAsSystem("relabel organization vault credential from bot secret", () =>
    prisma.$transaction(async (tx) => {
      const admin = await resolveOrganizationVaultAdmin(tx, scope, ADMIN_REQUIRED_FOR_VAULT, false);
      const row = await tx.organizationVaultCredential.findUnique({
        where: { organizationId_name: { organizationId: admin.organizationId, name } },
        select: { id: true },
      });
      if (!row) return false;
      const grant = await tx.organizationVaultCredentialGrant.findUnique({
        where: { credentialId_spaceId: { credentialId: row.id, spaceId: scope.spaceId } },
        select: { organizationId: true, bindingVersion: true },
      });
      if (
        !grant ||
        grant.organizationId !== admin.organizationId ||
        grant.bindingVersion !== admin.bindingVersion
      ) {
        return false;
      }
      await tx.organizationVaultCredential.update({
        where: { id: row.id },
        data: {
          ...(labels.title !== undefined ? { title: labels.title } : {}),
          ...(labels.note !== undefined ? { note: labels.note } : {}),
        },
      });
      return true;
    }),
  );
}

export async function forgetOrganizationBotSecretGrant(
  prisma: PrismaClient,
  scope: { userId: string; spaceId: string },
  name: string,
): Promise<{ removed: true }> {
  await runAsSystem("revoke organization vault credential grant from workspace", () =>
    prisma.$transaction(async (tx) => {
      const admin = await resolveOrganizationVaultAdmin(tx, scope, ADMIN_REQUIRED_FOR_VAULT, false);
      const row = await tx.organizationVaultCredential.findUnique({
        where: { organizationId_name: { organizationId: admin.organizationId, name } },
        select: { id: true },
      });
      if (!row) return;
      await tx.organizationVaultCredentialGrant.deleteMany({
        where: {
          credentialId: row.id,
          spaceId: scope.spaceId,
          organizationId: admin.organizationId,
        },
      });
      const remaining = await tx.organizationVaultCredentialGrant.count({
        where: {
          spaceId: scope.spaceId,
          organizationId: admin.organizationId,
          bindingVersion: admin.bindingVersion,
        },
      });
      if (!remaining) {
        await tx.organizationVaultGrant.deleteMany({
          where: { spaceId: scope.spaceId, organizationId: admin.organizationId },
        });
      }
    }),
  );
  return { removed: true };
}

async function resolveOrganizationVaultAdmin(
  tx: Prisma.TransactionClient,
  scope: { userId: string; spaceId: string; membershipVersion?: string },
  denialMessage: string,
  requireExpectedMembershipVersion: boolean,
) {
  const deny = (): never => {
    throw new Error(denialMessage);
  };
  await tx.$queryRaw`SELECT id FROM installation_identity WHERE id = 'local' FOR UPDATE`;
  const binding = await workspaceAdmissionBinding(tx, scope.spaceId);
  if (!binding) return deny();
  await tx.$queryRaw`SELECT id FROM central_workspace_bindings WHERE id = ${binding.id} FOR UPDATE`;
  const current = await tx.centralWorkspaceBinding.findUniqueOrThrow({
    where: { id: binding.id },
  });
  const identity = await tx.installationIdentity.findUnique({ where: { id: "local" } });
  const access = await tx.centralWorkspaceAccess.findUnique({
    where: { workspaceId_userId: { workspaceId: current.id, userId: scope.userId } },
  });
  const administrator =
    access &&
    Array.isArray(current.members) &&
    current.members.some(
      (member) =>
        member &&
        typeof member === "object" &&
        !Array.isArray(member) &&
        member.userId === access.centralSubject &&
        member.accessVersion === access.membershipVersion &&
        member.organizationRole === "admin",
    );
  const membershipMatches = requireExpectedMembershipVersion
    ? Boolean(scope.membershipVersion) && scope.membershipVersion === access?.membershipVersion
    : Boolean(access?.membershipVersion);
  if (
    current.organizationType !== "shared" ||
    current.state !== "ready" ||
    current.validUntil.getTime() <= Date.now() ||
    !access?.active ||
    !membershipMatches ||
    !administrator ||
    !identity ||
    identity.state !== "ready" ||
    identity.serverId !== current.serverId ||
    identity.centralOrganizationId !== current.centralOrganizationId ||
    identity.localOrganizationId !== current.localOrganizationId ||
    identity.bindingVersion !== current.bindingVersion
  )
    return deny();
  if (
    current.spaceId !== scope.spaceId &&
    !(await tx.spaceMember.findUnique({
      where: { spaceId_userId: { spaceId: scope.spaceId, userId: scope.userId } },
    }))
  )
    return deny();
  return {
    organizationId: current.localOrganizationId,
    bindingVersion: current.bindingVersion,
    serverId: current.serverId,
  };
}

/**
 * Prepare and persist a credential or card saved via `prepareBotSecret` in a shared organization
 * workspace. Only organization administrators can write to the organization vault, and the saved
 * credential is automatically granted to the workspace where it was saved so the active run can use it.
 */
export async function prepareOrganizationBotSecret(input: {
  prisma: PrismaClient;
  secretStore: SecretStore;
  scope: { userId: string; spaceId: string };
  destination: BotSecretDestination;
  plaintext: string;
  createOnly?: boolean;
  replaces?: string;
  title?: string;
  note?: string;
  defaultTitle?: string;
}) {
  const destination = normalizeSecretDestination(input.destination);
  const plaintext = validateBotSecretValue(destination, input.plaintext);
  const validateRow = (
    row: { id: string; name: string; origin: string; auth: unknown } | null | undefined,
    count: number,
  ) => {
    if (row && input.createOnly) throw new Error(SECRET_ALREADY_SAVED);
    const saved = row && normalizeSecretDestination(row);
    if (
      saved &&
      !sameSecretDestination(saved, destination) &&
      !(row?.id === input.replaces && canReplaceLoginSite(saved, destination))
    )
      throw new Error("Remove the existing credential before changing its destination");
    if (!row && count >= 100) throw new Error("Credential limit reached");
  };
  const previous = await runAsSystem("prepare organization vault credential from bot secret", () =>
    input.prisma.$transaction(async (tx) => {
      const admin = await resolveOrganizationVaultAdmin(
        tx,
        input.scope,
        ADMIN_REQUIRED_FOR_VAULT,
        false,
      );
      const [existing, count] = await Promise.all([
        tx.organizationVaultCredential.findUnique({
          where: {
            organizationId_name: { organizationId: admin.organizationId, name: destination.name },
          },
        }),
        tx.organizationVaultCredential.count({
          where: { organizationId: admin.organizationId },
        }),
      ]);
      validateRow(existing, count);
      return existing;
    }),
  );
  const id = previous?.id ?? randomUUID();
  const stored = await input.secretStore.put(
    plaintext,
    {
      operationId: id,
      traceId: id,
      userId: input.scope.userId,
      spaceId: input.scope.spaceId,
      signal: new AbortController().signal,
    },
    { recordId: id },
  );
  return {
    id,
    ciphertext: stored.ciphertext,
    async store(tx: Prisma.TransactionClient) {
      await runAsSystemInTransaction(
        tx,
        "save organization vault credential from bot secret",
        async () => {
          const admin = await resolveOrganizationVaultAdmin(
            tx,
            input.scope,
            ADMIN_REQUIRED_FOR_VAULT,
            false,
          );
          await tx.$queryRaw`SELECT id FROM organization WHERE id = ${admin.organizationId} FOR UPDATE`;
          const rows = await tx.organizationVaultCredential.findMany({
            where: { organizationId: admin.organizationId },
          });
          const current = rows.find((row) => row.name === destination.name);
          if (current?.id !== previous?.id)
            throw Object.assign(new Error("Credential changed while saving; retry"), {
              code: "P2034",
            });
          validateRow(current, rows.length);
          if (destination.auth.type === "command") {
            const variable = commandVariableName(destination.name);
            const conflict = rows.find(
              (row) =>
                row.name !== destination.name &&
                BotSecretAuth.safeParse(row.auth).data?.type === "command" &&
                commandVariableName(row.name) === variable,
            );
            if (conflict) {
              const granted = await tx.organizationVaultCredential.findFirst({
                where: {
                  organizationId: admin.organizationId,
                  name: conflict.name,
                  grants: { some: { spaceId: input.scope.spaceId } },
                },
                select: { name: true },
              });
              throw new Error(
                granted
                  ? `Invalid credential destination — name: ${conflict.name} is already exported as $${variable}`
                  : `Invalid credential destination — another organization credential is already exported as $${variable}`,
              );
            }
          }
          const space = await tx.space.findUnique({
            where: { id: input.scope.spaceId },
            select: { organizationId: true, deletingAt: true },
          });
          if (!space || space.organizationId !== admin.organizationId || space.deletingAt)
            throw new Error(ADMIN_REQUIRED_FOR_VAULT);
          const titleUpdate =
            input.title !== undefined
              ? { title: input.title }
              : !current?.title && input.defaultTitle
                ? { title: input.defaultTitle }
                : {};
          const labelled = {
            ...titleUpdate,
            ...(input.note !== undefined ? { note: input.note } : {}),
          };
          if (current) {
            await tx.organizationVaultCredential.update({
              where: { id },
              data: { origin: destination.origin, ciphertext: stored.ciphertext, ...labelled },
            });
          } else {
            await tx.organizationVaultCredential.create({
              data: {
                id,
                organizationId: admin.organizationId,
                ...destination,
                ciphertext: stored.ciphertext,
                title: input.title ?? input.defaultTitle ?? "",
                note: input.note ?? "",
              },
            });
          }
          await tx.organizationVaultGrant.upsert({
            where: { spaceId: input.scope.spaceId },
            create: {
              spaceId: input.scope.spaceId,
              organizationId: admin.organizationId,
              bindingVersion: admin.bindingVersion,
            },
            update: {
              organizationId: admin.organizationId,
              bindingVersion: admin.bindingVersion,
            },
          });
          await tx.organizationVaultCredentialGrant.upsert({
            where: { credentialId_spaceId: { credentialId: id, spaceId: input.scope.spaceId } },
            create: {
              credentialId: id,
              spaceId: input.scope.spaceId,
              organizationId: admin.organizationId,
              bindingVersion: admin.bindingVersion,
            },
            update: {
              organizationId: admin.organizationId,
              bindingVersion: admin.bindingVersion,
            },
          });
        },
      );
    },
  };
}

/** Operations run only on the customer's installation; Accounts never receives secret values. */
export class OrganizationVault {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly secrets: SecretStore,
  ) {}

  private administrator(tx: Prisma.TransactionClient, actor: AIActor) {
    return resolveOrganizationVaultAdmin(tx, actor, "Organization vault access denied", true);
  }

  async workspaces(actor: AIActor, name: string) {
    return runAsSystem("list organization vault workspace access", () =>
      this.prisma.$transaction(async (tx) => {
        const admin = await this.administrator(tx, actor);
        const credential = await tx.organizationVaultCredential.findUnique({
          where: { organizationId_name: { organizationId: admin.organizationId, name } },
          select: { id: true },
        });
        if (!credential) return forbidden();
        const spaces = await tx.space.findMany({
          where: { organizationId: admin.organizationId, deletingAt: null },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        });
        const result = [];
        for (const space of spaces) {
          const binding = await workspaceAdmissionBinding(tx, space.id);
          if (
            !binding ||
            binding.serverId !== admin.serverId ||
            binding.bindingVersion !== admin.bindingVersion
          )
            continue;
          const grant = await tx.organizationVaultCredentialGrant.findUnique({
            where: { credentialId_spaceId: { credentialId: credential.id, spaceId: space.id } },
          });
          result.push({
            id: space.id,
            name: space.name,
            state: binding.state,
            granted:
              grant?.organizationId === admin.organizationId &&
              grant.bindingVersion === admin.bindingVersion,
          });
        }
        return result;
      }),
    );
  }

  async setWorkspaceAccess(actor: AIActor, name: string, spaceId: string, allowed: boolean) {
    await runAsSystem("change organization vault workspace access", () =>
      this.prisma.$transaction(async (tx) => {
        const admin = await this.administrator(tx, actor);
        const credential = await tx.organizationVaultCredential.findUnique({
          where: { organizationId_name: { organizationId: admin.organizationId, name } },
          select: { id: true },
        });
        if (!credential) return forbidden();
        const space = await tx.space.findUnique({ where: { id: spaceId } });
        const binding = space && (await workspaceAdmissionBinding(tx, spaceId));
        if (
          !space ||
          space.organizationId !== admin.organizationId ||
          space.deletingAt ||
          !binding ||
          binding.serverId !== admin.serverId ||
          binding.bindingVersion !== admin.bindingVersion ||
          !["ready", "archived"].includes(binding.state)
        )
          return forbidden();
        if (allowed) {
          await tx.organizationVaultGrant.upsert({
            where: { spaceId },
            create: {
              spaceId,
              organizationId: admin.organizationId,
              bindingVersion: admin.bindingVersion,
            },
            update: { organizationId: admin.organizationId, bindingVersion: admin.bindingVersion },
          });
          await tx.organizationVaultCredentialGrant.upsert({
            where: { credentialId_spaceId: { credentialId: credential.id, spaceId } },
            create: {
              credentialId: credential.id,
              spaceId,
              organizationId: admin.organizationId,
              bindingVersion: admin.bindingVersion,
            },
            update: { bindingVersion: admin.bindingVersion },
          });
        } else {
          await tx.organizationVaultCredentialGrant.deleteMany({
            where: { credentialId: credential.id, spaceId, organizationId: admin.organizationId },
          });
          const remaining = await tx.organizationVaultCredentialGrant.count({
            where: {
              spaceId,
              organizationId: admin.organizationId,
              bindingVersion: admin.bindingVersion,
            },
          });
          if (!remaining)
            await tx.organizationVaultGrant.deleteMany({
              where: { spaceId, organizationId: admin.organizationId },
            });
        }
      }),
    );
  }

  async list(actor: AIActor) {
    const rows = await runAsSystem("list organization vault metadata", () =>
      this.prisma.$transaction(async (tx) => {
        const admin = await this.administrator(tx, actor);
        return tx.organizationVaultCredential.findMany({
          where: { organizationId: admin.organizationId },
          select: {
            name: true,
            title: true,
            note: true,
            origin: true,
            auth: true,
            createdAt: true,
            updatedAt: true,
            id: true,
            ciphertext: true,
          },
          orderBy: { name: "asc" },
        });
      }),
    );
    return Promise.all(
      rows.map(async ({ id, ciphertext, ...row }) => {
        const preview = await itemPreview(this.secrets, { id, ciphertext, auth: row.auth });
        return {
          ...row,
          title: vaultItemTitle(row, preview),
          preview,
        };
      }),
    );
  }

  async newName(actor: AIActor, base: string, kind: string): Promise<string> {
    const stem = vaultItemNameStem(base, kind);
    const rows = await runAsSystem("pick a free name in the organization vault", () =>
      this.prisma.$transaction(async (tx) => {
        const admin = await this.administrator(tx, actor);
        return tx.organizationVaultCredential.findMany({
          where: { organizationId: admin.organizationId, name: { startsWith: stem } },
          select: { name: true },
        });
      }),
    );
    return nextFreeVaultItemSlug(stem, new Set(rows.map((row) => row.name)));
  }

  async reveal(actor: AIActor, name: string) {
    const row = await runAsSystem("read an organization vault secret after confirmation", () =>
      this.prisma.$transaction(async (tx) => {
        const admin = await this.administrator(tx, actor);
        return tx.organizationVaultCredential.findUnique({
          where: { organizationId_name: { organizationId: admin.organizationId, name } },
        });
      }),
    );
    if (!row) return null;
    const plaintext = await this.secrets.load(row.ciphertext, row.id);
    await runAsSystem("recheck organization vault authorization before revealing", () =>
      this.prisma.$transaction(async (tx) => {
        const admin = await this.administrator(tx, actor);
        const current = await tx.organizationVaultCredential.findUnique({
          where: { organizationId_name: { organizationId: admin.organizationId, name } },
          select: { id: true, ciphertext: true },
        });
        if (current?.id !== row.id || current.ciphertext !== row.ciphertext) return forbidden();
      }),
    );
    const type = BotSecretAuth.safeParse(row.auth).data?.type;
    if (type === "login") return decodeLoginSecret(plaintext);
    if (type === "card") return { card: decodeCardSecret(plaintext) };
    return { value: plaintext };
  }

  async put(
    actor: AIActor,
    input: {
      destination: BotSecretDestination;
      plaintext: string;
      title?: string;
      note?: string;
      createOnly?: boolean;
    },
  ) {
    const destination = normalizeSecretDestination(input.destination);
    const plaintext = validateBotSecretValue(destination, input.plaintext);
    const previous = await runAsSystem("prepare organization vault credential", () =>
      this.prisma.$transaction(async (tx) => {
        const admin = await this.administrator(tx, actor);
        return tx.organizationVaultCredential.findUnique({
          where: {
            organizationId_name: { organizationId: admin.organizationId, name: destination.name },
          },
        });
      }),
    );
    const id = previous?.id ?? randomUUID();
    const stored = await this.secrets.put(
      plaintext,
      {
        userId: actor.userId,
        spaceId: actor.spaceId,
        operationId: id,
        traceId: id,
        signal: new AbortController().signal,
      },
      { recordId: id },
    );
    await persistPreparedSecret(
      this.prisma,
      this.secrets,
      { id, ciphertext: stored.ciphertext },
      () =>
        runAsSystem("save organization vault credential", () =>
          this.prisma.$transaction(async (tx) => {
            const admin = await this.administrator(tx, actor);
            await tx.$queryRaw`SELECT id FROM organization WHERE id = ${admin.organizationId} FOR UPDATE`;
            const rows = await tx.organizationVaultCredential.findMany({
              where: { organizationId: admin.organizationId },
            });
            const current = rows.find((row) => row.name === destination.name);
            if (current?.id !== previous?.id)
              throw new Error("Credential changed while saving; retry");
            if (current && input.createOnly)
              throw new Error("A credential with this name already exists");
            if (!current && rows.length >= 100) throw new Error("Credential limit reached");
            if (current && !sameSecretDestination(normalizeSecretDestination(current), destination))
              throw new Error("Remove the existing credential before changing its destination");
            if (
              destination.auth.type === "command" &&
              rows.some(
                (row) =>
                  row.name !== destination.name &&
                  BotSecretAuth.safeParse(row.auth).data?.type === "command" &&
                  commandVariableName(row.name) === commandVariableName(destination.name),
              )
            )
              throw new Error("A command variable with this name already exists");
            if (current)
              await tx.organizationVaultCredential.update({
                where: { id },
                data: {
                  ciphertext: stored.ciphertext,
                  ...(input.title !== undefined ? { title: input.title } : {}),
                  ...(input.note !== undefined ? { note: input.note } : {}),
                },
              });
            else
              await tx.organizationVaultCredential.create({
                data: {
                  id,
                  organizationId: admin.organizationId,
                  ...destination,
                  ciphertext: stored.ciphertext,
                  title: input.title ?? "",
                  note: input.note ?? "",
                },
              });
          }),
        ),
    );
  }

  async remove(actor: AIActor, name: string) {
    await runAsSystem("delete organization vault credential", () =>
      this.prisma.$transaction(async (tx) => {
        const admin = await this.administrator(tx, actor);
        await tx.organizationVaultCredential.deleteMany({
          where: { organizationId: admin.organizationId, name },
        });
      }),
    );
  }

  async relabel(
    actor: AIActor,
    input: { destination: BotSecretDestination; title?: string; note?: string },
  ) {
    const destination = normalizeSecretDestination(input.destination);
    await runAsSystem("update organization vault labels", () =>
      this.prisma.$transaction(async (tx) => {
        const admin = await this.administrator(tx, actor);
        const row = await tx.organizationVaultCredential.findUnique({
          where: {
            organizationId_name: { organizationId: admin.organizationId, name: destination.name },
          },
        });
        if (!row || !sameSecretDestination(normalizeSecretDestination(row), destination))
          throw new Error("Credential not found or destination changed");
        await tx.organizationVaultCredential.update({
          where: { id: row.id },
          data: {
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.note !== undefined ? { note: input.note } : {}),
          },
        });
      }),
    );
  }
}
