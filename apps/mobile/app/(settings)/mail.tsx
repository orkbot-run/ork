// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type {
  MailAccount,
  MailAccountTestResult,
  MailMcpEndpointInfo,
  MailSendMode,
} from "@orkbot/contracts";
import * as Clipboard from "expo-clipboard";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { Alert, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LoadFailure } from "../../components/load-failure";
import {
  SettingsGroup,
  SettingsInputRow,
  SettingsLabel,
  SettingsRow,
  SettingsSwitch,
} from "../../components/settings-group";
import { currentApiBase } from "../../lib/api";
import { mobileTokens } from "../../lib/appearance";
import { useI18n } from "../../lib/i18n";
import { native, useThemedStyles } from "../../lib/native";
import { settingsRpc, settingsTarget } from "../../lib/settings-target";
import { useSideInsets } from "../../lib/side-insets";
import { errorText } from "../../lib/user-error";

type MailPresetKey = "custom" | "gmail" | "outlook" | "icloud" | "fastmail";

const MAIL_PRESETS: Record<
  Exclude<MailPresetKey, "custom">,
  {
    imapHost: string;
    imapPort: string;
    imapSecure: boolean;
    smtpHost: string;
    smtpPort: string;
    smtpSecure: boolean;
  }
> = {
  gmail: {
    imapHost: "imap.gmail.com",
    imapPort: "993",
    imapSecure: true,
    smtpHost: "smtp.gmail.com",
    smtpPort: "465",
    smtpSecure: true,
  },
  outlook: {
    imapHost: "outlook.office365.com",
    imapPort: "993",
    imapSecure: true,
    smtpHost: "smtp.office365.com",
    smtpPort: "587",
    smtpSecure: false,
  },
  icloud: {
    imapHost: "imap.mail.me.com",
    imapPort: "993",
    imapSecure: true,
    smtpHost: "smtp.mail.me.com",
    smtpPort: "587",
    smtpSecure: false,
  },
  fastmail: {
    imapHost: "imap.fastmail.com",
    imapPort: "993",
    imapSecure: true,
    smtpHost: "smtp.fastmail.com",
    smtpPort: "465",
    smtpSecure: true,
  },
};

interface MailFormState {
  id: string | null;
  preset: MailPresetKey;
  label: string;
  email: string;
  displayName: string;
  imapHost: string;
  imapPort: string;
  imapSecure: boolean;
  imapUsername: string;
  imapPassword: string;
  hasImapPassword: boolean;
  sendMode: MailSendMode;
  smtpHost: string;
  smtpPort: string;
  smtpSecure: boolean;
  smtpUsername: string;
  smtpPassword: string;
  hasSmtpPassword: boolean;
  relayUrl: string;
  relayApiKey: string;
  hasRelayApiKey: boolean;
  enabled: boolean;
  isDefault: boolean;
}

function emptyFormState(): MailFormState {
  return {
    id: null,
    preset: "custom",
    label: "",
    email: "",
    displayName: "",
    imapHost: "",
    imapPort: "993",
    imapSecure: true,
    imapUsername: "",
    imapPassword: "",
    hasImapPassword: false,
    sendMode: "smtp",
    smtpHost: "",
    smtpPort: "465",
    smtpSecure: true,
    smtpUsername: "",
    smtpPassword: "",
    hasSmtpPassword: false,
    relayUrl: "",
    relayApiKey: "",
    hasRelayApiKey: false,
    enabled: true,
    isDefault: false,
  };
}

function formStateFromAccount(account: MailAccount): MailFormState {
  return {
    id: account.id,
    preset: "custom",
    label: account.label,
    email: account.email,
    displayName: account.displayName,
    imapHost: account.imapHost,
    imapPort: String(account.imapPort),
    imapSecure: account.imapSecure,
    imapUsername: account.imapUsername,
    imapPassword: "",
    hasImapPassword: account.hasImapPassword,
    sendMode: account.sendMode,
    smtpHost: account.smtpHost ?? "",
    smtpPort: account.smtpPort ? String(account.smtpPort) : "465",
    smtpSecure: account.smtpSecure,
    smtpUsername: account.smtpUsername ?? "",
    smtpPassword: "",
    hasSmtpPassword: account.hasSmtpPassword,
    relayUrl: account.relayUrl ?? "",
    relayApiKey: "",
    hasRelayApiKey: account.hasRelayApiKey,
    enabled: account.enabled,
    isDefault: account.isDefault,
  };
}

