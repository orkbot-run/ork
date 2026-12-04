// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// Inherited Apache-2.0 UI is preserved. Space onboarding follows LICENSE.md.

import type { ManagedOrganizationPerson, ManagedWorkspaceRole } from "@orkbot/contracts";
import { Stack, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Alert, ScrollView, Text, TextInput, View } from "react-native";
import { NativeActionButton } from "../components/native-action-button";
import { SettingsGroup, SettingsRow } from "../components/settings-group";
import { cancelHeaderOptions } from "../components/sheet-header";
import { organizationPeople } from "../lib/account-servers";
import { currentApiBase } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { installationRevocationScope } from "../lib/installation-transport";
import { native, useMobileTokens } from "../lib/native";
import { newSpaceCreation } from "../lib/new-space";
import { refreshOrganizations } from "../lib/organizations";
import { useSideInsets } from "../lib/side-insets";
import { errorText } from "../lib/user-error";
import { useWorkspacePicker } from "../lib/workspace-picker";

export default function NewSpace() {
  const sideInsets = useSideInsets();
  const { t } = useI18n();
  const tokens = useMobileTokens();
  const router = useRouter();
  const picker = useWorkspacePicker();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [step, setStep] = useState<1 | 2>(1);
  const [people, setPeople] = useState<ManagedOrganizationPerson[] | null>(null);
  const [memberRoles, setMemberRoles] = useState<Record<string, ManagedWorkspaceRole>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createSpace] = useState(newSpaceCreation);
  const creating = useRef(false);
  const active = useRef(true);
  const managed = installationRevocationScope(currentApiBase());
  const managedScopeKey = managed ? JSON.stringify(managed) : null;

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  useEffect(() => {
    if (!managed) {
      setPeople(null);
      return;
    }
    let mounted = true;
    void organizationPeople(managed.account, managed.target, () => active.current && mounted)
      .then((rows) => {
        if (mounted) setPeople(rows);
      })
      .catch(() => {
        if (mounted) setPeople(null);
      });
    return () => {
      mounted = false;
    };
  }, [managedScopeKey]);

  const hasAccessStep = Boolean(managed && people !== null);
  const automaticPeople = (people ?? []).filter(
    (person) => person.role === "admin" || person.role === "manager",
  );
  const assignablePeople = (people ?? []).filter(
    (person) => person.role !== "admin" && person.role !== "manager",
  );

  function chooseMemberRole(person: ManagedOrganizationPerson) {
    Alert.alert(person.name, t("Choose workspace access"), [
      {
        text: t("Member"),
        onPress: () => setMemberRoles((current) => ({ ...current, [person.id]: "member" })),
      },
      {
        text: t("Admin"),
        onPress: () => setMemberRoles((current) => ({ ...current, [person.id]: "admin" })),
      },
      ...(memberRoles[person.id]
        ? [
            {
              text: t("Remove access"),
              style: "destructive" as const,
              onPress: () =>
                setMemberRoles((current) => {
                  const next = { ...current };
                  delete next[person.id];
                  return next;
                }),
            },
          ]
        : []),
      { text: t("Cancel"), style: "cancel" },
    ]);
  }

  async function create() {
    const trimmed = name.trim();
    if (!trimmed || creating.current) return;
    creating.current = true;
    setPending(true);
    setError(null);
    const members = Object.entries(memberRoles).map(([userId, role]) => ({ userId, role }));
    const options = managed
      ? {
          description: description.trim() || null,
          ...(members.length ? { members } : {}),
        }
      : undefined;
    try {
      const result = await createSpace(trimmed, () => active.current, options);
      if (result === "stale") return;
      if (result === "directory") {
        router.dismissAll();
        router.replace("/");
        picker?.open();
        return;
      }
      void refreshOrganizations();
      if (result === "selection_failed") {
        Alert.alert(t("Space created"), t("It could not be opened. Try again from the sidebar."));
        router.dismissAll();
        router.replace("/");
        return;
      }
      router.dismissAll();
      router.replace("/");
    } catch (reason) {
      if (!active.current) return;
      setError(errorText(reason, t("Could not create space")));
      creating.current = false;
      setPending(false);
    }
  }

  return (
    <>
      <Stack.Screen options={cancelHeaderOptions(t("Cancel"), () => router.back())} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        style={[{ flex: 1, backgroundColor: tokens.background }, sideInsets]}
        contentContainerStyle={{ padding: 24, gap: 16 }}
        keyboardShouldPersistTaps="handled"
      >
        {step === 1 ? (
          <>
            <View>
              <Text style={{ color: tokens.mutedForeground, fontSize: 14 }}>{t("Name")}</Text>
              <TextInput
                autoFocus
                value={name}
                maxLength={60}
                onChangeText={setName}
                onSubmitEditing={() => {
                  if (!name.trim()) return;
                  if (hasAccessStep) setStep(2);
                  else void create();
                }}
                placeholder={t("Customer support")}
                placeholderTextColor={tokens.mutedForeground}
                returnKeyType={hasAccessStep ? "next" : "done"}
                style={{
                  marginTop: 8,
                  backgroundColor: native.fill,
                  borderRadius: 11,
                  padding: 14,
                  color: tokens.foreground,
                  fontSize: 16,
                }}
              />
            </View>
            {managed ? (
              <View>
                <Text style={{ color: tokens.mutedForeground, fontSize: 14 }}>
                  {t("Description")}
                </Text>
                <TextInput
                  multiline
                  value={description}
                  maxLength={500}
                  onChangeText={setDescription}
                  placeholder={t("What will your team use this workspace for?")}
                  placeholderTextColor={tokens.mutedForeground}
                  textAlignVertical="top"
                  style={{
                    marginTop: 8,
                    minHeight: 88,
                    backgroundColor: native.fill,
                    borderRadius: 11,
                    padding: 14,
                    color: tokens.foreground,
                    fontSize: 16,
                  }}
                />
              </View>
            ) : null}
            {error ? <Text style={{ color: tokens.destructive }}>{error}</Text> : null}
            <NativeActionButton
              disabled={!name.trim() || pending}
              label={hasAccessStep ? t("Continue") : pending ? t("Creating…") : t("Create space")}
              onPress={() => {
                if (hasAccessStep) setStep(2);
                else void create();
              }}
              style={{ marginTop: 4 }}
            />
          </>
        ) : (
          <>
            <Text style={{ color: tokens.foreground, fontSize: 18, fontWeight: "600" }}>
              {t("Choose workspace access")}
            </Text>
            <Text style={{ color: tokens.mutedForeground, fontSize: 14 }}>
              {t("Organization admins and managers always have access.")}
            </Text>
            <SettingsGroup>
              {automaticPeople.map((person) => (
                <SettingsRow
                  key={person.id}
                  title={person.name}
                  detail={
                    person.role === "admin" ? t("Organization admin") : t("Organization manager")
                  }
                  value={t("Admin · automatic")}
                />
              ))}
              {assignablePeople.length === 0 ? (
                <SettingsRow title={t("No other organization members to add.")} dimmed />
              ) : (
                assignablePeople.map((person) => {
                  const role = memberRoles[person.id];
                  return (
                    <SettingsRow
                      key={person.id}
                      title={person.name}
                      detail={t("Organization member")}
                      value={
                        role === "admin"
                          ? t("Admin")
                          : role === "member"
                            ? t("Member")
                            : t("No workspace access")
                      }
                      chevron="down"
                      onPress={() => chooseMemberRole(person)}
                    />
                  );
                })
              )}
            </SettingsGroup>
            {error ? <Text style={{ color: tokens.destructive }}>{error}</Text> : null}
            <View style={{ flexDirection: "row", gap: 12 }}>
              <View style={{ flex: 1 }}>
                <NativeActionButton
                  disabled={pending}
                  label={t("Back")}
                  prominence="secondary"
                  onPress={() => setStep(1)}
                />
              </View>
              <View style={{ flex: 1 }}>
                <NativeActionButton
                  disabled={!name.trim() || pending}
                  label={pending ? t("Creating…") : t("Create space")}
                  onPress={() => void create()}
                />
              </View>
            </View>
          </>
        )}
      </ScrollView>
    </>
  );
}
