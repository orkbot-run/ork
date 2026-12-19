// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { useLingui } from "@lingui/react/macro";
import type {
  IntegrationPermissionMode,
  MailAccount,
  MailAccountScope,
  MailAccountTestResult,
  MailSendMode,
} from "@orkbot/contracts";
import { MAIL_ACCOUNT_TOOLS } from "@orkbot/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  NativeSelect,
  NativeSelectOption,
  Switch,
} from "@orkbot/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, CopyIcon, MailIcon, PlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AccountPermissionsControl } from "../components/integrations/account-permissions";
import type { AgentAccess } from "../components/integrations/agent-access";
import { AgentAccessControl } from "../components/integrations/agent-access";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import { useSpaceQueries } from "../lib/query";
import { captureRpcContext } from "../lib/rpc";
import { useBoundSpaceId, useSpaceRpc } from "../lib/space-rpc";

type MailPresetKey = "custom" | "gmail" | "outlook" | "icloud" | "fastmail";

interface MailPresetConfig {
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
}

const MAIL_PRESETS: Record<Exclude<MailPresetKey, "custom">, MailPresetConfig> = {
  gmail: {
    imapHost: "imap.gmail.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpSecure: true,
  },
  outlook: {
    imapHost: "outlook.office365.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.office365.com",
    smtpPort: 587,
    smtpSecure: false,
  },
  icloud: {
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    smtpSecure: false,
  },
  fastmail: {
    imapHost: "imap.fastmail.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.fastmail.com",
    smtpPort: 465,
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

export function MailSettingsPanel({
  scope = "personal",
  readOnly = false,
}: {
  scope?: MailAccountScope;
  readOnly?: boolean;
} = {}) {
  const { t } = useLingui();
  const boundSpace = useBoundSpaceId();
  const boundClient = useSpaceRpc();
  const owner = useMemo(
    () => captureRpcContext(boundSpace ?? undefined),
    [boundSpace, boundClient],
  );
  const rpc = owner.client;
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const isOrganization = scope === "organization";

  const accountsQuery = useQuery({
    ...queries.mail.accounts.list.queryOptions({ input: { scope } }),
    queryFn: () => rpc.mail.accounts.list({ scope }),
  });
  const mcpQuery = useQuery({
    ...queries.mail.mcp.info.queryOptions({ input: { scope } }),
    queryFn: () => rpc.mail.mcp.info({ scope }),
  });
  const botsQuery = useQuery({
    ...queries.bots.list.queryOptions(),
    queryFn: () => rpc.bots.list(),
  });
  const bots = useMemo(
    () => (Array.isArray(botsQuery.data) ? botsQuery.data.filter((bot) => !bot.archivedAt) : []),
    [botsQuery.data],
  );

  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<MailFormState>(emptyFormState);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removingAccount, setRemovingAccount] = useState<MailAccount | null>(null);
  const [testResults, setTestResults] = useState<Record<string, MailAccountTestResult>>({});

  const [tokenLabel, setTokenLabel] = useState("");
  const [creatingToken, setCreatingToken] = useState(false);
  const [revokingTokenId, setRevokingTokenId] = useState<string | null>(null);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    setFormOpen(false);
    setFormError(null);
    setError(null);
    setRemovingAccount(null);
    setTestResults({});
    setRevealedToken(null);
  }, [owner, scope]);

  const accounts = accountsQuery.data ?? [];
  const mcpInfo = mcpQuery.data ?? null;
  const endpointUrl =
    mcpInfo && typeof window !== "undefined"
      ? `${window.location.origin}${mcpInfo.endpointPath}`
      : (mcpInfo?.endpointPath ?? "/api/mcp/mail");

  async function refreshAccounts() {
    await queryClient.invalidateQueries({
      queryKey: queries.mail.accounts.list.queryKey({ input: { scope } }),
    });
    await accountsQuery.refetch();
  }

  async function refreshMcpInfo() {
    await queryClient.invalidateQueries({
      queryKey: queries.mail.mcp.info.queryKey({ input: { scope } }),
    });
    await mcpQuery.refetch();
  }

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 2_000);
    } catch {
      setError(t`Copy failed. Select and copy the value manually.`);
    }
  }

  function applyPreset(preset: MailPresetKey) {
    if (preset === "custom") {
      setForm((prev) => ({ ...prev, preset }));
      return;
    }
    const config = MAIL_PRESETS[preset];
    setForm((prev) => ({
      ...prev,
      preset,
      imapHost: config.imapHost,
      imapPort: String(config.imapPort),
      imapSecure: config.imapSecure,
      smtpHost: config.smtpHost,
      smtpPort: String(config.smtpPort),
      smtpSecure: config.smtpSecure,
    }));
  }

  function openCreateDialog() {
    setForm(emptyFormState());
    setFormError(null);
    setFormOpen(true);
  }

  function openEditDialog(account: MailAccount) {
    setForm(formStateFromAccount(account));
    setFormError(null);
    setFormOpen(true);
  }

  async function handleSaveAccount() {
    setFormError(null);
    setSaving(true);
    try {
      const imapPort = parsePort(form.imapPort, 993);
      const smtpPort = form.sendMode === "smtp" ? parsePort(form.smtpPort, 465) : null;
      const smtpHost = form.sendMode === "smtp" ? form.smtpHost.trim() || null : null;
      const smtpUsername =
        form.sendMode === "smtp"
          ? form.smtpUsername.trim() || form.imapUsername.trim() || null
          : null;
      const relayUrl = form.sendMode === "http_relay" ? form.relayUrl.trim() || null : null;

      if (form.id) {
        await rpc.mail.accounts.update({
          id: form.id,
          label: form.label.trim(),
          email: form.email.trim(),
          displayName: form.displayName.trim(),
          imapHost: form.imapHost.trim(),
          imapPort,
          imapSecure: form.imapSecure,
          imapUsername: form.imapUsername.trim(),
          ...(form.imapPassword ? { imapPassword: form.imapPassword } : {}),
          sendMode: form.sendMode,
          smtpHost,
          smtpPort,
          smtpSecure: form.smtpSecure,
          smtpUsername,
          ...(form.smtpPassword ? { smtpPassword: form.smtpPassword } : {}),
          relayUrl,
          ...(form.relayApiKey.trim() ? { relayApiKey: form.relayApiKey.trim() } : {}),
          enabled: form.enabled,
          isDefault: form.isDefault,
        });
      } else {
        await rpc.mail.accounts.create({
          scope,
          label: form.label.trim(),
          email: form.email.trim(),
          displayName: form.displayName.trim(),
          imapHost: form.imapHost.trim(),
          imapPort,
          imapSecure: form.imapSecure,
          imapUsername: form.imapUsername.trim() || form.email.trim(),
          imapPassword: form.imapPassword,
          sendMode: form.sendMode,
          smtpHost,
          smtpPort,
          smtpSecure: form.smtpSecure,
          smtpUsername,
          ...(form.smtpPassword ? { smtpPassword: form.smtpPassword } : {}),
          relayUrl,
          ...(form.relayApiKey.trim() ? { relayApiKey: form.relayApiKey.trim() } : {}),
          enabled: form.enabled,
          isDefault: form.isDefault,
        });
      }
      setFormOpen(false);
      await refreshAccounts();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t`Could not save mail account.`);
    } finally {
      setSaving(false);
    }
  }

  async function handleTestAccount(account: MailAccount) {
    setError(null);
    setBusyId(account.id);
    try {
      const result = await rpc.mail.accounts.test({ id: account.id });
      setTestResults((prev) => ({ ...prev, [account.id]: result }));
      await refreshAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : t`Connection test failed.`);
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleEnabled(account: MailAccount, enabled: boolean) {
    setError(null);
    setBusyId(account.id);
    try {
      await rpc.mail.accounts.update({ id: account.id, enabled });
      await refreshAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : t`Could not update mail account.`);
    } finally {
      setBusyId(null);
    }
  }

  async function handleSetDefault(account: MailAccount) {
    setError(null);
    setBusyId(account.id);
    try {
      await rpc.mail.accounts.update({ id: account.id, isDefault: true });
      await refreshAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : t`Could not set default account.`);
    } finally {
      setBusyId(null);
    }
  }

  async function handleUpdateAccountAgents(account: MailAccount, next: AgentAccess) {
    setError(null);
    setBusyId(account.id);
    try {
      await rpc.mail.accounts.agents({
        id: account.id,
        allBots: next.allBots,
        botIds: next.botIds,
      });
      await refreshAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : t`Could not update bot access.`);
    } finally {
      setBusyId(null);
    }
  }

  async function handleUpdateAccountPermissions(
    account: MailAccount,
    next: { permissionMode: IntegrationPermissionMode; allowedTools: string[] },
  ) {
    setError(null);
    await rpc.mail.accounts.permissions({
      id: account.id,
      permissionMode: next.permissionMode,
      allowedTools: next.allowedTools,
    });
    await refreshAccounts();
  }

  async function handleConfirmRemove() {
    if (!removingAccount) return;
    setError(null);
    setBusyId(removingAccount.id);
    try {
      await rpc.mail.accounts.remove({ id: removingAccount.id });
      setRemovingAccount(null);
      await refreshAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : t`Could not remove mail account.`);
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreateToken() {
    setError(null);
    setCreatingToken(true);
    try {
      const label = tokenLabel.trim() || t`External MCP client`;
      const result = await rpc.mail.mcp.createToken({ scope, label });
      setRevealedToken(result.bearerToken);
      setTokenLabel("");
      await refreshMcpInfo();
    } catch (err) {
      setError(err instanceof Error ? err.message : t`Could not create MCP token.`);
    } finally {
      setCreatingToken(false);
    }
  }

  async function handleRevokeToken(id: string) {
    setError(null);
    setRevokingTokenId(id);
    try {
      await rpc.mail.mcp.revokeToken({ id });
      await refreshMcpInfo();
    } catch (err) {
      setError(err instanceof Error ? err.message : t`Could not revoke MCP token.`);
    } finally {
      setRevokingTokenId(null);
    }
  }

  function sendModeLabel(mode: MailSendMode): string {
    if (mode === "http_relay") return t`HTTPS Relay`;
    if (mode === "imap_draft") return t`IMAP Drafts`;
    return t`SMTP`;
  }

  return (
    <div className="grid gap-6">
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div data-testid="mail-accounts-section" className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm text-muted-foreground">
              {isOrganization
                ? t`Connect shared organization mailboxes (IMAP and SMTP) used by bots and automated routines in this workspace.`
                : t`Connect your personal IMAP and SMTP email accounts so bots and Ork's built-in Mail MCP server can read, triage, draft, and send emails when you chat.`}
            </p>
            {readOnly ? (
              <p data-testid="mail-readonly-notice" className="mt-1 text-xs text-muted-foreground">
                {t`Only workspace admins can manage organization mailboxes and MCP tokens.`}
              </p>
            ) : null}
          </div>
          {!readOnly ? (
            <Button size="sm" onClick={openCreateDialog}>
              <PlusIcon className="mr-1.5 size-4" />
              {t`Add account`}
            </Button>
          ) : null}
        </div>

        {accountsQuery.isPending ? (
          <p className="text-sm text-muted-foreground">{t`Loading mail accounts…`}</p>
        ) : accountsQuery.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {t`Could not load mail accounts.`}
          </p>
        ) : accounts.length === 0 ? (
          <SettingsGroup>
            <SettingsRow
              label={
                <div className="flex items-center gap-2 text-muted-foreground">
                  <MailIcon className="size-4" />
                  <span>{t`No mail accounts connected yet.`}</span>
                </div>
              }
            />
          </SettingsGroup>
        ) : (
          <SettingsGroup title={t`Connected accounts`}>
            {accounts.map((account) => {
              const latestTest = testResults[account.id];
              const isBusy = busyId === account.id;
              return (
                <SettingsRow
                  key={account.id}
                  label={
                    <div className="grid gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground">{account.label}</span>
                        <Badge variant="outline">{sendModeLabel(account.sendMode)}</Badge>
                        {account.isDefault ? <Badge>{t`Default`}</Badge> : null}
                        {!account.enabled ? <Badge variant="secondary">{t`Disabled`}</Badge> : null}
                        {account.lastStatus === "ok" ? (
                          <Badge variant="secondary">{t`Connected`}</Badge>
                        ) : account.lastStatus === "error" ? (
                          <Badge variant="destructive">{t`Error`}</Badge>
                        ) : null}
                      </div>
                      <p className="text-xs text-muted-foreground">{account.email}</p>
                    </div>
                  }
                  control={
                    readOnly ? (
                      <AccountPermissionsControl
                        accountName={account.label}
                        permissionMode={account.permissionMode}
                        allowedTools={account.allowedTools}
                        canManage={false}
                        onSave={async () => undefined}
                      />
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <AccountPermissionsControl
                          accountName={account.label}
                          permissionMode={account.permissionMode}
                          allowedTools={account.allowedTools}
                          canManage={!readOnly}
                          disabled={isBusy}
                          tools={MAIL_ACCOUNT_TOOLS}
                          onSave={(next) => handleUpdateAccountPermissions(account, next)}
                        />
                        <AgentAccessControl
                          bots={bots}
                          access={{
                            allBots: account.allBots ?? true,
                            botIds: account.botIds ?? [],
                          }}
                          alwaysShow
                          disabled={isBusy}
                          onChange={(next) => void handleUpdateAccountAgents(account, next)}
                        />
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => void handleTestAccount(account)}
                        >
                          <RefreshCwIcon className="mr-1.5 size-3.5" />
                          {isBusy ? t`Testing…` : t`Test`}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => openEditDialog(account)}
                        >
                          {t`Edit`}
                        </Button>
                        {!account.isDefault ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => void handleSetDefault(account)}
                          >
                            {t`Set default`}
                          </Button>
                        ) : null}
                        <Switch
                          aria-label={t`Enable ${account.label}`}
                          checked={account.enabled}
                          disabled={isBusy}
                          onCheckedChange={(checked) => void handleToggleEnabled(account, checked)}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t`Remove ${account.label}`}
                          disabled={isBusy}
                          onClick={() => setRemovingAccount(account)}
                        >
                          <Trash2Icon className="size-4 text-destructive" />
                        </Button>
                      </div>
                    )
                  }
                >
                  {latestTest ? (
                    <div className="mt-2 grid gap-1 rounded-lg border border-border bg-muted/40 p-2.5 text-xs">
                      <p>
                        {latestTest.imap.ok
                          ? t`IMAP connected (${latestTest.imap.folders ?? 0} folders).`
                          : t`IMAP failed: ${latestTest.imap.error ?? "Unknown error"}`}
                      </p>
                      <p>
                        {latestTest.send.ok
                          ? (latestTest.send.hint ?? t`Outgoing transport verified.`)
                          : t`Send check failed: ${latestTest.send.error ?? "Unknown error"}`}
                      </p>
                      {!latestTest.send.ok && latestTest.send.hint ? (
                        <p className="text-muted-foreground">{latestTest.send.hint}</p>
                      ) : null}
                    </div>
                  ) : account.lastError ? (
                    <p className="mt-2 text-xs text-destructive">{account.lastError}</p>
                  ) : null}
                </SettingsRow>
              );
            })}
          </SettingsGroup>
        )}
      </div>

      <SettingsGroup title={t`Built-in Mail MCP server`} data-testid="mail-mcp-section">
        <SettingsRow
          label={
            <div className="grid gap-1">
              <span className="font-medium text-foreground">{t`Streamable HTTP endpoint`}</span>
              <p className="font-mono text-xs break-all text-muted-foreground">{endpointUrl}</p>
              <p className="text-xs text-muted-foreground">
                {isOrganization
                  ? t`External MCP clients can connect with Authorization: Bearer <token>. Organization bots and routines access these mailboxes automatically.`
                  : t`External MCP clients can connect with Authorization: Bearer <token>. Built-in Ork bots access your personal accounts when you chat.`}
              </p>
            </div>
          }
          control={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void copyText("mcp-url", endpointUrl)}
            >
              {copiedKey === "mcp-url" ? (
                <CheckIcon className="mr-1.5 size-3.5" />
              ) : (
                <CopyIcon className="mr-1.5 size-3.5" />
              )}
              {copiedKey === "mcp-url" ? t`Copied` : t`Copy URL`}
            </Button>
          }
        />

        {!readOnly ? (
          <SettingsRow
            label={
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={tokenLabel}
                  onChange={(event) => setTokenLabel(event.target.value)}
                  placeholder={t`Token label (e.g. Claude Desktop)`}
                  className="w-64"
                  aria-label={t`New MCP token label`}
                />
              </div>
            }
            control={
              <Button size="sm" disabled={creatingToken} onClick={() => void handleCreateToken()}>
                {creatingToken ? t`Creating…` : t`Create token`}
              </Button>
            }
          >
            {revealedToken ? (
              <div
                data-testid="mail-mcp-revealed-token"
                className="mt-3 grid gap-2 rounded-lg border border-border bg-muted/50 p-3 text-xs"
              >
                <p className="font-medium text-foreground">
                  {t`Copy this Bearer token now — it will not be shown again:`}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="flex-1 rounded bg-background px-2 py-1 font-mono break-all">
                    {revealedToken}
                  </code>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void copyText("mcp-token", revealedToken)}
                  >
                    {copiedKey === "mcp-token" ? t`Copied` : t`Copy token`}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRevealedToken(null)}>
                    {t`Dismiss`}
                  </Button>
                </div>
              </div>
            ) : null}
          </SettingsRow>
        ) : null}

        {(mcpInfo?.tokens ?? []).map((token) => (
          <SettingsRow
            key={token.id}
            label={
              <div className="grid gap-0.5">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{token.label}</span>
                  <code className="text-xs text-muted-foreground">{token.tokenPrefix}…</code>
                </div>
                <p className="text-xs text-muted-foreground">
                  {token.lastUsedAt
                    ? t`Last used ${new Date(token.lastUsedAt).toLocaleString()}`
                    : t`Never used yet`}
                </p>
              </div>
            }
            control={
              readOnly ? undefined : (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={revokingTokenId === token.id}
                  onClick={() => void handleRevokeToken(token.id)}
                >
                  {t`Revoke`}
                </Button>
              )
            }
          />
        ))}
      </SettingsGroup>

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{form.id ? t`Edit mail account` : t`Add mail account`}</DialogTitle>
            <DialogDescription>
              {t`Configure IMAP inbox access and outgoing delivery. If port 465 or 587 SMTP is blocked in your environment, choose port 2525, HTTPS Relay, or IMAP Drafts.`}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 py-2">
            {formError ? (
              <p role="alert" className="text-sm text-destructive">
                {formError}
              </p>
            ) : null}

            <div className="grid gap-1.5">
              <Label htmlFor="mail-preset">{t`Provider preset`}</Label>
              <NativeSelect
                id="mail-preset"
                value={form.preset}
                onChange={(event) => applyPreset(event.target.value as MailPresetKey)}
              >
                <NativeSelectOption value="custom">{t`Custom IMAP / SMTP`}</NativeSelectOption>
                <NativeSelectOption value="gmail">{t`Gmail`}</NativeSelectOption>
                <NativeSelectOption value="outlook">{t`Outlook / Office 365`}</NativeSelectOption>
                <NativeSelectOption value="icloud">{t`iCloud Mail`}</NativeSelectOption>
                <NativeSelectOption value="fastmail">{t`Fastmail`}</NativeSelectOption>
              </NativeSelect>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="mail-label">{t`Label`}</Label>
                <Input
                  id="mail-label"
                  value={form.label}
                  placeholder={t`Work inbox`}
                  onChange={(event) => setForm((prev) => ({ ...prev, label: event.target.value }))}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="mail-email">{t`Email address`}</Label>
                <Input
                  id="mail-email"
                  type="email"
                  value={form.email}
                  placeholder="name@example.com"
                  onChange={(event) => setForm((prev) => ({ ...prev, email: event.target.value }))}
                />
              </div>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="mail-display-name">{t`Sender display name`}</Label>
              <Input
                id="mail-display-name"
                value={form.displayName}
                placeholder={t`Optional`}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, displayName: event.target.value }))
                }
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="grid gap-1.5 sm:col-span-2">
                <Label htmlFor="mail-imap-host">{t`IMAP host`}</Label>
                <Input
                  id="mail-imap-host"
                  value={form.imapHost}
                  placeholder="imap.example.com"
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, imapHost: event.target.value }))
                  }
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="mail-imap-port">{t`IMAP port`}</Label>
                <Input
                  id="mail-imap-port"
                  inputMode="numeric"
                  value={form.imapPort}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, imapPort: event.target.value }))
                  }
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="mail-imap-secure">{t`Use TLS for IMAP`}</Label>
              <Switch
                id="mail-imap-secure"
                checked={form.imapSecure}
                onCheckedChange={(checked) => setForm((prev) => ({ ...prev, imapSecure: checked }))}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="mail-imap-user">{t`IMAP username`}</Label>
                <Input
                  id="mail-imap-user"
                  value={form.imapUsername}
                  placeholder="name@example.com"
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, imapUsername: event.target.value }))
                  }
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="mail-imap-pass">{t`IMAP password / app password`}</Label>
                <Input
                  id="mail-imap-pass"
                  type="password"
                  value={form.imapPassword}
                  placeholder={form.id && form.hasImapPassword ? t`Leave blank to keep saved` : ""}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, imapPassword: event.target.value }))
                  }
                />
              </div>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="mail-send-mode">{t`Outgoing mode`}</Label>
              <NativeSelect
                id="mail-send-mode"
                value={form.sendMode}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, sendMode: event.target.value as MailSendMode }))
                }
              >
                <NativeSelectOption value="smtp">{t`Direct SMTP`}</NativeSelectOption>
                <NativeSelectOption value="http_relay">
                  {t`HTTPS Relay (bypasses blocked SMTP ports)`}
                </NativeSelectOption>
                <NativeSelectOption value="imap_draft">
                  {t`IMAP Drafts only (never uses SMTP)`}
                </NativeSelectOption>
              </NativeSelect>
            </div>

            {form.sendMode === "smtp" ? (
              <div className="grid gap-3 rounded-lg border border-border p-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="grid gap-1.5 sm:col-span-2">
                    <Label htmlFor="mail-smtp-host">{t`SMTP host`}</Label>
                    <Input
                      id="mail-smtp-host"
                      value={form.smtpHost}
                      placeholder="smtp.example.com"
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, smtpHost: event.target.value }))
                      }
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="mail-smtp-port">{t`SMTP port`}</Label>
                    <Input
                      id="mail-smtp-port"
                      inputMode="numeric"
                      value={form.smtpPort}
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, smtpPort: event.target.value }))
                      }
                    />
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t`Use 465 (TLS) or 587 (STARTTLS). If firewall blocks standard SMTP ports, try 2525 or switch to HTTPS Relay.`}
                </p>
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="mail-smtp-secure">{t`Implicit TLS (port 465)`}</Label>
                  <Switch
                    id="mail-smtp-secure"
                    checked={form.smtpSecure}
                    onCheckedChange={(checked) =>
                      setForm((prev) => ({ ...prev, smtpSecure: checked }))
                    }
                  />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="grid gap-1.5">
                    <Label htmlFor="mail-smtp-user">{t`SMTP username`}</Label>
                    <Input
                      id="mail-smtp-user"
                      value={form.smtpUsername}
                      placeholder={t`Same as IMAP if empty`}
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, smtpUsername: event.target.value }))
                      }
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="mail-smtp-pass">{t`SMTP password`}</Label>
                    <Input
                      id="mail-smtp-pass"
                      type="password"
                      value={form.smtpPassword}
                      placeholder={
                        form.id && form.hasSmtpPassword
                          ? t`Leave blank to keep saved`
                          : t`Same as IMAP if empty`
                      }
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, smtpPassword: event.target.value }))
                      }
                    />
                  </div>
                </div>
              </div>
            ) : null}

            {form.sendMode === "http_relay" ? (
              <div className="grid gap-3 rounded-lg border border-border p-3">
                <div className="grid gap-1.5">
                  <Label htmlFor="mail-relay-url">{t`HTTPS Relay URL`}</Label>
                  <Input
                    id="mail-relay-url"
                    type="url"
                    value={form.relayUrl}
                    placeholder="https://relay.example.com/send"
                    onChange={(event) =>
                      setForm((prev) => ({ ...prev, relayUrl: event.target.value }))
                    }
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="mail-relay-key">{t`Relay Bearer API key`}</Label>
                  <Input
                    id="mail-relay-key"
                    type="password"
                    value={form.relayApiKey}
                    placeholder={form.id && form.hasRelayApiKey ? t`Leave blank to keep saved` : ""}
                    onChange={(event) =>
                      setForm((prev) => ({ ...prev, relayApiKey: event.target.value }))
                    }
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {t`Sends outgoing mail via HTTPS POST over port 443 with your Bearer token, bypassing outbound SMTP blocks.`}
                </p>
              </div>
            ) : null}

            {form.sendMode === "imap_draft" ? (
              <p className="rounded-lg border border-border p-3 text-xs text-muted-foreground">
                {t`All outgoing messages are appended directly to your IMAP Drafts folder for review instead of opening an SMTP socket.`}
              </p>
            ) : null}

            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="mail-enabled">{t`Account enabled`}</Label>
              <Switch
                id="mail-enabled"
                checked={form.enabled}
                onCheckedChange={(checked) => setForm((prev) => ({ ...prev, enabled: checked }))}
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="mail-default">{t`Default account`}</Label>
              <Switch
                id="mail-default"
                checked={form.isDefault}
                onCheckedChange={(checked) => setForm((prev) => ({ ...prev, isDefault: checked }))}
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="ghost" disabled={saving} onClick={() => setFormOpen(false)}>
              {t`Cancel`}
            </Button>
            <Button disabled={saving} onClick={() => void handleSaveAccount()}>
              {saving ? t`Saving…` : t`Save account`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={removingAccount !== null}
        onOpenChange={(open) => {
          if (!open) setRemovingAccount(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Remove mail account?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {removingAccount
                ? t`Ork will delete encrypted credentials for ${removingAccount.email}.`
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t`Cancel`}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleConfirmRemove()}>
              {t`Remove`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