function parsePort(value: string, fallback: number): number {
  const parsed = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 65535) return fallback;
  return parsed;
}

export default function MailSettingsScreen() {
  const { spaceId } = useLocalSearchParams<{ spaceId?: string }>();
  const target = useMemo(() => settingsTarget(spaceId), [spaceId]);
  const rpc = useMemo(() => settingsRpc(target), [target]);
  const { t } = useI18n();
  const sideInsets = useSideInsets();
  const styles = useThemedStyles(createStyles);

  const [accounts, setAccounts] = useState<MailAccount[] | null>(null);
  const [mcpInfo, setMcpInfo] = useState<MailMcpEndpointInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, MailAccountTestResult>>({});

  const [editing, setEditing] = useState<MailFormState | null>(null);
  const [saving, setSaving] = useState(false);

  const [tokenLabel, setTokenLabel] = useState("");
  const [creatingToken, setCreatingToken] = useState(false);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const reload = useCallback(() => {
    setAttempt((current) => current + 1);
  }, []);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      setLoadError(null);
      void Promise.all([rpc("mail/accounts/list"), rpc("mail/mcp/info")])
        .then(([loadedAccounts, loadedMcp]) => {
          if (!active) return;
          setAccounts(loadedAccounts);
          setMcpInfo(loadedMcp);
          setError(null);
        })
        .catch((err: unknown) => {
          if (!active) return;
          setLoadError(errorText(err, t("Something went wrong. Try again.")));
        });
      return () => {
        active = false;
      };
    }, [attempt, rpc, t]),
  );

  const endpointUrl = `${currentApiBase()}${mcpInfo?.endpointPath ?? "/api/mcp/mail"}`;

  function sendModeLabel(mode: MailSendMode): string {
    if (mode === "http_relay") return t("HTTPS Relay");
    if (mode === "imap_draft") return t("IMAP Drafts");
    return t("SMTP");
  }

  function applyPreset(preset: MailPresetKey) {
    setEditing((prev) => {
      if (!prev) return prev;
      if (preset === "custom") return { ...prev, preset };
      const p = MAIL_PRESETS[preset];
      return {
        ...prev,
        preset,
        imapHost: p.imapHost,
        imapPort: p.imapPort,
        imapSecure: p.imapSecure,
        smtpHost: p.smtpHost,
        smtpPort: p.smtpPort,
        smtpSecure: p.smtpSecure,
      };
    });
  }

  async function handleCopy(key: string, value: string) {
    await Clipboard.setStringAsync(value);
    setCopiedKey(key);
    setTimeout(() => {
      setCopiedKey((current) => (current === key ? null : current));
    }, 2_000);
  }

  async function saveAccount() {
    if (!editing) return;
    setError(null);
    setSaving(true);
    try {
      const imapPort = parsePort(editing.imapPort, 993);
      const smtpHost = editing.sendMode === "smtp" ? editing.smtpHost.trim() || null : null;
      const smtpPort = editing.sendMode === "smtp" ? parsePort(editing.smtpPort, 465) : null;
      const smtpUsername =
        editing.sendMode === "smtp"
          ? editing.smtpUsername.trim() || editing.imapUsername.trim() || null
          : null;
      const relayUrl = editing.sendMode === "http_relay" ? editing.relayUrl.trim() || null : null;

      if (editing.id) {
        await rpc("mail/accounts/update", {
          id: editing.id,
          label: editing.label.trim(),
          email: editing.email.trim(),
          displayName: editing.displayName.trim(),
          imapHost: editing.imapHost.trim(),
          imapPort,
          imapSecure: editing.imapSecure,
          imapUsername: editing.imapUsername.trim(),
          ...(editing.imapPassword ? { imapPassword: editing.imapPassword } : {}),
          sendMode: editing.sendMode,
          smtpHost,
          smtpPort,
          smtpSecure: editing.smtpSecure,
          smtpUsername,
          ...(editing.smtpPassword ? { smtpPassword: editing.smtpPassword } : {}),
          relayUrl,
          ...(editing.relayApiKey.trim() ? { relayApiKey: editing.relayApiKey.trim() } : {}),
          enabled: editing.enabled,
          isDefault: editing.isDefault,
        });
      } else {
        await rpc("mail/accounts/create", {
          label: editing.label.trim(),
          email: editing.email.trim(),
          displayName: editing.displayName.trim(),
          imapHost: editing.imapHost.trim(),
          imapPort,
          imapSecure: editing.imapSecure,
          imapUsername: editing.imapUsername.trim() || editing.email.trim(),
          imapPassword: editing.imapPassword,
          sendMode: editing.sendMode,
          smtpHost,
          smtpPort,
          smtpSecure: editing.smtpSecure,
          smtpUsername,
          ...(editing.smtpPassword ? { smtpPassword: editing.smtpPassword } : {}),
          relayUrl,
          ...(editing.relayApiKey.trim() ? { relayApiKey: editing.relayApiKey.trim() } : {}),
          enabled: editing.enabled,
          isDefault: editing.isDefault,
        });
      }
      setEditing(null);
      reload();
    } catch (err) {
      setError(errorText(err, t("Something went wrong. Try again.")));
    } finally {
      setSaving(false);
    }
  }

  async function testAccount(account: MailAccount) {
    setError(null);
    setBusyId(account.id);
    try {
      const result = await rpc("mail/accounts/test", { id: account.id });
      setTestResults((prev) => ({ ...prev, [account.id]: result }));
      reload();
    } catch (err) {
      setError(errorText(err, t("Something went wrong. Try again.")));
    } finally {
      setBusyId(null);
    }
  }

  async function setDefaultAccount(account: MailAccount) {
    setError(null);
    setBusyId(account.id);
    try {
      await rpc("mail/accounts/update", { id: account.id, isDefault: true });
      reload();
    } catch (err) {
      setError(errorText(err, t("Something went wrong. Try again.")));
    } finally {
      setBusyId(null);
    }
  }

  async function toggleEnabled(account: MailAccount, enabled: boolean) {
    setError(null);
    setBusyId(account.id);
    try {
      await rpc("mail/accounts/update", { id: account.id, enabled });
      reload();
    } catch (err) {
      setError(errorText(err, t("Something went wrong. Try again.")));
    } finally {
      setBusyId(null);
    }
  }

  function confirmRemoveAccount(account: MailAccount) {
    Alert.alert(t("Remove {name}?", { name: account.label }), undefined, [
      { text: t("Cancel"), style: "cancel" },
      {
        text: t("Remove"),
        style: "destructive",
        onPress: () => {
          void (async () => {
            setBusyId(account.id);
            try {
              await rpc("mail/accounts/remove", { id: account.id });
              reload();
            } catch (err) {
              setError(errorText(err, t("Something went wrong. Try again.")));
            } finally {
              setBusyId(null);
            }
          })();
        },
      },
    ]);
  }

  async function createMcpToken() {
    setError(null);
    setCreatingToken(true);
    try {
      const label = tokenLabel.trim() || t("Mail");
      const created = await rpc("mail/mcp/createToken", { label });
      setRevealedToken(created.bearerToken);
      setTokenLabel("");
      reload();
    } catch (err) {
      setError(errorText(err, t("Something went wrong. Try again.")));
    } finally {
      setCreatingToken(false);
    }
  }

  async function revokeMcpToken(id: string) {
    setError(null);
    try {
      await rpc("mail/mcp/revokeToken", { id });
      reload();
    } catch (err) {
      setError(errorText(err, t("Something went wrong. Try again.")));
    }
  }

  if (editing) {
    return (
      <SafeAreaView style={styles.page} edges={["left", "right"]}>
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={[
            styles.scroll,
            {
              paddingLeft: sideInsets.paddingLeft + 16,
              paddingRight: sideInsets.paddingRight + 16,
            },
          ]}
        >
          {error ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          ) : null}

          <SettingsGroup label={t("Provider preset")}>
            {(
              [
                ["gmail", "Gmail"],
                ["outlook", "Outlook"],
                ["icloud", "iCloud"],
                ["fastmail", "Fastmail"],
                ["custom", t("Custom")],
              ] as const
            ).map(([key, title]) => (
              <SettingsRow
                key={key}
                title={title}
                value={editing.preset === key ? t("Default") : undefined}
                onPress={() => applyPreset(key)}
              />
            ))}
          </SettingsGroup>

          <SettingsGroup label={editing.id ? t("Edit account") : t("Add account")}>
            <SettingsInputRow
              value={editing.label}
              placeholder={t("Label")}
              onChangeText={(label) => setEditing((prev) => (prev ? { ...prev, label } : prev))}
            />
            <SettingsInputRow
              value={editing.email}
              placeholder={t("Email")}
              autoCapitalize="none"
              keyboardType="email-address"
              onChangeText={(email) => setEditing((prev) => (prev ? { ...prev, email } : prev))}
            />
            <SettingsInputRow
              value={editing.displayName}
              placeholder={`${t("Display name")} (${t("Optional")})`}
              onChangeText={(displayName) =>
                setEditing((prev) => (prev ? { ...prev, displayName } : prev))
              }
            />
          </SettingsGroup>

          <SettingsGroup label={t("IMAP host")}>
            <SettingsInputRow
              value={editing.imapHost}
              placeholder={t("IMAP host")}
              autoCapitalize="none"
              onChangeText={(imapHost) =>
                setEditing((prev) => (prev ? { ...prev, imapHost } : prev))
              }
            />
            <SettingsInputRow
              value={editing.imapPort}
              placeholder={t("IMAP port")}
              keyboardType="number-pad"
              onChangeText={(imapPort) =>
                setEditing((prev) => (prev ? { ...prev, imapPort } : prev))
              }
            />
            <SettingsSwitch
              label={t("Use TLS for IMAP")}
              value={editing.imapSecure}
              onChange={(imapSecure) =>
                setEditing((prev) => (prev ? { ...prev, imapSecure } : prev))
              }
            />
            <SettingsInputRow
              value={editing.imapUsername}
              placeholder={t("IMAP username")}
              autoCapitalize="none"
              onChangeText={(imapUsername) =>
                setEditing((prev) => (prev ? { ...prev, imapUsername } : prev))
              }
            />
            <SettingsInputRow
              value={editing.imapPassword}
              placeholder={
                editing.id && editing.hasImapPassword
                  ? t("Leave blank to keep saved")
                  : t("IMAP password")
              }
              secureTextEntry
              autoCapitalize="none"
              onChangeText={(imapPassword) =>
                setEditing((prev) => (prev ? { ...prev, imapPassword } : prev))
              }
            />
          </SettingsGroup>

          <SettingsGroup label={t("Outgoing mode")}>
            {(
              [
                ["smtp", t("SMTP")],
                ["http_relay", t("HTTPS Relay")],
                ["imap_draft", t("IMAP Drafts")],
              ] as const
            ).map(([mode, title]) => (
              <SettingsRow
                key={mode}
                title={title}
                value={editing.sendMode === mode ? t("Connected") : undefined}
                onPress={() => setEditing((prev) => (prev ? { ...prev, sendMode: mode } : prev))}
              />
            ))}
          </SettingsGroup>

          {editing.sendMode === "smtp" ? (
            <SettingsGroup label={t("SMTP host")}>
              <SettingsInputRow
                value={editing.smtpHost}
                placeholder={t("SMTP host")}
                autoCapitalize="none"
                onChangeText={(smtpHost) =>
                  setEditing((prev) => (prev ? { ...prev, smtpHost } : prev))
                }
              />
              <SettingsInputRow
                value={editing.smtpPort}
                placeholder={t("SMTP port")}
                keyboardType="number-pad"
                onChangeText={(smtpPort) =>
                  setEditing((prev) => (prev ? { ...prev, smtpPort } : prev))
                }
              />
              <SettingsSwitch
                label={t("Implicit TLS (465)")}
                value={editing.smtpSecure}
                onChange={(smtpSecure) =>
                  setEditing((prev) => (prev ? { ...prev, smtpSecure } : prev))
                }
              />
              <SettingsInputRow
                value={editing.smtpUsername}
                placeholder={`${t("SMTP username")} (${t("Optional")})`}
                autoCapitalize="none"
                onChangeText={(smtpUsername) =>
                  setEditing((prev) => (prev ? { ...prev, smtpUsername } : prev))
                }
              />
              <SettingsInputRow
                value={editing.smtpPassword}
                placeholder={
                  editing.id && editing.hasSmtpPassword
                    ? t("Leave blank to keep saved")
                    : `${t("SMTP password")} (${t("Optional")})`
                }
                secureTextEntry
                autoCapitalize="none"
                onChangeText={(smtpPassword) =>
                  setEditing((prev) => (prev ? { ...prev, smtpPassword } : prev))
                }
              />
            </SettingsGroup>
          ) : null}

          {editing.sendMode === "http_relay" ? (
            <SettingsGroup label={t("HTTPS Relay URL")}>
              <SettingsInputRow
                value={editing.relayUrl}
                placeholder="https://relay.example.com/send"
                autoCapitalize="none"
                keyboardType="url"
                onChangeText={(relayUrl) =>
                  setEditing((prev) => (prev ? { ...prev, relayUrl } : prev))
                }
              />
              <SettingsInputRow
                value={editing.relayApiKey}
                placeholder={
                  editing.id && editing.hasRelayApiKey
                    ? t("Leave blank to keep saved")
                    : t("Relay Bearer key")
                }
                secureTextEntry
                autoCapitalize="none"
                onChangeText={(relayApiKey) =>
                  setEditing((prev) => (prev ? { ...prev, relayApiKey } : prev))
                }
              />
            </SettingsGroup>
          ) : null}

          <SettingsGroup>
            <SettingsSwitch
              label={t("Account enabled")}
              value={editing.enabled}
              onChange={(enabled) => setEditing((prev) => (prev ? { ...prev, enabled } : prev))}
            />
            <SettingsSwitch
              label={t("Default account")}
              value={editing.isDefault}
              onChange={(isDefault) => setEditing((prev) => (prev ? { ...prev, isDefault } : prev))}
            />
          </SettingsGroup>

          <SettingsGroup>
            <SettingsRow
              title={saving ? t("Saving...") : t("Save")}
              tinted
              disabled={saving}
              onPress={() => void saveAccount()}
            />
            <SettingsRow
              title={t("Cancel")}
              disabled={saving}
              onPress={() => {
                setError(null);
                setEditing(null);
              }}
            />
          </SettingsGroup>
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.page} edges={["left", "right"]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.scroll,
          { paddingLeft: sideInsets.paddingLeft + 16, paddingRight: sideInsets.paddingRight + 16 },
        ]}
      >
        {loadError ? <LoadFailure message={loadError} onRetry={reload} /> : null}
        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}

        <SettingsGroup
          footer={t("Configure IMAP/SMTP accounts so bots can read, draft, and send mail.")}
        >
          <SettingsRow
            title={t("Add account")}
            tinted
            onPress={() => {
              setError(null);
              setEditing(emptyFormState());
            }}
          />
        </SettingsGroup>

        {accounts && accounts.length === 0 ? (
          <SettingsGroup label={t("Connected accounts")}>
            <SettingsRow title={t("No mail accounts connected yet.")} dimmed />
          </SettingsGroup>
        ) : null}

        {(accounts ?? []).map((account) => {
          const latestTest = testResults[account.id];
          const busy = busyId === account.id;
          const statusLabel = account.isDefault
            ? t("Default")
            : !account.enabled
              ? t("Disabled")
              : account.lastStatus === "ok"
                ? t("Connected")
                : account.lastStatus === "error"
                  ? t("Error")
                  : sendModeLabel(account.sendMode);
          const testSummary = latestTest
            ? [
                latestTest.imap.ok
                  ? t("IMAP connected ({count} folders).", {
                      count: String(latestTest.imap.folders ?? 0),
                    })
                  : t("IMAP failed: {error}", {
                      error: latestTest.imap.error ?? t("Error"),
                    }),
                latestTest.send.ok
                  ? t("Send check passed.")
                  : t("Send failed: {error}", {
                      error: latestTest.send.error ?? t("Error"),
                    }),
              ].join("\n")
            : (account.lastError ?? undefined);

          return (
            <View key={account.id} style={styles.accountBlock}>
              <SettingsLabel>{account.label}</SettingsLabel>
              <SettingsGroup footer={testSummary}>
                <SettingsRow
                  title={account.email}
                  detail={sendModeLabel(account.sendMode)}
                  value={statusLabel}
                />
                <SettingsSwitch
                  label={t("Account enabled")}
                  value={account.enabled}
                  disabled={busy}
                  onChange={(next) => void toggleEnabled(account, next)}
                />
                <SettingsRow
                  title={busy ? t("Testing...") : t("Test")}
                  tinted
                  disabled={busy}
                  onPress={() => void testAccount(account)}
                />
                <SettingsRow
                  title={t("Edit")}
                  chevron="right"
                  disabled={busy}
                  onPress={() => {
                    setError(null);
                    setEditing(formStateFromAccount(account));
                  }}
                />
                {!account.isDefault ? (
                  <SettingsRow
                    title={t("Set default")}
                    disabled={busy}
                    onPress={() => void setDefaultAccount(account)}
                  />
                ) : null}
                <SettingsRow
                  title={t("Remove")}
                  destructive
                  disabled={busy}
                  onPress={() => confirmRemoveAccount(account)}
                />
              </SettingsGroup>
            </View>
          );
        })}

        <SettingsGroup
          label={t("Built-in Mail MCP server")}
          footer={t("Authenticate external MCP clients with a Bearer token below.")}
        >
          <SettingsRow
            title={t("Endpoint URL")}
            detail={endpointUrl}
            value={copiedKey === "url" ? t("Copied") : t("Copy")}
            tinted={copiedKey !== "url"}
            onPress={() => void handleCopy("url", endpointUrl)}
          />
          <SettingsInputRow
            value={tokenLabel}
            placeholder={t("Token label")}
            onChangeText={setTokenLabel}
          />
          <SettingsRow
            title={t("Create token")}
            tinted
            disabled={creatingToken}
            onPress={() => void createMcpToken()}
          />
        </SettingsGroup>

        {revealedToken ? (
          <SettingsGroup footer={t("Copy this Bearer token now — it will not be shown again.")}>
            <SettingsRow
              title={revealedToken}
              value={copiedKey === "token" ? t("Copied") : t("Copy")}
              tinted={copiedKey !== "token"}
              onPress={() => void handleCopy("token", revealedToken)}
            />
            <SettingsRow title={t("Dismiss")} onPress={() => setRevealedToken(null)} />
          </SettingsGroup>
        ) : null}

        {(mcpInfo?.tokens ?? []).length > 0 ? (
          <SettingsGroup>
            {(mcpInfo?.tokens ?? []).map((token) => (
              <SettingsRow
                key={token.id}
                title={token.label}
                detail={
                  token.lastUsedAt
                    ? t("Last used {date}", {
                        date: new Date(token.lastUsedAt).toLocaleDateString(),
                      })
                    : t("Never used yet")
                }
                value={t("Revoke")}
                destructive
                onPress={() => void revokeMcpToken(token.id)}
              />
            ))}
          </SettingsGroup>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = () =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: native.groupedPage },
    scroll: { paddingVertical: 16, gap: 20 },
    accountBlock: { gap: 6 },
    error: { color: mobileTokens().destructive, fontSize: 14 },
  });
