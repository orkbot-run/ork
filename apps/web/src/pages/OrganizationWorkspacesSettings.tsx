// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { Trans, useLingui } from "@lingui/react/macro";
import type {
  ManagedOrganizationPerson,
  ManagedOrganizationWorkspaces,
  ManagedWorkspaceMember,
  ManagedWorkspaceRole,
  ManagedWorkspaceSummary,
  Space,
} from "@orkbot/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  NativeSelect,
  NativeSelectOption,
  Textarea,
} from "@orkbot/ui-web";
import type { ReactNode } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { desktopBridge } from "../lib/desktop";
import { errorText } from "../lib/user-error";

export function WorkspaceAccessPeopleList({
  automatic,
  members,
  busy,
  onRoleChange,
}: {
  automatic: { id: string; name: string; orgRoleLabel: string }[];
  members: {
    id: string;
    name: string;
    role: ManagedWorkspaceRole;
  }[];
  busy: boolean;
  onRoleChange: (userId: string, role: ManagedWorkspaceRole | null) => void;
}) {
  const { t } = useLingui();
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
        <span>
          <Trans>People with access</Trans>
        </span>
        <span>{automatic.length + members.length}</span>
      </div>
      {automatic.length === 0 && members.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <Trans>No people have access yet.</Trans>
        </p>
      ) : (
        <div className="max-h-60 space-y-2 overflow-y-auto">
          {automatic.map((person) => (
            <div
              key={person.id}
              className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{person.name}</p>
                <p className="text-xs text-muted-foreground">{person.orgRoleLabel}</p>
              </div>
              <span className="shrink-0 text-xs text-muted-foreground">
                <Trans>Admin · automatic</Trans>
              </span>
            </div>
          ))}
          {members.map((person) => (
            <div
              key={person.id}
              className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{person.name}</p>
                <p className="text-xs text-muted-foreground">
                  <Trans>Organization member</Trans>
                </p>
              </div>
              <NativeSelect
                aria-label={t`Workspace access for ${person.name}`}
                value={person.role}
                disabled={busy}
                onChange={(event) => {
                  const value = event.target.value;
                  onRoleChange(
                    person.id,
                    value === "none" ? null : (value as ManagedWorkspaceRole),
                  );
                }}
              >
                <NativeSelectOption value="member">{t`Member`}</NativeSelectOption>
                <NativeSelectOption value="admin">{t`Admin`}</NativeSelectOption>
                <NativeSelectOption value="none">{t`Remove access`}</NativeSelectOption>
              </NativeSelect>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function OrganizationWorkspacesSettings({ accountsUrl }: { accountsUrl: string | null }) {
  const { t } = useLingui();
  const accounts = desktopBridge()?.accounts;
  const [directory, setDirectory] = useState<ManagedOrganizationWorkspaces | null>(null);
  const [loading, setLoading] = useState(Boolean(accounts?.organizationWorkspaces));
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [accessTarget, setAccessTarget] = useState<ManagedWorkspaceSummary | null>(null);
  const [editTarget, setEditTarget] = useState<ManagedWorkspaceSummary | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<ManagedWorkspaceSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ManagedWorkspaceSummary | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const hasDirectoryRef = useRef(false);

  const loadWorkspaces = useCallback(
    async (silent = false) => {
      if (!accounts?.organizationWorkspaces) {
        setLoading(false);
        return;
      }
      if (!silent && !hasDirectoryRef.current) setLoading(true);
      try {
        const next = await accounts.organizationWorkspaces();
        hasDirectoryRef.current = Boolean(next);
        setDirectory(next);
        setError(null);
      } catch (reason) {
        setError(errorText(reason, t`Could not load workspaces.`));
      } finally {
        setLoading(false);
      }
    },
    [accounts, t],
  );

  useEffect(() => {
    void loadWorkspaces();
  }, [loadWorkspaces]);

  const hasPendingLifecycle = Boolean(
    directory?.workspaces.some(
      (item) => item.lifecycleStatus === "pending" || item.state === "provisioning",
    ),
  );
  useEffect(() => {
    if (!hasPendingLifecycle) return;
    const timer = window.setInterval(() => {
      void loadWorkspaces(true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [hasPendingLifecycle, loadWorkspaces]);

  if (!accounts?.organizationWorkspaces) {
    return (
      <section data-testid="organization-workspaces" className="space-y-4">
        <p className="text-sm text-muted-foreground">
          <Trans>
            Manage workspaces in the Ork desktop or mobile app, or open Ork Accounts in your
            browser.
          </Trans>
        </p>
        {accountsUrl ? (
          <Button
            variant="outline"
            onClick={() => window.open(accountsUrl, "_blank", "noopener,noreferrer")}
          >
            <Trans>Open Ork Accounts</Trans>
          </Button>
        ) : null}
      </section>
    );
  }

  if (loading && !directory) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <Trans>Loading workspaces…</Trans>
      </p>
    );
  }

  if (error && !directory) {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
        <Button variant="outline" onClick={() => void loadWorkspaces()}>
          <Trans>Retry</Trans>
        </Button>
      </div>
    );
  }

  if (!directory) {
    return (
      <p className="text-sm text-muted-foreground">
        <Trans>Workspaces are unavailable for this account.</Trans>
      </p>
    );
  }

  const activeWorkspaces = directory.workspaces.filter((item) => !item.archivedAt);
  const archivedWorkspaces = directory.workspaces.filter((item) => Boolean(item.archivedAt));
  const isOrgAdmin = directory.organizationRole === "admin";
  const isOrgManager = directory.organizationRole === "manager";
  const canCreate = isOrgAdmin && directory.organizationType !== "personal";

  function statusLabel(workspace: ManagedWorkspaceSummary) {
    if (workspace.archivedAt) {
      if (workspace.lifecycleStatus === "pending") {
        return workspace.lifecycleKind === "delete" ? t`Deleting…` : t`Archiving…`;
      }
      return t`Archived`;
    }
    if (workspace.serverState === "update-required") return t`Update required`;
    if (workspace.serverState === "pending") return t`Connecting server`;
    if (workspace.state === "provisioning") return t`Preparing workspace`;
    if (workspace.state === "ready") return t`Ready`;
    return t`Unavailable`;
  }

  function lifecycleHint(workspace: ManagedWorkspaceSummary) {
    if (!workspace.archivedAt || workspace.lifecycleStatus !== "pending") return null;
    if (workspace.lifecycleError === "external_memory") {
      return t`Deletion is paused because this workspace uses external memory that cannot yet be erased safely.`;
    }
    if (workspace.lifecycleError === "nonpersistent_storage") {
      return t`Archiving is paused because this computer's provider cannot preserve its complete disk when stopped.`;
    }
    if (
      workspace.lifecycleError === "cleanup_failed" ||
      workspace.lifecycleError === "archive_failed"
    ) {
      return t`The last attempt failed. The server will retry; check its logs for details.`;
    }
    return workspace.lifecycleKind === "delete"
      ? t`Waiting for the server to remove the workspace and its data.`
      : t`Waiting for the server to stop and save the workspace.`;
  }

  async function restore(workspace: ManagedWorkspaceSummary) {
    if (!accounts?.restoreWorkspace || restoringId) return;
    setRestoringId(workspace.id);
    setError(null);
    try {
      await accounts.restoreWorkspace(workspace.id);
      await loadWorkspaces(true);
    } catch (reason) {
      setError(errorText(reason, t`Could not restore workspace.`));
    } finally {
      setRestoringId(null);
    }
  }

  function renderCard(workspace: ManagedWorkspaceSummary) {
    const canManageAccess =
      workspace.serverState === "ready" &&
      (workspace.state === "ready" || workspace.state === "provisioning") &&
      (isOrgAdmin || workspace.role === "admin");
    const canEdit =
      workspace.serverState === "ready" &&
      workspace.state === "ready" &&
      (isOrgAdmin || isOrgManager || workspace.role === "admin");
    const lifecyclePending = workspace.lifecycleStatus === "pending";
    const canRestore =
      isOrgAdmin &&
      workspace.serverState === "ready" &&
      !lifecyclePending &&
      workspace.lifecycleKind !== "delete" &&
      !["ready", "provisioning"].includes(workspace.state);
    const canDelete =
      Boolean(workspace.archivedAt) &&
      isOrgAdmin &&
      workspace.lifecycleKind === "archive" &&
      workspace.lifecycleStatus === "complete";
    const message = lifecycleHint(workspace);

    return (
      <article
        key={workspace.id}
        aria-label={workspace.name}
        className="space-y-3 rounded-xl border border-border bg-card p-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="truncate text-base font-medium text-foreground">{workspace.name}</h3>
            <p className="text-xs text-muted-foreground">{workspace.serverName}</p>
          </div>
          <span className="shrink-0 rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground">
            {statusLabel(workspace)}
          </span>
        </div>
        <p className="text-sm text-muted-foreground">
          {workspace.description || t`No description yet.`}
        </p>
        <p className="text-xs text-muted-foreground">
          {workspace.role === "admin"
            ? t`Workspace administrator`
            : workspace.role === "member"
              ? t`Member`
              : isOrgAdmin
                ? t`Organization admin`
                : isOrgManager
                  ? t`Organization manager`
                  : t`No workspace access`}
        </p>
        <div className="flex flex-wrap gap-2">
          {canManageAccess && accounts?.workspaceMembers ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setAccessTarget(workspace)}
            >
              <Trans>Manage access</Trans>
            </Button>
          ) : null}
          {canEdit && accounts?.updateWorkspace ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setEditTarget(workspace)}
            >
              <Trans>Settings</Trans>
            </Button>
          ) : null}
          {canRestore && accounts?.restoreWorkspace ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={restoringId === workspace.id}
              onClick={() => void restore(workspace)}
            >
              {restoringId === workspace.id ? t`Restoring…` : t`Restore`}
            </Button>
          ) : null}
          {canDelete && accounts?.deleteWorkspace ? (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => setDeleteTarget(workspace)}
            >
              <Trans>Delete</Trans>
            </Button>
          ) : null}
        </div>
        {message ? (
          <p role="status" className="text-xs text-muted-foreground">
            {message}
          </p>
        ) : null}
      </article>
    );
  }

  return (
    <section data-testid="organization-workspaces" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-medium text-foreground">{directory.organizationName}</h3>
          <p className="text-sm text-muted-foreground">
            <Trans>Manage workspaces and member permissions across your organization.</Trans>
          </p>
        </div>
        {canCreate && accounts.createWorkspace ? (
          <Button type="button" onClick={() => setCreateOpen(true)}>
            <Trans>Create workspace</Trans>
          </Button>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {activeWorkspaces.length ? (
        <div className="space-y-3">{activeWorkspaces.map(renderCard)}</div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {isOrgAdmin && archivedWorkspaces.length > 0 ? (
            <Trans>No active workspaces. Archived workspaces can be restored below.</Trans>
          ) : (
            <Trans>No workspaces yet.</Trans>
          )}
        </p>
      )}

      {isOrgAdmin && archivedWorkspaces.length > 0 ? (
        <div className="space-y-3 pt-2">
          <div>
            <h4 className="text-sm font-medium text-foreground">
              <Trans>Archived workspaces</Trans> ({archivedWorkspaces.length})
            </h4>
            <p className="text-xs text-muted-foreground">
              <Trans>Archived workspaces keep their data and can be restored.</Trans>
            </p>
          </div>
          <div className="space-y-3">{archivedWorkspaces.map(renderCard)}</div>
        </div>
      ) : null}

      {createOpen ? (
        <CreateManagedWorkspaceDialog
          onClose={() => setCreateOpen(false)}
          onCreated={() => {
            setCreateOpen(false);
            void loadWorkspaces(true);
          }}
        />
      ) : null}

      {accessTarget ? (
        <WorkspaceAccessDialog
          workspace={accessTarget}
          onClose={() => setAccessTarget(null)}
          onUpdated={() => void loadWorkspaces(true)}
        />
      ) : null}

      {editTarget ? (
        <WorkspaceEditDialog
          workspace={editTarget}
          isOrgAdmin={isOrgAdmin}
          onClose={() => setEditTarget(null)}
          onUpdated={() => {
            setEditTarget(null);
            void loadWorkspaces(true);
          }}
          onRequestArchive={() => {
            const target = editTarget;
            setEditTarget(null);
            setArchiveTarget(target);
          }}
          onRequestDelete={() => {
            const target = editTarget;
            setEditTarget(null);
            setDeleteTarget(target);
          }}
        />
      ) : null}

      {archiveTarget ? (
        <ArchiveWorkspaceAlert
          workspace={archiveTarget}
          onCancel={() => setArchiveTarget(null)}
          onConfirm={() => {
            const id = archiveTarget.id;
            setArchiveTarget(null);
            void accounts
              ?.archiveWorkspace?.(id)
              .then(() => loadWorkspaces(true))
              .catch((reason) => setError(errorText(reason, t`Could not archive workspace.`)));
          }}
        />
      ) : null}

      {deleteTarget ? (
        <DeleteManagedWorkspaceDialog
          workspace={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onDeleted={() => {
            setDeleteTarget(null);
            void loadWorkspaces(true);
          }}
        />
      ) : null}
    </section>
  );
}

function CreateManagedWorkspaceDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => void;
}) {
  const { t } = useLingui();
  const accounts = desktopBridge()?.accounts;
  const nameId = useId();
  const descriptionId = useId();
  const [step, setStep] = useState<1 | 2>(1);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [people, setPeople] = useState<ManagedOrganizationPerson[] | null>(null);
  const [peopleError, setPeopleError] = useState<string | null>(null);
  const [peopleAttempt, setPeopleAttempt] = useState(0);
  const [selectedPerson, setSelectedPerson] = useState("");
  const [memberRoles, setMemberRoles] = useState<Record<string, ManagedWorkspaceRole>>({});
  const operationRef = useRef<{ fingerprint: string; id: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (step !== 2 || !accounts?.organizationPeople) return;
    let active = true;
    void accounts
      .organizationPeople()
      .then((rows) => {
        if (!active) return;
        setPeople(rows ?? []);
        setPeopleError(null);
      })
      .catch((reason) => {
        if (active) setPeopleError(errorText(reason, t`Could not load organization people.`));
      });
    return () => {
      active = false;
    };
  }, [accounts, peopleAttempt, step, t]);

  const automatic = (people ?? [])
    .filter((person) => person.role === "admin" || person.role === "manager")
    .map((person) => ({
      id: person.id,
      name: person.name,
      orgRoleLabel: person.role === "admin" ? t`Organization admin` : t`Organization manager`,
    }));
  const added = (people ?? [])
    .filter(
      (person) =>
        person.role !== "admin" && person.role !== "manager" && Boolean(memberRoles[person.id]),
    )
    .map((person) => ({
      id: person.id,
      name: person.name,
      role: memberRoles[person.id]!,
    }));
  const available = (people ?? []).filter(
    (person) => person.role !== "admin" && person.role !== "manager" && !memberRoles[person.id],
  );

  async function submit() {
    const trimmed = name.trim();
    if (!trimmed || saving || !accounts?.createWorkspace) return;
    setSaving(true);
    setError(null);
    const members = Object.entries(memberRoles).map(([userId, role]) => ({ userId, role }));
    const options = {
      description: description.trim() || null,
      ...(members.length ? { members } : {}),
    };
    const fingerprint = JSON.stringify([trimmed, options]);
    if (operationRef.current?.fingerprint !== fingerprint) {
      operationRef.current = { fingerprint, id: crypto.randomUUID() };
    }
    try {
      await accounts.createWorkspace(trimmed, operationRef.current.id, options);
      onCreated();
    } catch (reason) {
      setError(errorText(reason, t`Could not create workspace.`));
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            <Trans>Create workspace</Trans>
          </DialogTitle>
          <DialogDescription>
            {step === 1 ? (
              <Trans>Give your workspace a name and an optional description.</Trans>
            ) : (
              <Trans>
                Choose who can access this workspace. Organization admins and managers always have
                access.
              </Trans>
            )}
          </DialogDescription>
        </DialogHeader>

        {step === 1 ? (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim()) setStep(2);
            }}
          >
            <label htmlFor={nameId} className="block space-y-1.5 text-sm text-foreground">
              <span>
                <Trans>Workspace name</Trans>
              </span>
              <Input
                id={nameId}
                maxLength={60}
                value={name}
                placeholder={t`e.g. Product team`}
                onChange={(event) => setName(event.target.value)}
                disabled={saving}
                required
              />
            </label>
            <label htmlFor={descriptionId} className="block space-y-1.5 text-sm text-foreground">
              <span>
                <Trans>Description</Trans>
              </span>
              <Textarea
                id={descriptionId}
                maxLength={500}
                value={description}
                placeholder={t`What will your team use this workspace for?`}
                onChange={(event) => setDescription(event.target.value)}
                disabled={saving}
              />
            </label>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>
              <Button type="submit" disabled={!name.trim()}>
                <Trans>Continue</Trans>
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div className="space-y-4">
            {peopleError ? (
              <div className="space-y-2">
                <p role="alert" className="text-sm text-destructive">
                  {peopleError}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setPeopleAttempt((attempt) => attempt + 1)}
                >
                  <Trans>Retry</Trans>
                </Button>
              </div>
            ) : people === null ? (
              <p role="status" className="text-sm text-muted-foreground">
                <Trans>Loading organization people…</Trans>
              </p>
            ) : (
              <>
                <div className="flex items-end gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <span className="text-xs text-muted-foreground">
                      <Trans>Add a person</Trans>
                    </span>
                    <NativeSelect
                      aria-label={t`Person to add`}
                      value={selectedPerson}
                      disabled={saving || !available.length}
                      onChange={(event) => setSelectedPerson(event.target.value)}
                      className="w-full"
                    >
                      <NativeSelectOption value="">
                        {available.length ? t`Select a person` : t`No people to add`}
                      </NativeSelectOption>
                      {available.map((person) => (
                        <NativeSelectOption key={person.id} value={person.id}>
                          {person.name}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={saving || !selectedPerson}
                    onClick={() => {
                      if (!selectedPerson) return;
                      setMemberRoles((current) => ({ ...current, [selectedPerson]: "member" }));
                      setSelectedPerson("");
                    }}
                  >
                    <Trans>Add</Trans>
                  </Button>
                </div>
                <WorkspaceAccessPeopleList
                  automatic={automatic}
                  members={added}
                  busy={saving}
                  onRoleChange={(userId, role) =>
                    setMemberRoles((current) => {
                      const next = { ...current };
                      if (role === null) delete next[userId];
                      else next[userId] = role;
                      return next;
                    })
                  }
                />
              </>
            )}
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={saving} onClick={() => setStep(1)}>
                <Trans>Back</Trans>
              </Button>
              <Button type="button" disabled={saving || !name.trim()} onClick={() => void submit()}>
                {saving ? <Trans>Creating…</Trans> : <Trans>Create workspace</Trans>}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ArchiveWorkspaceAlert({
  workspace,
  onCancel,
  onConfirm,
}: {
  workspace: Pick<ManagedWorkspaceSummary, "name">;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useLingui();
  return (
    <AlertDialog open onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <Trans>Archive workspace?</Trans>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <Trans>
              People will lose access to {workspace.name}. Its data will be kept and you can restore
              it later.
            </Trans>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onCancel}>{t`Cancel`}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{t`Archive`}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function WorkspaceAccessSection({
  workspaceId,
  onUpdated,
}: {
  workspaceId: string;
  onUpdated: () => void;
}) {
  const { t } = useLingui();
  const accounts = desktopBridge()?.accounts;
  const [members, setMembers] = useState<ManagedWorkspaceMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!accounts?.workspaceMembers) return;
    let active = true;
    setMembers(null);
    setError(null);
    setSelected("");
    void accounts
      .workspaceMembers(workspaceId)
      .then((rows) => {
        if (!active) return;
        setMembers(rows);
        setError(null);
      })
      .catch((reason) => {
        if (active) setError(errorText(reason, t`Could not load workspace access.`));
      });
    return () => {
      active = false;
    };
  }, [accounts, attempt, t, workspaceId]);

  const automatic = (members ?? [])
    .filter(
      (person) => person.organizationRole === "admin" || person.organizationRole === "manager",
    )
    .map((person) => ({
      id: person.userId,
      name: person.name,
      orgRoleLabel:
        person.organizationRole === "admin" ? t`Organization admin` : t`Organization manager`,
    }));
  const assigned = (members ?? [])
    .filter(
      (person) =>
        person.organizationRole !== "admin" &&
        person.organizationRole !== "manager" &&
        person.role !== null,
    )
    .map((person) => ({
      id: person.userId,
      name: person.name,
      role: person.role!,
    }));
  const available = (members ?? []).filter(
    (person) =>
      person.organizationRole !== "admin" && person.organizationRole !== "manager" && !person.role,
  );

  async function update(userId: string, role: ManagedWorkspaceRole | null) {
    if (!members || busy || !accounts?.setWorkspaceMember) return;
    setBusy(true);
    setError(null);
    try {
      await accounts.setWorkspaceMember(workspaceId, userId, role);
      setMembers(members.map((row) => (row.userId === userId ? { ...row, role } : row)));
      setSelected("");
      onUpdated();
    } catch (reason) {
      setError(errorText(reason, t`Could not update workspace access.`));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {error ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
          {members === null ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setAttempt((count) => count + 1)}
            >
              <Trans>Retry</Trans>
            </Button>
          ) : null}
        </div>
      ) : null}
      {members === null && !error ? (
        <p role="status" className="text-sm text-muted-foreground">
          <Trans>Loading workspace access…</Trans>
        </p>
      ) : null}
      {members ? (
        <div className="space-y-4">
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              <span className="text-xs text-muted-foreground">
                <Trans>Add a person</Trans>
              </span>
              <NativeSelect
                aria-label={t`Person to add`}
                value={selected}
                disabled={busy || !available.length}
                onChange={(event) => setSelected(event.target.value)}
                className="w-full"
              >
                <NativeSelectOption value="">
                  {available.length ? t`Select a person` : t`No people to add`}
                </NativeSelectOption>
                {available.map((person) => (
                  <NativeSelectOption key={person.userId} value={person.userId}>
                    {person.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={busy || !selected}
              onClick={() => {
                if (selected) void update(selected, "member");
              }}
            >
              <Trans>Add</Trans>
            </Button>
          </div>
          <WorkspaceAccessPeopleList
            automatic={automatic}
            members={assigned}
            busy={busy}
            onRoleChange={(userId, role) => void update(userId, role)}
          />
        </div>
      ) : null}
    </>
  );
}

function WorkspaceAccessDialog({
  workspace,
  onClose,
  onUpdated,
}: {
  workspace: ManagedWorkspaceSummary;
  onClose: () => void;
  onUpdated: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>Manage workspace access</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>
              Choose who can access {workspace.name}. Organization admins and managers always have
              access.
            </Trans>
          </DialogDescription>
        </DialogHeader>
        <WorkspaceAccessSection workspaceId={workspace.id} onUpdated={onUpdated} />
      </DialogContent>
    </Dialog>
  );
}

function WorkspaceDetailsForm({
  workspace,
  saving,
  setSaving,
  onUpdated,
  renderSubmit,
}: {
  workspace: ManagedWorkspaceSummary;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onUpdated: () => void;
  renderSubmit: (saving: boolean, valid: boolean) => ReactNode;
}) {
  const { t } = useLingui();
  const accounts = desktopBridge()?.accounts;
  const nameId = useId();
  const descriptionId = useId();
  const [name, setName] = useState(workspace.name);
  const [description, setDescription] = useState(workspace.description ?? "");
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const trimmedName = name.trim();
    if (!trimmedName || saving || !accounts?.updateWorkspace) return;
    setSaving(true);
    setError(null);
    try {
      await accounts.updateWorkspace(workspace.id, {
        ...(trimmedName !== workspace.name ? { name: trimmedName } : {}),
        description: description.trim() || null,
      });
      setSaving(false);
      onUpdated();
    } catch (reason) {
      setError(errorText(reason, t`Could not update workspace.`));
      setSaving(false);
    }
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label htmlFor={nameId} className="block space-y-1.5 text-sm text-foreground">
        <span>
          <Trans>Workspace name</Trans>
        </span>
        <Input
          id={nameId}
          maxLength={60}
          value={name}
          onChange={(event) => setName(event.target.value)}
          disabled={saving}
          required
        />
      </label>
      <label htmlFor={descriptionId} className="block space-y-1.5 text-sm text-foreground">
        <span>
          <Trans>Description</Trans>
        </span>
        <Textarea
          id={descriptionId}
          maxLength={500}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          disabled={saving}
        />
      </label>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {renderSubmit(saving, Boolean(name.trim()))}
    </form>
  );
}

function WorkspaceEditDialog({
  workspace,
  isOrgAdmin,
  onClose,
  onUpdated,
  onRequestArchive,
  onRequestDelete,
}: {
  workspace: ManagedWorkspaceSummary;
  isOrgAdmin: boolean;
  onClose: () => void;
  onUpdated: () => void;
  onRequestArchive: () => void;
  onRequestDelete: () => void;
}) {
  const accounts = desktopBridge()?.accounts;
  const [saving, setSaving] = useState(false);

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>Workspace settings</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>Manage settings for {workspace.name}.</Trans>
          </DialogDescription>
        </DialogHeader>
        <WorkspaceDetailsForm
          key={`${workspace.id}:${workspace.name}:${workspace.description ?? ""}`}
          workspace={workspace}
          saving={saving}
          setSaving={setSaving}
          onUpdated={onUpdated}
          renderSubmit={(isSaving, valid) => (
            <DialogFooter>
              <Button type="button" variant="outline" disabled={isSaving} onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>
              <Button type="submit" disabled={isSaving || !valid}>
                {isSaving ? <Trans>Saving…</Trans> : <Trans>Save</Trans>}
              </Button>
            </DialogFooter>
          )}
        />
        {isOrgAdmin ? (
          <div className="space-y-3 border-t border-border pt-4">
            <div>
              <p className="text-sm font-medium text-foreground">
                <Trans>Manage workspace</Trans>
              </p>
              <p className="text-xs text-muted-foreground">
                <Trans>Archive this workspace or permanently delete its data.</Trans>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {accounts?.archiveWorkspace ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={saving}
                  onClick={onRequestArchive}
                >
                  <Trans>Archive workspace</Trans>
                </Button>
              ) : null}
              {accounts?.deleteWorkspace ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={saving}
                  onClick={onRequestDelete}
                >
                  <Trans>Delete workspace</Trans>
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** Matches a sidebar space to its centrally managed Accounts workspace, if bound. */
export function resolveManagedWorkspaceForSpace(
  directory: ManagedOrganizationWorkspaces,
  space: Pick<Space, "id" | "name" | "centralWorkspaceId">,
  currentSpaceId?: string,
): ManagedWorkspaceSummary | null {
  if (space.centralWorkspaceId !== undefined) {
    if (space.centralWorkspaceId === null) return null;
    return (
      directory.workspaces.find((workspace) => workspace.id === space.centralWorkspaceId) ?? null
    );
  }
  if (currentSpaceId && space.id === currentSpaceId && directory.currentWorkspaceId) {
    const activeMatch = directory.workspaces.find(
      (workspace) => workspace.id === directory.currentWorkspaceId,
    );
    if (activeMatch) return activeMatch;
  }
  const scoped = directory.currentServerId
    ? directory.workspaces.filter(
        (workspace) => !workspace.archivedAt && workspace.serverId === directory.currentServerId,
      )
    : directory.workspaces.filter((workspace) => !workspace.archivedAt);
  const nameMatches = scoped.filter((workspace) => workspace.name === space.name);
  return nameMatches.length === 1 ? nameMatches[0]! : null;
}

/** Unified workspace settings modal opened from a workspace menu or rail context menu. */
export function ManagedWorkspaceSettingsModal({
  space,
  currentSpaceId,
  onClose,
  onChanged,
  onRemoved,
  onOpenSpacePreferences,
}: {
  space: Pick<Space, "id" | "name" | "centralWorkspaceId">;
  currentSpaceId?: string;
  onClose: () => void;
  onChanged: () => void;
  onRemoved: () => void;
  onOpenSpacePreferences: () => void;
}) {
  const { t } = useLingui();
  const accounts = desktopBridge()?.accounts;
  const onOpenSpacePreferencesRef = useRef(onOpenSpacePreferences);
  onOpenSpacePreferencesRef.current = onOpenSpacePreferences;

  const isExplicitlyUnbound = space.centralWorkspaceId === null;
  const [directory, setDirectory] = useState<ManagedOrganizationWorkspaces | null>(null);
  const [loading, setLoading] = useState(
    !isExplicitlyUnbound && Boolean(accounts?.organizationWorkspaces),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const loadDirectory = useCallback(
    async (silent = false) => {
      if (isExplicitlyUnbound || !accounts?.organizationWorkspaces) {
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      try {
        const next = await accounts.organizationWorkspaces();
        setDirectory(next);
        setError(null);
      } catch (reason) {
        setError(errorText(reason, t`Could not load workspaces.`));
      } finally {
        setLoading(false);
      }
    },
    [accounts, isExplicitlyUnbound, t],
  );

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  const workspace = directory
    ? resolveManagedWorkspaceForSpace(directory, space, currentSpaceId)
    : null;

  const fallbackTriggeredRef = useRef(false);
  useEffect(() => {
    if (fallbackTriggeredRef.current) return;
    if (
      isExplicitlyUnbound ||
      !accounts?.organizationWorkspaces ||
      (!loading && !error && !workspace)
    ) {
      fallbackTriggeredRef.current = true;
      onOpenSpacePreferencesRef.current();
    }
  }, [accounts, error, isExplicitlyUnbound, loading, workspace]);

  if (isExplicitlyUnbound || !accounts?.organizationWorkspaces) {
    return null;
  }

  if (loading && !directory) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              <Trans>Workspace settings</Trans>
            </DialogTitle>
            <DialogDescription>
              <Trans>Loading workspaces…</Trans>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onOpenSpacePreferences}>
              <Trans>Space preferences</Trans>
            </Button>
            <Button type="button" variant="outline" onClick={onClose}>
              <Trans>Close</Trans>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  if (error && !directory) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              <Trans>Workspace settings</Trans>
            </DialogTitle>
            <DialogDescription>
              <Trans>Manage settings for {space.name}.</Trans>
            </DialogDescription>
          </DialogHeader>
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => void loadDirectory()}>
              <Trans>Retry</Trans>
            </Button>
            <Button type="button" variant="outline" onClick={onOpenSpacePreferences}>
              <Trans>Space preferences</Trans>
            </Button>
            <Button type="button" variant="outline" onClick={onClose}>
              <Trans>Close</Trans>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  if (!directory || !workspace) {
    return null;
  }

  if (deleteOpen) {
    return (
      <DeleteManagedWorkspaceDialog
        workspace={workspace}
        onClose={() => setDeleteOpen(false)}
        onDeleted={() => {
          setDeleteOpen(false);
          onRemoved();
        }}
      />
    );
  }

  async function archiveCurrent(target: ManagedWorkspaceSummary) {
    if (!accounts?.archiveWorkspace || archiving) return;
    setArchiving(true);
    setLifecycleError(null);
    setArchiveConfirmOpen(false);
    try {
      await accounts.archiveWorkspace(target.id);
      setArchiving(false);
      onRemoved();
    } catch (reason) {
      setLifecycleError(errorText(reason, t`Could not archive workspace.`));
      setArchiving(false);
    }
  }

  if (archiveConfirmOpen) {
    return (
      <ArchiveWorkspaceAlert
        workspace={workspace}
        onCancel={() => setArchiveConfirmOpen(false)}
        onConfirm={() => void archiveCurrent(workspace)}
      />
    );
  }

  async function restoreCurrent(target: ManagedWorkspaceSummary) {
    if (!accounts?.restoreWorkspace || restoring) return;
    setRestoring(true);
    setLifecycleError(null);
    try {
      await accounts.restoreWorkspace(target.id);
      await loadDirectory(true);
      onChanged();
    } catch (reason) {
      setLifecycleError(errorText(reason, t`Could not restore workspace.`));
    } finally {
      setRestoring(false);
    }
  }

  const isOrgAdmin = directory.organizationRole === "admin";
  const isOrgManager = directory.organizationRole === "manager";
  const canEdit =
    Boolean(accounts?.updateWorkspace) &&
    (isOrgAdmin || isOrgManager || workspace.role === "admin");
  const canManageAccess =
    Boolean(accounts?.workspaceMembers && accounts?.setWorkspaceMember) &&
    (isOrgAdmin || isOrgManager || workspace.role === "admin");
  const canArchive = isOrgAdmin && Boolean(accounts?.archiveWorkspace) && !workspace.archivedAt;
  const canRestore =
    isOrgAdmin && Boolean(accounts?.restoreWorkspace) && Boolean(workspace.archivedAt);
  const canDelete = isOrgAdmin && Boolean(accounts?.deleteWorkspace);
  const busy = saving || restoring || archiving;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <Trans>Workspace settings</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>Manage settings for {workspace.name}.</Trans>
          </DialogDescription>
        </DialogHeader>

        {canEdit ? (
          <WorkspaceDetailsForm
            key={`${workspace.id}:${workspace.name}:${workspace.description ?? ""}`}
            workspace={workspace}
            saving={saving}
            setSaving={setSaving}
            onUpdated={() => {
              void loadDirectory(true);
              onChanged();
            }}
            renderSubmit={(isSaving, valid) => (
              <div className="flex justify-end">
                <Button type="submit" disabled={isSaving || busy || !valid}>
                  {isSaving ? <Trans>Saving…</Trans> : <Trans>Save</Trans>}
                </Button>
              </div>
            )}
          />
        ) : (
          <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
            <p className="font-medium text-foreground">{workspace.name}</p>
            {workspace.description ? (
              <p className="text-muted-foreground">{workspace.description}</p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              <Trans>Workspace admins can edit workspace settings and access.</Trans>
            </p>
          </div>
        )}

        {canManageAccess ? (
          <div className="space-y-3 border-t border-border pt-4">
            <div>
              <p className="text-sm font-medium text-foreground">
                <Trans>People</Trans>
              </p>
              <p className="text-xs text-muted-foreground">
                <Trans>Organization admins and managers always have access.</Trans>
              </p>
            </div>
            <WorkspaceAccessSection workspaceId={workspace.id} onUpdated={onChanged} />
          </div>
        ) : null}

        {canArchive || canRestore || canDelete ? (
          <div className="space-y-3 border-t border-border pt-4">
            <div>
              <p className="text-sm font-medium text-foreground">
                <Trans>Manage workspace</Trans>
              </p>
              <p className="text-xs text-muted-foreground">
                <Trans>Archive this workspace or permanently delete its data.</Trans>
              </p>
            </div>
            {lifecycleError ? (
              <p role="alert" className="text-sm text-destructive">
                {lifecycleError}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {canArchive ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => setArchiveConfirmOpen(true)}
                >
                  <Trans>Archive workspace</Trans>
                </Button>
              ) : null}
              {canRestore ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void restoreCurrent(workspace)}
                >
                  {restoring ? t`Restoring…` : t`Restore`}
                </Button>
              ) : null}
              {canDelete ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={busy}
                  onClick={() => setDeleteOpen(true)}
                >
                  <Trans>Delete workspace</Trans>
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onOpenSpacePreferences}>
            <Trans>Space preferences</Trans>
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            <Trans>Close</Trans>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteManagedWorkspaceDialog({
  workspace,
  onClose,
  onDeleted,
}: {
  workspace: ManagedWorkspaceSummary;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { t } = useLingui();
  const accounts = desktopBridge()?.accounts;
  const confirmId = useId();
  const [confirmation, setConfirmation] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    if (confirmation !== workspace.name || deleting || !accounts?.deleteWorkspace) return;
    setDeleting(true);
    setError(null);
    try {
      await accounts.deleteWorkspace(workspace.id, confirmation);
      onDeleted();
    } catch (reason) {
      setError(errorText(reason, t`Could not delete workspace.`));
      setDeleting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !deleting && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>Delete workspace?</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>
              This permanently deletes {workspace.name}, its bots, files, and other data from the
              server. This cannot be undone.
            </Trans>
          </DialogDescription>
        </DialogHeader>
        <label htmlFor={confirmId} className="block space-y-1.5 text-sm text-foreground">
          <span>
            <Trans>Type {workspace.name} to confirm</Trans>
          </span>
          <Input
            id={confirmId}
            autoComplete="off"
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            disabled={deleting}
          />
        </label>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={deleting} onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={deleting || confirmation !== workspace.name}
            onClick={() => void confirm()}
          >
            {deleting ? <Trans>Deleting…</Trans> : <Trans>Delete permanently</Trans>}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
