// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type {
  ManagedOrganizationWorkspaces,
  ManagedWorkspaceMember,
  ManagedWorkspaceRole,
  ManagedWorkspaceSummary,
} from "@orkbot/contracts";
import { organizationDashboardUrl } from "@orkbot/contracts";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Linking, ScrollView, StyleSheet, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { SettingsGroup, SettingsInputRow, SettingsRow } from "../../components/settings-group";
import {
  archiveAccountWorkspace,
  deleteAccountWorkspace,
  organizationWorkspaces,
  restoreAccountWorkspace,
  setWorkspaceMember,
  updateAccountWorkspace,
  workspaceMembers,
} from "../../lib/account-servers";
import { currentApiBase } from "../../lib/api";
import { mobileTokens } from "../../lib/appearance";
import { useI18n } from "../../lib/i18n";
import { installationRevocationScope } from "../../lib/installation-transport";
import { native, useThemedStyles } from "../../lib/native";
import { openFromSettingsSheet } from "../../lib/settings-sheet";
import { useSideInsets } from "../../lib/side-insets";
import { errorText } from "../../lib/user-error";

export default function OrganizationWorkspacesSettingsScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const sideInsets = useSideInsets();
  const styles = useThemedStyles(createStyles);
  const [directory, setDirectory] = useState<ManagedOrganizationWorkspaces | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [members, setMembers] = useState<ManagedWorkspaceMember[] | null>(null);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<
    null | "members" | "save" | "archive" | "restore" | "delete"
  >(null);
  const activeRef = useRef(true);
  const hasDirectoryRef = useRef(false);

  const scope = installationRevocationScope(currentApiBase());
  const scopeKey = scope ? JSON.stringify(scope) : null;

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
    };
  }, []);

  const loadWorkspaces = useCallback(
    async (silent = false) => {
      const currentScope = installationRevocationScope(currentApiBase());
      if (!currentScope) {
        setDirectory(null);
        setLoading(false);
        return;
      }
      if (!silent && !hasDirectoryRef.current) setLoading(true);
      try {
        const next = await organizationWorkspaces(
          currentScope.account,
          currentScope.target,
          () => activeRef.current,
        );
        if (!activeRef.current) return;
        hasDirectoryRef.current = true;
        setDirectory(next);
        setError(null);
      } catch (reason) {
        if (activeRef.current) setError(errorText(reason, t("Could not load workspaces.")));
      } finally {
        if (activeRef.current) setLoading(false);
      }
    },
    [scopeKey, t],
  );

  useFocusEffect(
    useCallback(() => {
      void loadWorkspaces();
    }, [loadWorkspaces]),
  );

  const hasPendingLifecycle = Boolean(
    directory?.workspaces.some(
      (item) => item.lifecycleStatus === "pending" || item.state === "provisioning",
    ),
  );
  useEffect(() => {
    if (!hasPendingLifecycle) return;
    const timer = setInterval(() => {
      void loadWorkspaces(true);
    }, 5000);
    return () => clearInterval(timer);
  }, [hasPendingLifecycle, loadWorkspaces]);

  const selectedWorkspace =
    selectedId && directory
      ? (directory.workspaces.find((item) => item.id === selectedId) ?? null)
      : null;

  const isOrgAdmin = directory?.organizationRole === "admin";
  const isOrgManager = directory?.organizationRole === "manager";
  const canCreate = Boolean(isOrgAdmin && directory?.organizationType !== "personal");

  const canManageAccess = Boolean(
    selectedWorkspace &&
      selectedWorkspace.serverState === "ready" &&
      (selectedWorkspace.state === "ready" || selectedWorkspace.state === "provisioning") &&
      (isOrgAdmin || selectedWorkspace.role === "admin"),
  );
  const canEdit = Boolean(
    selectedWorkspace &&
      selectedWorkspace.serverState === "ready" &&
      selectedWorkspace.state === "ready" &&
      (isOrgAdmin || isOrgManager || selectedWorkspace.role === "admin"),
  );

  const loadMembers = useCallback(
    async (workspaceId: string) => {
      const currentScope = installationRevocationScope(currentApiBase());
      if (!currentScope) return;
      setMembersLoading(true);
      setMembersError(null);
      try {
        const rows = await workspaceMembers(
          currentScope.account,
          currentScope.target,
          workspaceId,
          () => activeRef.current,
        );
        if (!activeRef.current) return;
        setMembers(rows);
      } catch (reason) {
        if (activeRef.current) {
          setMembersError(errorText(reason, t("Could not load workspace access.")));
        }
      } finally {
        if (activeRef.current) setMembersLoading(false);
      }
    },
    [t],
  );

  useEffect(() => {
    if (!selectedWorkspace) {
      setMembers(null);
      setMembersError(null);
      setActionError(null);
      return;
    }
    setDraftName(selectedWorkspace.name);
    setDraftDescription(selectedWorkspace.description ?? "");
    setDeleteConfirm("");
    setActionError(null);
    if (canManageAccess) {
      void loadMembers(selectedWorkspace.id);
    } else {
      setMembers(null);
      setMembersError(null);
    }
  }, [canManageAccess, loadMembers, selectedWorkspace?.id]);

  function statusLabel(workspace: ManagedWorkspaceSummary): string {
    if (workspace.archivedAt) {
      if (workspace.lifecycleStatus === "pending") {
        return workspace.lifecycleKind === "delete" ? t("Deleting…") : t("Archiving…");
      }
      return t("Archived");
    }
    if (workspace.serverState === "update-required") return t("Update required");
    if (workspace.serverState === "pending") return t("Connecting server");
    if (workspace.state === "provisioning") return t("Preparing workspace");
    if (workspace.state === "ready") return t("Ready");
    return t("Unavailable");
  }

  function lifecycleHint(workspace: ManagedWorkspaceSummary): string | null {
    if (!workspace.archivedAt || workspace.lifecycleStatus !== "pending") return null;
    if (workspace.lifecycleError === "external_memory") {
      return t(
        "Deletion is paused because this workspace uses external memory that cannot yet be erased safely.",
      );
    }
    if (workspace.lifecycleError === "nonpersistent_storage") {
      return t(
        "Archiving is paused because this computer's provider cannot preserve its complete disk when stopped.",
      );
    }
    if (
      workspace.lifecycleError === "cleanup_failed" ||
      workspace.lifecycleError === "archive_failed"
    ) {
      return t("The last attempt failed. The server will retry; check its logs for details.");
    }
    return workspace.lifecycleKind === "delete"
      ? t("Waiting for the server to remove the workspace and its data.")
      : t("Waiting for the server to stop and save the workspace.");
  }

  function roleLabel(workspace: ManagedWorkspaceSummary): string {
    if (workspace.role === "admin") return t("Workspace administrator");
    if (workspace.role === "member") return t("Member");
    if (isOrgAdmin) return t("Organization admin");
    if (isOrgManager) return t("Organization manager");
    return t("No workspace access");
  }

  async function updateMember(
    workspace: ManagedWorkspaceSummary,
    userId: string,
    role: ManagedWorkspaceRole | null,
  ) {
    const currentScope = installationRevocationScope(currentApiBase());
    if (!currentScope || busyAction || !members) return;
    setBusyAction("members");
    setActionError(null);
    try {
      await setWorkspaceMember(
        currentScope.account,
        currentScope.target,
        workspace.id,
        userId,
        role,
        () => activeRef.current,
      );
      if (!activeRef.current) return;
      setMembers(members.map((row) => (row.userId === userId ? { ...row, role } : row)));
      void loadWorkspaces(true);
    } catch (reason) {
      if (activeRef.current) {
        setActionError(errorText(reason, t("Could not update workspace access.")));
      }
    } finally {
      if (activeRef.current) setBusyAction(null);
    }
  }

  function chooseMemberRole(workspace: ManagedWorkspaceSummary, member: ManagedWorkspaceMember) {
    if (busyAction) return;
    Alert.alert(member.name, t("Choose workspace access"), [
      { text: t("Member"), onPress: () => void updateMember(workspace, member.userId, "member") },
      { text: t("Admin"), onPress: () => void updateMember(workspace, member.userId, "admin") },
      ...(member.role
        ? [
            {
              text: t("Remove access"),
              style: "destructive" as const,
              onPress: () => void updateMember(workspace, member.userId, null),
            },
          ]
        : []),
      { text: t("Cancel"), style: "cancel" },
    ]);
  }

  async function saveDetails(workspace: ManagedWorkspaceSummary) {
    const currentScope = installationRevocationScope(currentApiBase());
    const trimmedName = draftName.trim();
    if (!currentScope || !trimmedName || busyAction) return;
    setBusyAction("save");
    setActionError(null);
    try {
      await updateAccountWorkspace(
        currentScope.account,
        currentScope.target,
        workspace.id,
        {
          ...(trimmedName !== workspace.name ? { name: trimmedName } : {}),
          description: draftDescription.trim() || null,
        },
        () => activeRef.current,
      );
      if (!activeRef.current) return;
      await loadWorkspaces(true);
    } catch (reason) {
      if (activeRef.current) {
        setActionError(errorText(reason, t("Could not update workspace.")));
      }
    } finally {
      if (activeRef.current) setBusyAction(null);
    }
  }

  function confirmArchive(workspace: ManagedWorkspaceSummary) {
    const currentScope = installationRevocationScope(currentApiBase());
    if (!currentScope || busyAction) return;
    Alert.alert(
      t("Archive workspace?"),
      t("People will lose access to {name}. Its data will be kept and you can restore it later.", {
        name: workspace.name,
      }),
      [
        { text: t("Cancel"), style: "cancel" },
        {
          text: t("Archive"),
          style: "destructive",
          onPress: () => {
            setBusyAction("archive");
            setActionError(null);
            void archiveAccountWorkspace(
              currentScope.account,
              currentScope.target,
              workspace.id,
              () => activeRef.current,
            )
              .then(() => loadWorkspaces(true))
              .catch((reason) => {
                if (activeRef.current) {
                  setActionError(errorText(reason, t("Could not archive workspace.")));
                }
              })
              .finally(() => {
                if (activeRef.current) setBusyAction(null);
              });
          },
        },
      ],
    );
  }

  async function handleRestore(workspace: ManagedWorkspaceSummary) {
    const currentScope = installationRevocationScope(currentApiBase());
    if (!currentScope || busyAction) return;
    setBusyAction("restore");
    setActionError(null);
    try {
      await restoreAccountWorkspace(
        currentScope.account,
        currentScope.target,
        workspace.id,
        () => activeRef.current,
      );
      if (!activeRef.current) return;
      await loadWorkspaces(true);
    } catch (reason) {
      if (activeRef.current) {
        setActionError(errorText(reason, t("Could not restore workspace.")));
      }
    } finally {
      if (activeRef.current) setBusyAction(null);
    }
  }

  async function handleDelete(workspace: ManagedWorkspaceSummary) {
    const currentScope = installationRevocationScope(currentApiBase());
    if (!currentScope || busyAction || deleteConfirm !== workspace.name) return;
    setBusyAction("delete");
    setActionError(null);
    try {
      await deleteAccountWorkspace(
        currentScope.account,
        currentScope.target,
        workspace.id,
        deleteConfirm,
        () => activeRef.current,
      );
      if (!activeRef.current) return;
      setSelectedId(null);
      await loadWorkspaces(true);
    } catch (reason) {
      if (activeRef.current) {
        setActionError(errorText(reason, t("Could not delete workspace.")));
      }
    } finally {
      if (activeRef.current) setBusyAction(null);
    }
  }

  if (!scope) {
    return (
      <SafeAreaView edges={["bottom"]} style={styles.screen}>
        <ScrollView
          style={sideInsets}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.content}
        >
          <Text style={styles.description}>
            {t(
              "Manage workspaces in the Ork desktop or mobile app, or open Ork Accounts in your browser.",
            )}
          </Text>
          {error ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          ) : null}
          <SettingsGroup>
            <SettingsRow
              title={t("Open Ork Accounts")}
              chevron="right"
              onPress={() => {
                setError(null);
                void Linking.openURL(organizationDashboardUrl()).catch(() =>
                  setError(t("Could not open Ork Accounts. Try again.")),
                );
              }}
            />
          </SettingsGroup>
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (loading && !directory) {
    return (
      <SafeAreaView edges={["bottom"]} style={styles.screen}>
        <ScrollView
          style={sideInsets}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.content}
        >
          <ActivityIndicator color={native.secondaryLabel} />
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (error && !directory) {
    return (
      <SafeAreaView edges={["bottom"]} style={styles.screen}>
        <ScrollView
          style={sideInsets}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.content}
        >
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
          <SettingsGroup>
            <SettingsRow title={t("Retry")} tinted onPress={() => void loadWorkspaces()} />
          </SettingsGroup>
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (!directory) return null;

  if (selectedWorkspace) {
    const lifecyclePending = selectedWorkspace.lifecycleStatus === "pending";
    const canRestore = Boolean(
      isOrgAdmin &&
        selectedWorkspace.serverState === "ready" &&
        !lifecyclePending &&
        selectedWorkspace.lifecycleKind !== "delete" &&
        !["ready", "provisioning"].includes(selectedWorkspace.state),
    );
    const canDelete = Boolean(
      selectedWorkspace.archivedAt &&
        isOrgAdmin &&
        selectedWorkspace.lifecycleKind === "archive" &&
        selectedWorkspace.lifecycleStatus === "complete",
    );
    const hint = lifecycleHint(selectedWorkspace);
    const automaticMembers = (members ?? []).filter(
      (person) => person.organizationRole === "admin" || person.organizationRole === "manager",
    );
    const selectableMembers = (members ?? []).filter(
      (person) => person.organizationRole !== "admin" && person.organizationRole !== "manager",
    );

    return (
      <SafeAreaView edges={["bottom"]} style={styles.screen}>
        <ScrollView
          style={sideInsets}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          <SettingsGroup>
            <SettingsRow title={t("Back to workspaces")} onPress={() => setSelectedId(null)} />
          </SettingsGroup>

          {actionError ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {actionError}
            </Text>
          ) : null}

          <SettingsGroup label={selectedWorkspace.name} footer={hint ?? undefined}>
            <SettingsRow title={t("Server")} value={selectedWorkspace.serverName} />
            <SettingsRow title={t("Status")} value={statusLabel(selectedWorkspace)} />
            <SettingsRow title={t("Role")} value={roleLabel(selectedWorkspace)} />
          </SettingsGroup>

          {canManageAccess ? (
            membersError ? (
              <SettingsGroup label={t("Workspace access")}>
                <SettingsRow
                  title={t("Retry")}
                  detail={membersError}
                  tinted
                  onPress={() => void loadMembers(selectedWorkspace.id)}
                />
              </SettingsGroup>
            ) : membersLoading && !members ? (
              <ActivityIndicator color={native.secondaryLabel} />
            ) : (
              <SettingsGroup
                label={t("Workspace access")}
                footer={t("Organization admins and managers always have access.")}
              >
                {automaticMembers.map((person) => (
                  <SettingsRow
                    key={person.userId}
                    title={person.name}
                    detail={
                      person.organizationRole === "admin"
                        ? t("Organization admin")
                        : t("Organization manager")
                    }
                    value={t("Admin · automatic")}
                  />
                ))}
                {selectableMembers.map((person) => (
                  <SettingsRow
                    key={person.userId}
                    title={person.name}
                    detail={t("Organization member")}
                    value={
                      person.role === "admin"
                        ? t("Admin")
                        : person.role === "member"
                          ? t("Member")
                          : t("No workspace access")
                    }
                    chevron="down"
                    dimmed={Boolean(busyAction)}
                    onPress={() => chooseMemberRole(selectedWorkspace, person)}
                  />
                ))}
              </SettingsGroup>
            )
          ) : null}

          {canEdit ? (
            <SettingsGroup label={t("Workspace settings")}>
              <SettingsInputRow
                value={draftName}
                maxLength={60}
                placeholder={t("Workspace name")}
                onChangeText={setDraftName}
                editable={!busyAction}
              />
              <SettingsInputRow
                value={draftDescription}
                maxLength={500}
                multiline
                placeholder={t("What will your team use this workspace for?")}
                onChangeText={setDraftDescription}
                editable={!busyAction}
              />
              <SettingsRow
                title={busyAction === "save" ? t("Saving…") : t("Save")}
                tinted
                dimmed={Boolean(busyAction) || !draftName.trim()}
                onPress={() => {
                  if (!busyAction && draftName.trim()) void saveDetails(selectedWorkspace);
                }}
              />
            </SettingsGroup>
          ) : null}

          {isOrgAdmin && !selectedWorkspace.archivedAt && canEdit ? (
            <SettingsGroup
              footer={t(
                "People will lose access to this workspace. Its data will be kept and you can restore it later.",
              )}
            >
              <SettingsRow
                title={busyAction === "archive" ? t("Archiving…") : t("Archive workspace")}
                destructive
                dimmed={Boolean(busyAction)}
                onPress={() => {
                  if (!busyAction) confirmArchive(selectedWorkspace);
                }}
              />
            </SettingsGroup>
          ) : null}

          {canRestore ? (
            <SettingsGroup>
              <SettingsRow
                title={busyAction === "restore" ? t("Restoring…") : t("Restore workspace")}
                tinted
                dimmed={Boolean(busyAction)}
                onPress={() => {
                  if (!busyAction) void handleRestore(selectedWorkspace);
                }}
              />
            </SettingsGroup>
          ) : null}

          {canDelete ? (
            <SettingsGroup
              label={t("Delete workspace?")}
              footer={t("Type {name} to confirm", { name: selectedWorkspace.name })}
            >
              <SettingsInputRow
                value={deleteConfirm}
                placeholder={selectedWorkspace.name}
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={setDeleteConfirm}
                editable={!busyAction}
              />
              <SettingsRow
                title={busyAction === "delete" ? t("Deleting…") : t("Delete permanently")}
                destructive
                dimmed={Boolean(busyAction) || deleteConfirm !== selectedWorkspace.name}
                onPress={() => {
                  if (!busyAction && deleteConfirm === selectedWorkspace.name) {
                    void handleDelete(selectedWorkspace);
                  }
                }}
              />
            </SettingsGroup>
          ) : null}
        </ScrollView>
      </SafeAreaView>
    );
  }

  const activeWorkspaces = directory.workspaces.filter((item) => !item.archivedAt);
  const archivedWorkspaces = directory.workspaces.filter((item) => Boolean(item.archivedAt));

  return (
    <SafeAreaView edges={["bottom"]} style={styles.screen}>
      <ScrollView
        style={sideInsets}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
      >
        <Text style={styles.description}>
          {t("Manage workspaces and member permissions across your organization.")}
        </Text>

        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}

        {canCreate ? (
          <SettingsGroup>
            <SettingsRow
              title={t("Create workspace")}
              tinted
              chevron="right"
              onPress={() => openFromSettingsSheet(router, "/new-space")}
            />
          </SettingsGroup>
        ) : null}

        <SettingsGroup label={directory.organizationName}>
          {activeWorkspaces.length === 0 ? (
            <SettingsRow
              title={
                isOrgAdmin && archivedWorkspaces.length > 0
                  ? t("No active workspaces. Archived workspaces can be restored below.")
                  : t("No workspaces yet.")
              }
              dimmed
            />
          ) : (
            activeWorkspaces.map((workspace) => (
              <SettingsRow
                key={workspace.id}
                title={workspace.name}
                detail={
                  workspace.description
                    ? `${workspace.serverName} · ${workspace.description}`
                    : workspace.serverName
                }
                value={statusLabel(workspace)}
                chevron="right"
                onPress={() => setSelectedId(workspace.id)}
              />
            ))
          )}
        </SettingsGroup>

        {isOrgAdmin && archivedWorkspaces.length > 0 ? (
          <SettingsGroup
            label={t("Archived workspaces")}
            footer={t("Archived workspaces keep their data and can be restored.")}
          >
            {archivedWorkspaces.map((workspace) => (
              <SettingsRow
                key={workspace.id}
                title={workspace.name}
                detail={workspace.serverName}
                value={statusLabel(workspace)}
                chevron="right"
                onPress={() => setSelectedId(workspace.id)}
              />
            ))}
          </SettingsGroup>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

function createStyles() {
  const tokens = mobileTokens();
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    content: { padding: 16, gap: 20 },
    description: { color: native.secondaryLabel, fontSize: 14, lineHeight: 20 },
    error: { color: tokens.destructive, fontSize: 14 },
  });
}
