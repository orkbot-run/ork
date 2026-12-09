import { useLingui } from "@lingui/react/macro";
import type { Bot, BotSection } from "@orkbot/contracts";
import type { SnoozePreset } from "@orkbot/core";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@orkbot/ui-web";
import {
  Archive,
  Bell,
  BellDot,
  Check,
  Clock,
  Copy,
  Eraser,
  Folder,
  FolderPlus,
  Pencil,
  Pin,
  Trash2,
} from "lucide-react";

type ChatMenuTarget = Pick<Bot, "name" | "pinned" | "sectionId" | "unread">;

/** A roster row's context menu content; `onClose` serves the lazy-load error fallback. */
export function BotContextMenu({
  bot,
  onTogglePinned,
  sections,
  onMoveToSection,
  onCreateSection,
  onRenameSection,
  onToggleUnread,
  onEdit,
  onDuplicate,
  onClear,
  onArchive,
  onDelete,
  onSnooze,
  canManageWorkspace = true,
}: {
  bot: ChatMenuTarget;
  onClose: () => void;
  onTogglePinned: () => void;
  sections: BotSection[];
  onMoveToSection: (sectionId: string | null) => void;
  onCreateSection: () => void;
  onRenameSection?: (sectionId: string) => void;
  onToggleUnread: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onClear: () => void;
  onArchive: () => void;
  onDelete: () => void;
  onSnooze?: (preset: SnoozePreset) => void;
  canManageWorkspace?: boolean;
}) {
  const { t } = useLingui();

  return (
    <ContextMenuContent
      aria-label={t`Actions for ${bot.name}`}
      className="max-h-[min(420px,calc(100vh-16px))] w-[264px] overflow-y-auto"
    >
      {canManageWorkspace ? (
        <>
          <ContextMenuItem onClick={onTogglePinned}>
            <Pin />
            {bot.pinned ? t`Unpin` : t`Pin`}
          </ContextMenuItem>
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <Folder />
              {t`Move to`}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="max-h-[min(420px,calc(100vh-16px))] min-w-[180px] overflow-y-auto">
              {sections.map((section) => (
                <ContextMenuItem key={section.id} onClick={() => onMoveToSection(section.id)}>
                  <Folder />
                  <span dir="auto">{section.name}</span>
                  {bot.sectionId === section.id ? <Check className="ms-auto" /> : null}
                </ContextMenuItem>
              ))}
              <ContextMenuItem onClick={() => onMoveToSection(null)}>
                <Folder />
                {t`Unassigned`}
                {bot.sectionId === null ? <Check className="ms-auto" /> : null}
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={onCreateSection}>
                <FolderPlus />
                {t`New section`}
              </ContextMenuItem>
              {bot.sectionId && onRenameSection ? (
                <ContextMenuItem onClick={() => onRenameSection(bot.sectionId!)}>
                  <Pencil />
                  {t`Rename section`}
                </ContextMenuItem>
              ) : null}
            </ContextMenuSubContent>
          </ContextMenuSub>
        </>
      ) : null}
      <ContextMenuItem onClick={onToggleUnread}>
        {bot.unread ? <BellDot /> : <Bell />}
        {bot.unread ? t`Mark as Read` : t`Mark as Unread`}
      </ContextMenuItem>
      {onSnooze ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Clock />
            {t`Snooze`}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            <ContextMenuItem onClick={() => onSnooze("hour_1")}>{t`1 hour`}</ContextMenuItem>
            <ContextMenuItem onClick={() => onSnooze("hour_3")}>{t`3 hours`}</ContextMenuItem>
            <ContextMenuItem
              onClick={() => onSnooze("tomorrow_9")}
            >{t`Tomorrow at 9`}</ContextMenuItem>
            <ContextMenuItem onClick={() => onSnooze("monday_9")}>{t`Monday at 9`}</ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      <ContextMenuSeparator />
      <ContextMenuItem onClick={onEdit}>
        <Pencil />
        {canManageWorkspace ? t`Edit Profile` : t`Details`}
      </ContextMenuItem>
      {canManageWorkspace ? (
        <>
          <ContextMenuItem onClick={onDuplicate}>
            <Copy />
            {t`Duplicate`}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={onClear}>
            <Eraser />
            {t`Clear conversation`}
          </ContextMenuItem>
          <ContextMenuItem onClick={onArchive}>
            <Archive />
            {t`Archive`}
          </ContextMenuItem>
          <ContextMenuItem variant="destructive" onClick={onDelete}>
            <Trash2 />
            {t`Delete`}
          </ContextMenuItem>
        </>
      ) : null}
    </ContextMenuContent>
  );
}
