// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// Inherited Apache-2.0 material is preserved. Personal Ork changes follow LICENSE.md.

import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, Group } from "@orkbot/contracts";
import {
  BotAvatar,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  GroupAvatar,
} from "@orkbot/ui-web";
import { useState } from "react";
import type { createSpaceRpc } from "../../lib/rpc";
import { VirtualSidebarList } from "./virtual-sidebar-list";

export function ArchivedChats({
  archivedBots,
  archivedGroups,
  showSpaceSearch,
  rpc,
  refreshBots,
  setDeleteTarget,
  setDeleteGroupTarget,
  canManageWorkspace = true,
}: {
  archivedBots: Bot[];
  archivedGroups: Group[];
  showSpaceSearch: boolean;
  rpc: ReturnType<typeof createSpaceRpc>;
  refreshBots: (includeArchived?: boolean) => Promise<void>;
  setDeleteTarget: (bot: Bot) => void;
  setDeleteGroupTarget: (group: Group) => void;
  canManageWorkspace?: boolean;
}) {
  const { t } = useLingui();
  const [archivedOpen, setArchivedOpen] = useState(false);
  return archivedBots.length + archivedGroups.length > 0 && !showSpaceSearch ? (
    <Collapsible
      data-sidebar-group="archived"
      open={archivedOpen}
      onOpenChange={setArchivedOpen}
      className="mt-2 border-t border-border pt-2"
    >
      <CollapsibleTrigger className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-[13.5px] text-muted-foreground hover:bg-sidebar-accent">
        <span>
          <Trans>Archived</Trans>
        </span>
        <span>{archivedBots.length + archivedGroups.length}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col">
        <VirtualSidebarList items={archivedBots} getItemKey={(bot) => bot.id} estimateSize={44}>
          {(bot) => (
            <div key={bot.id} className="flex items-center gap-2 rounded-lg px-2.5 py-2">
              <BotAvatar
                avatarSet={bot.avatarSet}
                color={bot.color}
                identity={bot.id}
                avatarSeed={bot.avatarSeed}
                size={28}
                status={bot.status}
              />
              <span className="min-w-0 flex-1 truncate text-[14px] text-foreground/75" dir="auto">
                {bot.name}
              </span>
              {canManageWorkspace ? (
                <>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() =>
                      void rpc.bots.restore({ botId: bot.id }).then(() => refreshBots(true))
                    }
                  >
                    <Trans>Restore</Trans>
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="text-destructive hover:text-destructive"
                    aria-label={t`Delete ${bot.name}`}
                    onClick={() => setDeleteTarget(bot)}
                  >
                    <Trans>Delete</Trans>
                  </Button>
                </>
              ) : null}
            </div>
          )}
        </VirtualSidebarList>
        <VirtualSidebarList
          items={archivedGroups}
          getItemKey={(group) => group.id}
          estimateSize={44}
        >
          {(group) => (
            <div key={group.id} className="flex items-center gap-2 rounded-lg px-2.5 py-2">
              <GroupAvatar members={group.members} size={28} />
              <span className="min-w-0 flex-1 truncate text-[14px] text-foreground/75" dir="auto">
                {group.name}
              </span>
              {canManageWorkspace ? (
                <>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() =>
                      void rpc.groups.restore({ groupId: group.id }).then(() => refreshBots(true))
                    }
                  >
                    <Trans>Restore</Trans>
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="text-destructive hover:text-destructive"
                    aria-label={t`Delete ${group.name}`}
                    onClick={() => setDeleteGroupTarget(group)}
                  >
                    <Trans>Delete</Trans>
                  </Button>
                </>
              ) : null}
            </div>
          )}
        </VirtualSidebarList>
      </CollapsibleContent>
    </Collapsible>
  ) : null;
}
