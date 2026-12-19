// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { Trans, useLingui } from "@lingui/react/macro";
import { NativeSelect, NativeSelectOption } from "@orkbot/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { organizationsQuery } from "../lib/organizations";
import { queryClient, useQueryUserId, useSpaceQueries } from "../lib/query";
import { useSpaceRpc } from "../lib/space-rpc";
import type { UiLocale } from "../lib/ui-locale";
import { UI_LOCALE_LABELS, UI_LOCALES } from "../lib/ui-locale";
import { errorText } from "../lib/user-error";
import { SettingsGroup, SettingsRow } from "./SettingsRows";

/** Organization-wide general preferences available in both managed and local organizations. */
export function OrganizationGeneralSettingsGroup({
  onBusyChange,
}: {
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const queries = useSpaceQueries();
  const rpc = useSpaceRpc();
  const selectId = useId();
  const settingsOptions = queries.organizations.generalSettings.queryOptions();
  const settingsQuery = useQuery(settingsOptions);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onBusyChange?.(pending);
  }, [pending, onBusyChange]);

  const data = settingsQuery.data;
  const currentLanguage = data?.defaultChatLanguage ?? null;

  async function handleLanguageChange(nextValue: string) {
    if (!data || pending) return;
    const nextLanguage = (nextValue || null) as UiLocale | null;
    if (nextLanguage === currentLanguage) return;
    setPending(true);
    setError(null);
    try {
      const updated = await rpc.organizations.updateGeneralSettings({
        organizationId: data.organizationId,
        defaultChatLanguage: nextLanguage,
      });
      queryClient.setQueryData(settingsOptions.queryKey, (previous) =>
        previous
          ? {
              ...previous,
              defaultChatLanguage: updated.defaultChatLanguage,
            }
          : previous,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: settingsOptions.queryKey }),
        queryClient.invalidateQueries({ queryKey: organizationsQuery(userId).queryKey }),
      ]);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(false);
    }
  }

  return (
    <div data-testid="organization-general-settings">
      <SettingsGroup title={t`General settings`}>
        {settingsQuery.isPending ? (
          <SettingsRow label={t`Loading general settings…`} />
        ) : settingsQuery.isError ? (
          <SettingsRow
            label={
              <p role="alert" className="text-sm text-destructive">
                {t`Could not load general settings.`}
              </p>
            }
          />
        ) : (
          <SettingsRow
            label={
              <div className="space-y-1">
                {data?.canManage ? (
                  <label htmlFor={selectId}>
                    <Trans>Default chat language</Trans>
                  </label>
                ) : (
                  <Trans>Default chat language</Trans>
                )}
                <p className="text-xs text-muted-foreground">
                  <Trans>
                    Bots reply in this language by default. If a user asks a bot to use another
                    language in a chat, the bot switches for the rest of that chat.
                  </Trans>
                </p>
              </div>
            }
            control={
              data?.canManage ? (
                <NativeSelect
                  id={selectId}
                  aria-label={t`Default chat language`}
                  className="w-56"
                  value={currentLanguage ?? ""}
                  disabled={pending}
                  onChange={(event) => void handleLanguageChange(event.target.value)}
                >
                  <NativeSelectOption value="">{t`Automatic (user's language)`}</NativeSelectOption>
                  {UI_LOCALES.map((code) => (
                    <NativeSelectOption key={code} value={code}>
                      {UI_LOCALE_LABELS[code]}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              ) : (
                <div className="text-right">
                  <p className="text-sm text-foreground">
                    {currentLanguage
                      ? UI_LOCALE_LABELS[currentLanguage]
                      : t`Automatic (user's language)`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    <Trans>Only organization admins can change these settings.</Trans>
                  </p>
                </div>
              )
            }
          >
            {error ? (
              <p role="alert" className="pt-2 text-[12.5px] text-destructive">
                {error}
              </p>
            ) : null}
          </SettingsRow>
        )}
      </SettingsGroup>
    </div>
  );
}
