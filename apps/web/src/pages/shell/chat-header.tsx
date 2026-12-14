// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// Inherited Apache-2.0 material is preserved. Personal Ork changes follow LICENSE.md.

import { useLingui } from "@lingui/react/macro";
import type { Bot, Group, ThreadSnapshot } from "@orkbot/contracts";
import { BotAvatar, Button, GroupAvatar } from "@orkbot/ui-web";
import { Gift, Menu, Monitor, PanelRight, Phone } from "lucide-react";
import { useState } from "react";
import { IconTooltip } from "../../components/IconTooltip";
import { InviteDialog } from "../../components/InviteDialog";
import { useBilling } from "../../components/SubscriptionGate";
import { desktopBridge } from "../../lib/desktop";
import { WindowChrome } from "../WindowChrome";

/** The docked header above the transcript: navigation, the chat's name, call, invite, and inspector toggle. */
export function ChatHeader({
  inGroup,
  active,
  activeGroup,
  activeSnapshot,
  phoneCallsEnabled,
  voiceReady,
  inCall,
  panelOpen,
  settingsOpen,
  computerPanelOpen,
  onOpenNavigation,
  onTogglePanel,
  onOpenSettings,
  onCall,
}: {
  inGroup: boolean;
  active: Bot | undefined;
  activeGroup: Group | undefined;
  activeSnapshot: ThreadSnapshot | null;
  phoneCallsEnabled: boolean;
  /** False while the voice status loads or no voice is connected; the button then opens voice settings. */
  voiceReady: boolean;
  inCall: boolean;
  panelOpen: boolean;
  settingsOpen?: boolean;
  computerPanelOpen?: boolean;
  onOpenNavigation: () => void;
  onTogglePanel: () => void;
  onOpenSettings?: () => void;
  onCall: (bot: Bot) => void;
}) {
  const { t } = useLingui();
  const referral = useBilling().status?.referral;
  const [inviteOpen, setInviteOpen] = useState(false);
  return (
    <div className="app-drag flex shrink-0 items-center justify-between gap-4 border-b border-sidebar-border bg-background px-4 py-3.5 md:px-5">
      <div className="flex min-w-0 items-center gap-2.5">
        {desktopBridge() ? (
          <div className="md:hidden">
            <WindowChrome compact />
          </div>
        ) : null}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t`Open navigation`}
          onClick={onOpenNavigation}
          className="app-no-drag size-8 rounded-lg bg-secondary text-muted-foreground hover:bg-accent hover:text-foreground md:hidden"
        >
          <Menu strokeWidth={1.7} className="size-[19px]" />
        </Button>
        <button
          type="button"
          data-testid="bot-settings-trigger"
          aria-expanded={settingsOpen ?? panelOpen}
          onClick={onOpenSettings ?? onTogglePanel}
          className="app-no-drag flex min-w-0 items-center gap-2.5 rounded-lg py-0.5 pe-1.5 text-start transition-colors hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {inGroup ? (
            <GroupAvatar
              members={activeSnapshot?.members ?? activeGroup?.members ?? []}
              size={28}
            />
          ) : active ? (
            <BotAvatar
              avatarSet={active.avatarSet}
              color={active.color}
              identity={active.id}
              avatarSeed={active.avatarSeed}
              size={28}
              status={active.status}
            />
          ) : null}
          <span className="min-w-0">
            <span className="block truncate text-[15.5px] font-medium text-foreground" dir="auto">
              {inGroup
                ? (activeGroup?.name ?? activeSnapshot?.groupName ?? t`Group`)
                : (active?.name ?? t`Select a bot`)}
            </span>
          </span>
        </button>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {phoneCallsEnabled && !inGroup && active ? (
          <IconTooltip label={inCall ? t`Open call` : t`Call`}>
            <Button
              variant="ghost"
              size="icon-sm"
              data-testid="call-button"
              aria-label={inCall ? t`Open call` : t`Call`}
              onClick={() => onCall(active)}
              data-active={inCall ? "" : undefined}
              data-voice-ready={voiceReady ? "" : undefined}
              className="app-no-drag h-7 w-8 rounded-lg bg-card text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Phone strokeWidth={1.6} className="size-[17px]" />
            </Button>
          </IconTooltip>
        ) : null}
        {referral && !inGroup && active ? (
          <IconTooltip label={t`Invite a friend`}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t`Invite a friend`}
              onClick={() => setInviteOpen(true)}
              className="app-no-drag h-7 w-8 rounded-lg bg-card text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Gift strokeWidth={1.6} className="size-[17px]" />
            </Button>
          </IconTooltip>
        ) : null}
        <IconTooltip label={inGroup ? t`Toggle group panel` : t`Toggle computer panel`}>
          <button
            type="button"
            data-testid="computer-panel-toggle"
            aria-label={inGroup ? t`Toggle group panel` : t`Toggle computer panel`}
            aria-pressed={computerPanelOpen ?? panelOpen}
            onClick={onTogglePanel}
            className="app-no-drag grid h-7 w-8 place-items-center rounded-lg bg-card text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {inGroup ? (
              <PanelRight className="size-[17px]" strokeWidth={1.6} aria-hidden="true" />
            ) : (
              <Monitor className="size-[17px]" strokeWidth={1.6} aria-hidden="true" />
            )}
          </button>
        </IconTooltip>
      </div>
      {referral ? (
        <InviteDialog referral={referral} open={inviteOpen} onOpenChange={setInviteOpen} />
      ) : null}
    </div>
  );
}
