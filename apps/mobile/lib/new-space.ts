// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// SPDX-FileCopyrightText: 2026 Ork contributors

import type { ManagedWorkspaceCreateOptions } from "@orkbot/contracts";
import { createAccountWorkspace } from "./account-servers";
import type { ApiRequestContext, RpcOptions } from "./api";
import {
  captureApiRequestContext,
  currentApiBase,
  rpc,
  selectedSpaceId,
  selectSpace,
  spaceSelectionSeq,
} from "./api";
import { installationRevocationScope } from "./installation-transport";
import { currentSessionGeneration } from "./session";

/** A creation sheet retains its Space across onboarding retries and never follows a new session. */
export function newSpaceCreation() {
  const apiBase = currentApiBase();
  const generation = currentSessionGeneration();
  const sourceSpaceId = selectedSpaceId();
  const selection = spaceSelectionSeq();
  let context: ApiRequestContext | undefined;
  let createdSpaceId: string | undefined;
  let operation: { fingerprint: string; id: string } | undefined;

  return async (
    name: string,
    isActive: () => boolean,
    createOptions?: ManagedWorkspaceCreateOptions,
  ): Promise<"ready" | "directory" | "selection_failed" | "stale"> => {
    const sameSession = () =>
      isActive() && apiBase === currentApiBase() && generation === currentSessionGeneration();
    const current = () =>
      sameSession() && sourceSpaceId === selectedSpaceId() && selection === spaceSelectionSeq();
    if (!current()) return "stale";
    try {
      const managed = installationRevocationScope(apiBase);
      if (managed) {
        const scope = JSON.stringify(managed);
        const managedCurrent = () =>
          current() && JSON.stringify(installationRevocationScope(apiBase)) === scope;
        const fingerprint = JSON.stringify([name, createOptions ?? null]);
        if (operation?.fingerprint !== fingerprint) {
          const { randomUUID } = await import("expo-crypto");
          operation = { fingerprint, id: randomUUID() };
        }
        if (!managedCurrent()) return "stale";
        const created =
          createOptions !== undefined
            ? await createAccountWorkspace(
                managed.account,
                managed.target,
                name,
                operation.id,
                managedCurrent,
                createOptions,
              )
            : await createAccountWorkspace(
                managed.account,
                managed.target,
                name,
                operation.id,
                managedCurrent,
              );
        if (!managedCurrent()) return "stale";
        if (created) return "directory";
      }
      context ??= await captureApiRequestContext(sourceSpaceId);
      if (!current()) return "stale";
      if (!createdSpaceId) {
        const space = await rpc("spaces/create", { name }, { requestContext: context });
        createdSpaceId = space.id;
      }
      if (!current()) return "stale";
      // Keep the creation's bearer and server while addressing its new Space explicitly.
      const options: RpcOptions = {
        requestContext: {
          ...context,
          headers: { ...context.headers, "x-orkbot-space-id": createdSpaceId },
        },
        skipSpaceAuthRecovery: true,
      };
      await rpc("onboarding/ensureFirstBot", undefined, options);
      if (!current()) return "stale";
      const selected = await selectSpace(createdSpaceId).catch(() => false);
      if (!sameSession() || spaceSelectionSeq() !== selection + 1) return "stale";
      if (!selected) return sourceSpaceId === selectedSpaceId() ? "selection_failed" : "stale";
      return createdSpaceId === selectedSpaceId() ? "ready" : "stale";
    } catch (error) {
      if (!current()) return "stale";
      throw error;
    }
  };
}
