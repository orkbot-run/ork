// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { Trans, useLingui } from "@lingui/react/macro";
import type { IntegrationPermissionMode } from "@orkbot/contracts";
import {
  isIntegrationToolAllowed,
  normalizeIntegrationAllowedTools,
  normalizeIntegrationPermissionMode,
} from "@orkbot/contracts";
import { humanizeToolName } from "@orkbot/core";
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Spinner,
  Switch,
} from "@orkbot/ui-web";
import { ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorText } from "../../lib/user-error";

export interface IntegrationToolOption {
  name: string;
  label?: string;
  description: string;
  readOnly: boolean;
}

export function AccountPermissionsControl({
  accountName,
  permissionMode,
  allowedTools,
  canManage,
  disabled = false,
  tools: staticTools,
  loadTools,
  onSave,
}: {
  accountName: string;
  permissionMode?: IntegrationPermissionMode | null;
  allowedTools?: readonly string[] | null;
  canManage: boolean;
  disabled?: boolean;
  tools?: readonly IntegrationToolOption[];
  loadTools?: () => Promise<readonly IntegrationToolOption[]>;
  onSave: (next: {
    permissionMode: IntegrationPermissionMode;
    allowedTools: string[];
  }) => Promise<void>;
}) {
  const { t } = useLingui();
  const currentMode = normalizeIntegrationPermissionMode(permissionMode);
  const currentAllowed = useMemo(
    () => normalizeIntegrationAllowedTools(allowedTools),
    [allowedTools],
  );
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<IntegrationPermissionMode>(currentMode);
  const [selectedTools, setSelectedTools] = useState<string[]>(currentAllowed);
  const [availableTools, setAvailableTools] = useState<readonly IntegrationToolOption[] | null>(
    staticTools ?? null,
  );
  const [loadingTools, setLoadingTools] = useState(false);
  const [toolsError, setToolsError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const seededCustomRef = useRef(currentMode === "custom");
  const initialPolicyRef = useRef({ mode: currentMode, allowedTools: currentAllowed });
  const loadToolsRef = useRef(loadTools);
  loadToolsRef.current = loadTools;

  useEffect(() => {
    if (!open) return;
    setMode(currentMode);
    setSelectedTools(currentAllowed);
    seededCustomRef.current = currentMode === "custom";
    initialPolicyRef.current = { mode: currentMode, allowedTools: currentAllowed };
    setAvailableTools(staticTools ?? null);
    setToolsError(null);
    setSaveError(null);
    setSearch("");
  }, [currentAllowed, currentMode, open, staticTools]);

  const fetchTools = useCallback(async () => {
    if (staticTools) {
      setAvailableTools(staticTools);
      if (!seededCustomRef.current) {
        seededCustomRef.current = true;
        setSelectedTools(
          staticTools
            .filter((tool) =>
              isIntegrationToolAllowed(tool, {
                permissionMode: initialPolicyRef.current.mode,
                allowedTools: initialPolicyRef.current.allowedTools,
              }),
            )
            .map((tool) => tool.name),
        );
      }
      return;
    }
    const loader = loadToolsRef.current;
    if (!loader) {
      setAvailableTools([]);
      return;
    }
    setLoadingTools(true);
    setToolsError(null);
    try {
      const loaded = await loader();
      setAvailableTools(loaded);
      if (!seededCustomRef.current) {
        seededCustomRef.current = true;
        setSelectedTools(
          loaded
            .filter((tool) =>
              isIntegrationToolAllowed(tool, {
                permissionMode: initialPolicyRef.current.mode,
                allowedTools: initialPolicyRef.current.allowedTools,
              }),
            )
            .map((tool) => tool.name),
        );
      }
    } catch (error) {
      setToolsError(errorText(error, t`Could not load skills for this account.`));
    } finally {
      setLoadingTools(false);
    }
  }, [staticTools, t]);

  useEffect(() => {
    if (!open || mode !== "custom" || availableTools !== null) return;
    void fetchTools();
  }, [availableTools, fetchTools, mode, open]);

  const modeBadgeLabel =
    currentMode === "read_only"
      ? t`Read-only`
      : currentMode === "write_only"
        ? t`Write-only`
        : currentMode === "custom"
          ? t`Custom (${currentAllowed.length})`
          : t`Everything`;

  const modeOptions: ReadonlyArray<{
    value: IntegrationPermissionMode;
    label: string;
    description: string;
  }> = [
    {
      value: "everything",
      label: t`Everything`,
      description: t`Allow all read and write skills on this account.`,
    },
    {
      value: "read_only",
      label: t`Read-only`,
      description: t`Allow only read skills. Block creating, editing, sending, or deleting.`,
    },
    {
      value: "write_only",
      label: t`Write-only`,
      description: t`Allow only write skills. Block read-only queries.`,
    },
    {
      value: "custom",
      label: t`Custom`,
      description: t`Enable or disable individual skills one by one.`,
    },
  ];

  const filteredTools = useMemo(() => {
    if (!availableTools) return [];
    const query = search.trim().toLowerCase();
    if (!query) return availableTools;
    return availableTools.filter(
      (tool) =>
        tool.name.toLowerCase().includes(query) ||
        (tool.label ?? humanizeToolName(tool.name)).toLowerCase().includes(query) ||
        tool.description.toLowerCase().includes(query),
    );
  }, [availableTools, search]);

  function handleSelectMode(nextMode: IntegrationPermissionMode) {
    if (nextMode === "custom" && !seededCustomRef.current && availableTools) {
      seededCustomRef.current = true;
      setSelectedTools(
        availableTools
          .filter((tool) =>
            isIntegrationToolAllowed(tool, { permissionMode: mode, allowedTools: selectedTools }),
          )
          .map((tool) => tool.name),
      );
    }
    setMode(nextMode);
    setSaveError(null);
  }

  async function handleSave() {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    const nextAllowed = mode === "custom" ? [...new Set(selectedTools)] : [];
    try {
      await onSave({ permissionMode: mode, allowedTools: nextAllowed });
      setOpen(false);
    } catch (error) {
      setSaveError(errorText(error, t`Could not save permissions.`));
    } finally {
      setSaving(false);
    }
  }

  if (!canManage) {
    return (
      <Badge variant="secondary" className="gap-1 font-normal">
        <ShieldCheck className="size-3.5" />
        {modeBadgeLabel}
      </Badge>
    );
  }

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <ShieldCheck className="size-3.5" />
        {modeBadgeLabel}
      </Button>
      <Dialog open={open} onOpenChange={(next) => !saving && setOpen(next)}>
        <DialogContent
          showCloseButton={false}
          className="flex max-h-[85vh] w-full flex-col overflow-hidden sm:max-w-lg"
        >
          <DialogHeader className="flex min-w-0 shrink-0 flex-row items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <DialogTitle className="break-words">
                <Trans>Permissions · {accountName}</Trans>
              </DialogTitle>
              <p className="break-words text-[13px] text-muted-foreground">
                <Trans>
                  Permissions apply to every user regardless of role. Bots notify users if a
                  requested action is denied.
                </Trans>
              </p>
            </div>
            <DialogClose
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t`Close`}
                  className="shrink-0"
                  disabled={saving}
                />
              }
            >
              <X />
            </DialogClose>
          </DialogHeader>

          <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto">
            {saveError ? (
              <p role="alert" className="break-words text-sm text-destructive">
                {saveError}
              </p>
            ) : null}

            <fieldset className="grid min-w-0 gap-2" disabled={saving}>
              <legend className="sr-only">
                <Trans>Permission mode</Trans>
              </legend>
              {modeOptions.map((option) => {
                const active = mode === option.value;
                return (
                  <label
                    key={option.value}
                    className={`flex min-w-0 cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
                      active
                        ? "border-ring bg-accent/50"
                        : "border-border/70 bg-background/40 hover:bg-accent/30"
                    }`}
                  >
                    <input
                      type="radio"
                      name={`perm-${accountName}`}
                      value={option.value}
                      checked={active}
                      className="mt-1 shrink-0"
                      onChange={() => handleSelectMode(option.value)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-[14px] font-medium text-foreground">
                        {option.label}
                      </span>
                      <span className="block break-words text-[12.5px] text-muted-foreground">
                        {option.description}
                      </span>
                    </span>
                  </label>
                );
              })}
            </fieldset>

            {mode === "custom" ? (
              <div className="min-w-0 space-y-3 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold tracking-wide text-muted-foreground uppercase">
                    <Trans>Skills</Trans>
                  </span>
                  {availableTools && availableTools.length > 0 ? (
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={saving}
                        onClick={() => {
                          seededCustomRef.current = true;
                          setSelectedTools(availableTools.map((tool) => tool.name));
                        }}
                      >
                        <Trans>Enable all</Trans>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={saving}
                        onClick={() => {
                          seededCustomRef.current = true;
                          setSelectedTools([]);
                        }}
                      >
                        <Trans>Disable all</Trans>
                      </Button>
                    </div>
                  ) : null}
                </div>

                {availableTools && availableTools.length > 8 ? (
                  <Input
                    type="search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    aria-label={t`Search skills`}
                    placeholder={t`Search skills`}
                    className="h-8 text-[13px]"
                  />
                ) : null}

                {loadingTools ? (
                  <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                    <Spinner className="size-4" aria-label={t`Loading skills…`} />
                    <Trans>Loading skills…</Trans>
                  </div>
                ) : toolsError ? (
                  <div className="flex items-center justify-between gap-2">
                    <p role="alert" className="min-w-0 break-words text-sm text-destructive">
                      {toolsError}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      onClick={() => void fetchTools()}
                    >
                      <Trans>Retry</Trans>
                    </Button>
                  </div>
                ) : availableTools && availableTools.length === 0 ? (
                  <p className="text-[13px] text-muted-foreground">
                    <Trans>No skills reported by this integration.</Trans>
                  </p>
                ) : filteredTools.length === 0 ? (
                  <p className="text-[13px] text-muted-foreground">
                    <Trans>No skills match your search.</Trans>
                  </p>
                ) : (
                  <ul className="max-h-64 min-w-0 divide-y divide-border/60 overflow-x-hidden overflow-y-auto rounded-xl border border-border/70">
                    {filteredTools.map((tool) => {
                      const enabled = selectedTools.includes(tool.name);
                      const label = tool.label ?? humanizeToolName(tool.name);
                      return (
                        <li
                          key={tool.name}
                          className="flex min-w-0 items-start justify-between gap-3 px-3.5 py-2.5"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5 overflow-hidden">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="break-words text-[13.5px] font-medium text-foreground">
                                {label}
                              </span>
                              <Badge variant="secondary" className="h-5 px-1.5 text-[10.5px]">
                                {tool.readOnly ? <Trans>Read-only</Trans> : <Trans>Write</Trans>}
                              </Badge>
                            </div>
                            <code className="block truncate font-mono text-[11px] text-muted-foreground">
                              {tool.name}
                            </code>
                            {tool.description ? (
                              <p className="line-clamp-2 break-words text-[12px] text-muted-foreground [overflow-wrap:anywhere]">
                                {tool.description}
                              </p>
                            ) : null}
                          </div>
                          <Switch
                            aria-label={t`Allow ${label}`}
                            checked={enabled}
                            disabled={saving}
                            className="shrink-0"
                            onCheckedChange={(checked) => {
                              seededCustomRef.current = true;
                              setSelectedTools((current) =>
                                checked
                                  ? current.includes(tool.name)
                                    ? current
                                    : [...current, tool.name]
                                  : current.filter((item) => item !== tool.name),
                              );
                            }}
                          />
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : null}
          </div>

          <div className="flex shrink-0 justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" disabled={saving} onClick={() => setOpen(false)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              type="button"
              disabled={saving || (mode === "custom" && loadingTools)}
              onClick={() => void handleSave()}
            >
              {saving ? <Trans>Saving…</Trans> : <Trans>Save permissions</Trans>}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
