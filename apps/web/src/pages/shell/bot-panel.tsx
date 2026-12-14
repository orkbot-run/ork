// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// Inherited Apache-2.0 material is preserved. Personal Ork changes follow LICENSE.md.

import { Trans, useLingui } from "@lingui/react/macro";
import type {
  AgentSkillCatalogEntry,
  Bot,
  BotAvatarSet,
  ComputerMode,
  ModelCatalogEntry,
  ThinkingLevel,
} from "@orkbot/contracts";
import {
  BOT_COMPUTER_MODES,
  BOT_DESCRIPTION_MAX_LENGTH,
  BOT_NAME_MAX_LENGTH,
  BUILTIN_TOOL_NAMES,
  isBuiltinToolName,
  resolveBotAvatarSet,
} from "@orkbot/contracts";
import {
  chatModelChoices,
  connectedModelChoices,
  credentialForModel,
  modelOptionKey,
  parseModelOptionKey,
  resolveSelectableModelId,
} from "@orkbot/core";
import {
  BotAvatar,
  Button,
  Input,
  NativeSelect,
  NativeSelectOption,
  SectionHeading,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  Toggle,
} from "@orkbot/ui-web";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronLeft,
  Download,
  FileText,
  Monitor,
  Repeat2,
  Settings,
  Video,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { Suspense, useEffect, useId, useRef, useState } from "react";
import { ErrorBoundary, SectionLoadFailed } from "../../components/ErrorBoundary";
import { InstructionSettings } from "../../components/InstructionSettings";
import { PagesList } from "../../components/pages/PagesList";
import { botProfilePatch } from "../../lib/bot-profile-patch";
import { thinkingLevelLabel } from "../../lib/model-catalog";
import { lazyComponent } from "../../lib/preload-recovery";
import { useSpaceQueries } from "../../lib/query";
import { errorText } from "../../lib/user-error";
import { AvatarStudioPopover } from "./avatar-studio-popover";
import { BotReplyModeSetting } from "./bot-reply-mode";
import { ChatModelPicker } from "./chat-model-picker";
import { Meetings } from "./meetings";

const ScratchpadSection = lazyComponent(() =>
  import("../ScratchpadSection").then((module) => module.ScratchpadSection),
);

const KnowledgeSection = lazyComponent(() =>
  import("../KnowledgeSection").then((module) => module.KnowledgeSection),
);

const rowLabelClass = "text-sm text-foreground";
const panelTabClass =
  "h-auto min-w-fit flex-1 flex-col gap-1.5 rounded-lg px-2 py-2 text-xs data-active:border-border motion-reduce:transition-none";

/** The advanced fields one Save sends, in the order their saved snapshot keeps them. */
function advancedValues(bot: Bot) {
  return [
    bot.modelProvider && bot.modelId
      ? modelOptionKey(bot.modelProvider, bot.modelId, bot.modelConnectionId)
      : "",
    bot.thinkingLevel ?? "",
    bot.computerMode,
    bot.memoryScope,
    bot.autoSpeak,
    bot.voiceId ?? "",
  ] as const;
}

export function ComputerModePicker({
  value,
  onChange,
  disabled = false,
}: {
  value: ComputerMode;
  onChange: (value: ComputerMode) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {BOT_COMPUTER_MODES.map((mode) => (
        <Toggle
          key={mode}
          variant="outline"
          disabled={disabled}
          pressed={value === mode}
          onPressedChange={(pressed) => {
            if (!disabled && pressed) onChange(mode);
          }}
          className="capitalize aria-pressed:border-foreground/40 aria-pressed:text-foreground"
        >
          {mode === "team" ? <Trans>Team</Trans> : <Trans>Private</Trans>}
        </Toggle>
      ))}
    </div>
  );
}

export type BotPanelTab = "computer" | "routines" | "pages" | "meetings" | "settings";

/** A bot's profile above its Computer, Routines, Pages and Advanced tabs. */
export function BotSettings({
  bot,
  tab = "settings",
  onTabChange,
  computer,
  routines,
  headerActions,
  memoryProviderConfigured,
  onSave,
  onExport,
  onClear,
  focusModel = 0,
  onOpenConnections,
  canManageWorkspace,
}: {
  bot: Bot;
  tab?: BotPanelTab;
  onTabChange?: (tab: BotPanelTab) => void;
  computer?: ReactNode;
  routines?: ReactNode;
  headerActions?: ReactNode;
  focusModel?: number;
  onOpenConnections?: () => void;
  canManageWorkspace?: boolean;
  /** Unused: the skill sections read and save the shared cached skill list. */
  onSkillsChange?: (skills: AgentSkillCatalogEntry[]) => void;
  memoryProviderConfigured: boolean;
  onSave: (patch: {
    name?: string;
    description?: string;
    instructions?: string;
    color?: string;
    avatarSet?: BotAvatarSet;
    notifyOnFinish?: boolean;
    computerMode?: ComputerMode;
    memoryScope?: "isolated" | "shared" | null;
    autoSpeak?: boolean;
    fleetManagement?: boolean;
    crossSpaceCommunication?: boolean;
    dailyCheckIns?: boolean;
    voiceId?: string | null;
    modelProvider?: string | null;
    modelId?: string | null;
    modelConnectionId?: string | null;
    thinkingLevel?: ThinkingLevel | null;
    disabledBuiltinTools?: string[];
  }) => Promise<void>;
  onExport: () => Promise<void>;
  onClear: () => void;
}) {
  const { t } = useLingui();
  const ids = useId();
  const modelRef = useRef<HTMLDivElement>(null);
  const [name, setName] = useState(bot.name);
  const savedNameRef = useRef(bot.name);
  const [description, setDescription] = useState(bot.description);
  // A roster refresh can skip replacing bots while a reorder is in flight, so
  // this prop keeps the description from when the panel opened. Later saves
  // compare against the description last saved here; otherwise a model or
  // voice change treats that stale text as an edit and overwrites instructions.
  const savedDescriptionRef = useRef(bot.description ?? "");
  const [color, setColor] = useState(bot.color);
  const [avatarSet, setAvatarSet] = useState(() => resolveBotAvatarSet(bot.avatarSet));
  const [notifyOnFinish, setNotifyOnFinish] = useState(bot.notifyOnFinish ?? true);
  const acceptedAutomatic = useRef({
    color: bot.color,
    avatarSet: resolveBotAvatarSet(bot.avatarSet),
    notifyOnFinish: bot.notifyOnFinish ?? true,
  });
  const automaticRevision = useRef({ color: 0, avatarSet: 0, notifyOnFinish: 0 });
  const [computerMode, setComputerMode] = useState(bot.computerMode);
  const [memoryScope, setMemoryScope] = useState(bot.memoryScope);
  const [autoSpeak, setAutoSpeak] = useState(bot.autoSpeak);
  const [crossSpaceCommunication, setCrossSpaceCommunication] = useState(
    bot.crossSpaceCommunication ?? true,
  );
  useEffect(
    () => setCrossSpaceCommunication(bot.crossSpaceCommunication ?? true),
    [bot.crossSpaceCommunication],
  );
  const [dailyCheckIns, setDailyCheckIns] = useState(bot.dailyCheckIns ?? true);
  useEffect(() => setDailyCheckIns(bot.dailyCheckIns ?? true), [bot.dailyCheckIns]);
  const [fleetManagement, setFleetManagement] = useState(bot.fleetManagement);
  useEffect(() => setFleetManagement(bot.fleetManagement), [bot.fleetManagement]);
  const [voiceId, setVoiceId] = useState(bot.voiceId ?? "");
  const [modelKey, setModelKey] = useState(
    bot.modelProvider && bot.modelId
      ? modelOptionKey(bot.modelProvider, bot.modelId, bot.modelConnectionId)
      : "",
  );
  const [thinkingLevel, setThinkingLevel] = useState(bot.thinkingLevel ?? "");
  const [disabledBuiltinTools, setDisabledBuiltinTools] = useState<string[]>(
    bot.disabledBuiltinTools ?? [],
  );
  // The list on screen is updated before the save returns. This stays on the
  // last list the server accepted so a rejection can undo that preview.
  const persistedDisabledToolsRef = useRef(disabledBuiltinTools);
  const serverDisabledToolsRef = useRef(disabledBuiltinTools);
  const pendingSavesRef = useRef(0);
  useEffect(() => {
    const next = bot.disabledBuiltinTools ?? [];
    if (serverDisabledToolsRef.current === next) return;
    serverDisabledToolsRef.current = next;
    persistedDisabledToolsRef.current = next;
    if (pendingSavesRef.current === 0) setDisabledBuiltinTools(next);
  }, [bot.disabledBuiltinTools]);
  // Shared with the model and voice settings, so a revisit paints at once and refreshes behind.
  const queries = useSpaceQueries();
  const meetingsStatus = useQuery(queries.meetings.status.queryOptions());
  const settingsOpen = tab === "settings";
  const refresh = { enabled: settingsOpen, refetchOnMount: "always", staleTime: 0 } as const;
  const voices = useQuery({ ...queries.voice.voices.queryOptions({ input: {} }), ...refresh }).data;
  const credentialsQuery = useQuery({ ...queries.models.credentials.queryOptions(), ...refresh });
  const catalogQuery = useQuery({ ...queries.models.list.queryOptions(), ...refresh });
  const policyQuery = useQuery({ ...queries.models.workspacePolicy.queryOptions(), ...refresh });
  useEffect(() => {
    if (focusModel && tab === "settings" && policyQuery.data) {
      modelRef.current?.scrollIntoView?.({ block: "nearest" });
      modelRef.current?.querySelector<HTMLElement>('[id$="-model"]')?.focus();
    }
  }, [tab, focusModel, policyQuery.data]);
  const meQuery = useQuery({ ...queries.me.queryOptions(), ...refresh });
  const credentials = credentialsQuery.data ?? NO_CREDENTIALS;
  const catalog = catalogQuery.data ?? NO_CATALOG;
  const me = meQuery.data ?? null;
  const canManage = canManageWorkspace ?? me?.canManageWorkspace !== false;
  const workspaceModel = policyQuery.data?.managed ? null : policyQuery.data?.policy;
  // A failed catalog load must not clear an existing thinkingLevel override on save.
  const modelMetaReady =
    credentialsQuery.data !== undefined &&
    catalogQuery.data !== undefined &&
    meQuery.data !== undefined;
  const [saving, setSaving] = useState(false);
  const [savedAdvanced, setSavedAdvanced] = useState(() => JSON.stringify(advancedValues(bot)));
  const advancedSnapshot = JSON.stringify([
    modelKey,
    thinkingLevel,
    computerMode,
    memoryScope,
    autoSpeak,
    voiceId,
  ]);
  const dirty =
    name.trim() !== savedNameRef.current.trim() ||
    advancedSnapshot !== savedAdvanced ||
    description.trim() !== savedDescriptionRef.current;
  const [error, setError] = useState<string | null>(null);
  const saveQueueRef = useRef(Promise.resolve());
  const executeSaveRef = useRef<
    (
      patchOverrides?: {
        name?: string;
        description?: string;
        color?: string;
        avatarSet?: BotAvatarSet;
        notifyOnFinish?: boolean;
        fleetManagement?: boolean;
        crossSpaceCommunication?: boolean;
        dailyCheckIns?: boolean;
        disabledBuiltinTools?: string[];
        baseDisabledBuiltinTools?: string[];
      },
      revisions?: { color: number; avatarSet: number; notifyOnFinish: number },
    ) => Promise<void>
  >(async () => undefined);
  // The panel can open on a cached bot. When a newer copy arrives, every field not edited since
  // follows it, so a later save does not send the cached values back over it. A copy that is not
  // newer (a roster read from before a save) is ignored.
  const shownBotRef = useRef(bot);
  useEffect(() => {
    if (bot.updatedAt <= shownBotRef.current.updatedAt) return;
    shownBotRef.current = bot;
    if (name.trim() === savedNameRef.current.trim()) setName(bot.name);
    savedNameRef.current = bot.name;
    if (description.trim() === savedDescriptionRef.current) setDescription(bot.description);
    savedDescriptionRef.current = bot.description ?? "";
    const accepted = acceptedAutomatic.current;
    const nextNotify = bot.notifyOnFinish ?? true;
    if (color === accepted.color) setColor(bot.color);
    const nextAvatarSet = resolveBotAvatarSet(bot.avatarSet);
    if (avatarSet === accepted.avatarSet) setAvatarSet(nextAvatarSet);
    if (notifyOnFinish === accepted.notifyOnFinish) setNotifyOnFinish(nextNotify);
    acceptedAutomatic.current = {
      color: bot.color,
      avatarSet: nextAvatarSet,
      notifyOnFinish: nextNotify,
    };
    const saved = JSON.parse(savedAdvanced) as unknown[];
    const next = advancedValues(bot);
    if (modelKey === saved[0]) setModelKey(next[0]);
    if (thinkingLevel === saved[1]) setThinkingLevel(next[1]);
    if (computerMode === saved[2]) setComputerMode(next[2]);
    if (memoryScope === saved[3]) setMemoryScope(next[3]);
    if (autoSpeak === saved[4]) setAutoSpeak(next[4]);
    if (voiceId === saved[5]) setVoiceId(next[5]);
    setSavedAdvanced(JSON.stringify(next));
  }, [bot]);

  const connectedOptions = connectedModelChoices(credentials, catalog);
  const storedModel = modelKey ? parseModelOptionKey(modelKey) : null;
  const selectedModel = storedModel
    ? {
        provider: storedModel.provider,
        connectionId: storedModel.connectionId,
        modelId: resolveSelectableModelId(catalog, storedModel.provider, storedModel.modelId),
      }
    : null;
  const selectedModelKey = selectedModel
    ? modelOptionKey(selectedModel.provider, selectedModel.modelId, selectedModel.connectionId)
    : "";

  const defaultEntry = me?.defaultModel
    ? catalogEntry(catalog, me.defaultProvider, me.defaultModel)
    : undefined;
  const modelChoices = chatModelChoices(
    connectedOptions,
    selectedModelKey,
    t`Space default`,
    defaultEntry?.images,
  );

  const effectiveProvider =
    workspaceModel?.provider ?? selectedModel?.provider ?? me?.defaultProvider ?? null;
  const effectiveModelId =
    workspaceModel?.modelId ?? selectedModel?.modelId ?? me?.defaultModel ?? null;
  const effectiveEntry =
    effectiveProvider && effectiveModelId
      ? catalog.find(
          (entry) =>
            entry.provider === effectiveProvider &&
            resolveSelectableModelId(catalog, entry.provider, entry.id) === effectiveModelId,
        )
      : undefined;
  const effectiveCredential = credentialForModel(credentials, effectiveProvider, effectiveModelId);
  const thinkingOptions = (
    effectiveCredential?.thinkingLevels ??
    effectiveEntry?.thinkingLevels ??
    []
  ).filter((level) => level !== "off");
  const defaultThinkingLevel = effectiveCredential?.thinkingLevel ?? "medium";

  async function executeSave(
    patchOverrides?: {
      name?: string;
      description?: string;
      color?: string;
      avatarSet?: BotAvatarSet;
      notifyOnFinish?: boolean;
      fleetManagement?: boolean;
      crossSpaceCommunication?: boolean;
      dailyCheckIns?: boolean;
      disabledBuiltinTools?: string[];
      baseDisabledBuiltinTools?: string[];
    },
    revisions?: { color: number; avatarSet: number; notifyOnFinish: number },
  ) {
    try {
      setSaving(true);
      setError(null);
      if (patchOverrides?.crossSpaceCommunication !== undefined) {
        await onSave({ crossSpaceCommunication: patchOverrides.crossSpaceCommunication });
        return;
      }
      if (patchOverrides?.dailyCheckIns !== undefined) {
        await onSave({ dailyCheckIns: patchOverrides.dailyCheckIns });
        return;
      }
      if (patchOverrides?.fleetManagement !== undefined) {
        await onSave({ fleetManagement: patchOverrides.fleetManagement });
        return;
      }
      const selected = selectedModel;
      const nextName = (patchOverrides?.name !== undefined ? patchOverrides.name : name).trim();
      const nextDescription = (
        patchOverrides?.description !== undefined ? patchOverrides.description : description
      ).trim();
      const nextColor = patchOverrides?.color !== undefined ? patchOverrides.color : color;
      const nextAvatarSet = patchOverrides?.avatarSet ?? avatarSet;
      const nextNotify =
        patchOverrides?.notifyOnFinish !== undefined
          ? patchOverrides.notifyOnFinish
          : notifyOnFinish;

      if (nextName) setName(nextName);
      setDescription(nextDescription);
      const patch = {
        ...(nextName && nextName !== savedNameRef.current.trim() ? { name: nextName } : {}),
        // Keep untouched profile fields off the wire.
        ...botProfilePatch(savedDescriptionRef.current, nextDescription),
        // Unchanged color stays off the wire so a legacy named value cannot fail a name save.
        ...(nextColor !== acceptedAutomatic.current.color ? { color: nextColor } : {}),
        ...(patchOverrides?.avatarSet !== undefined ||
        nextAvatarSet !== acceptedAutomatic.current.avatarSet
          ? { avatarSet: nextAvatarSet }
          : {}),
        notifyOnFinish: nextNotify,
        computerMode,
        memoryScope,
        autoSpeak,
        voiceId: voiceId || null,
        ...(policyQuery.data && !workspaceModel
          ? {
              modelProvider: selected?.provider ?? null,
              modelId: selected?.modelId ?? null,
              modelConnectionId: selected?.connectionId ?? null,
            }
          : {}),
        ...(policyQuery.data &&
        !workspaceModel &&
        modelMetaReady &&
        (thinkingOptions.length > 0 ||
          (selected?.provider ?? null) !== bot.modelProvider ||
          (selected?.modelId ?? null) !== bot.modelId)
          ? {
              thinkingLevel: thinkingOptions.length
                ? ((thinkingLevel || null) as ThinkingLevel | null)
                : null,
            }
          : {}),
      };
      const requestedTools = patchOverrides?.disabledBuiltinTools;
      const baseTools = patchOverrides?.baseDisabledBuiltinTools ?? [];
      // Preserve this edit's additions/removals against any refreshed server list.
      // Retry if a refresh arrives while the request is in flight.
      for (;;) {
        const serverTools = serverDisabledToolsRef.current;
        const nextTools =
          requestedTools === undefined
            ? undefined
            : [
                ...persistedDisabledToolsRef.current.filter(
                  (name) => !baseTools.includes(name) || requestedTools.includes(name),
                ),
                ...requestedTools.filter(
                  (name) =>
                    !baseTools.includes(name) && !persistedDisabledToolsRef.current.includes(name),
                ),
              ];
        // Unrelated saves omit the list, preserving changes from other sessions.
        await onSave({
          ...patch,
          ...(nextTools !== undefined ? { disabledBuiltinTools: nextTools } : {}),
        });
        if (nextTools === undefined) break;
        if (
          serverTools !== serverDisabledToolsRef.current &&
          !sameStringList(nextTools, serverDisabledToolsRef.current)
        )
          continue;
        persistedDisabledToolsRef.current = nextTools;
        break;
      }
      acceptedAutomatic.current = {
        color: nextColor,
        avatarSet: nextAvatarSet,
        notifyOnFinish: nextNotify,
      };
      if (nextName) savedNameRef.current = nextName;
      savedDescriptionRef.current = nextDescription;
      setSavedAdvanced(
        JSON.stringify([modelKey, thinkingLevel, computerMode, memoryScope, autoSpeak, voiceId]),
      );
    } catch (err) {
      if (
        patchOverrides?.color !== undefined &&
        revisions?.color === automaticRevision.current.color
      )
        setColor(acceptedAutomatic.current.color);
      if (
        patchOverrides?.avatarSet !== undefined &&
        revisions?.avatarSet === automaticRevision.current.avatarSet
      )
        setAvatarSet(acceptedAutomatic.current.avatarSet);
      if (
        patchOverrides?.notifyOnFinish !== undefined &&
        revisions?.notifyOnFinish === automaticRevision.current.notifyOnFinish
      )
        setNotifyOnFinish(acceptedAutomatic.current.notifyOnFinish);
      if (patchOverrides?.crossSpaceCommunication !== undefined)
        setCrossSpaceCommunication(!patchOverrides.crossSpaceCommunication);
      if (patchOverrides?.dailyCheckIns !== undefined)
        setDailyCheckIns(!patchOverrides.dailyCheckIns);
      if (patchOverrides?.fleetManagement !== undefined)
        setFleetManagement(!patchOverrides.fleetManagement);
      setError(errorText(err, t`Could not save`));
    } finally {
      pendingSavesRef.current -= 1;
      if (pendingSavesRef.current === 0) {
        setDisabledBuiltinTools([...persistedDisabledToolsRef.current]);
      }
      setSaving(pendingSavesRef.current > 0);
    }
  }
  executeSaveRef.current = executeSave;

  function disableBuiltinTool(raw: string) {
    const name = raw.trim();
    if (!name) return;
    if (!isBuiltinToolName(name)) return;
    setError(null);
    if (disabledBuiltinTools.includes(name)) return;
    const next = [...disabledBuiltinTools, name];
    setDisabledBuiltinTools(next);
    void enqueueSave({ disabledBuiltinTools: next });
  }

  function enqueueSave(patchOverrides?: {
    name?: string;
    description?: string;
    color?: string;
    avatarSet?: BotAvatarSet;
    notifyOnFinish?: boolean;
    fleetManagement?: boolean;
    crossSpaceCommunication?: boolean;
    dailyCheckIns?: boolean;
    disabledBuiltinTools?: string[];
  }) {
    if (!canManage) return Promise.resolve();
    // Serialize full-object auto-saves so an older in-flight request cannot
    // finish after a newer one and clobber fields. Always call through a ref so
    // queued work reads the latest field values, not a stale render closure.
    pendingSavesRef.current += 1;
    if (patchOverrides?.color !== undefined) automaticRevision.current.color += 1;
    if (patchOverrides?.avatarSet !== undefined) automaticRevision.current.avatarSet += 1;
    if (patchOverrides?.notifyOnFinish !== undefined) automaticRevision.current.notifyOnFinish += 1;
    const revisions = { ...automaticRevision.current };
    const queuedPatch =
      patchOverrides?.disabledBuiltinTools === undefined
        ? patchOverrides
        : {
            ...patchOverrides,
            baseDisabledBuiltinTools: [...persistedDisabledToolsRef.current],
          };
    saveQueueRef.current = saveQueueRef.current
      .catch(() => undefined)
      .then(() => executeSaveRef.current(queuedPatch, revisions));
    return saveQueueRef.current;
  }

  const isComputerTab = tab === "computer";

  return (
    <div data-testid="bot-settings" className="min-w-0">
      {isComputerTab ? (
        <div>
          <div className="mb-4 flex items-center justify-between gap-3">
            <span className="min-w-0 truncate text-[13.5px] text-muted-foreground" dir="auto">
              {t`${name}’s computer`}
            </span>
            <div className="flex shrink-0 items-center gap-1 text-muted-foreground">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t`Bot settings`}
                data-testid="bot-panel-settings-button"
                onClick={() => onTabChange?.("settings")}
                className="text-muted-foreground hover:text-foreground"
              >
                <Settings size={16} strokeWidth={1.6} aria-hidden="true" />
              </Button>
              {headerActions}
            </div>
          </div>
          {computer}
          <div className="mt-7 mb-2.5 text-[14px] text-muted-foreground">
            <Trans>Routines</Trans>
          </div>
          {routines}
        </div>
      ) : null}
      <div className={isComputerTab ? "hidden" : undefined} hidden={isComputerTab}>
        <div
          data-testid="bot-profile-header"
          className="mb-5 flex min-w-0 items-center gap-3 rounded-2xl border border-border/60 bg-card p-3"
        >
          <div className="shrink-0">
            {canManage ? (
              <AvatarStudioPopover
                value={color}
                identity={bot.id}
                avatarSeed={bot.avatarSeed}
                status={bot.status}
                size={56}
                avatarSet={avatarSet}
                onChange={(newColor, nextAvatarSet) => {
                  setColor(newColor);
                  if (nextAvatarSet !== undefined) setAvatarSet(nextAvatarSet);
                  void enqueueSave({
                    color: newColor,
                    ...(nextAvatarSet !== undefined ? { avatarSet: nextAvatarSet } : {}),
                  });
                }}
              />
            ) : (
              <BotAvatar
                color={color}
                identity={bot.id}
                avatarSeed={bot.avatarSeed}
                status={bot.status}
                size={56}
                avatarSet={avatarSet}
              />
            )}
          </div>
          <div className="min-w-0 flex-1">
            {canManage ? (
              <InlineProfileField
                label={t`Name`}
                editLabel={t`Edit name`}
                value={name}
                maxLength={BOT_NAME_MAX_LENGTH}
                className="text-start text-lg font-semibold leading-snug tracking-tight"
                onCommit={(value) => {
                  if (!value.trim()) return;
                  setName(value.trim());
                  void enqueueSave({ name: value });
                }}
              />
            ) : (
              <span
                className="block min-w-0 max-w-full break-words px-2 text-start text-lg font-semibold leading-snug tracking-tight"
                dir="auto"
              >
                {name}
              </span>
            )}
          </div>
          {onTabChange || headerActions ? (
            <div className="flex shrink-0 items-center gap-0.5 self-start">
              {onTabChange ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t`Back to computer`}
                  onClick={() => onTabChange("computer")}
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                >
                  <ChevronLeft size={17} strokeWidth={1.8} aria-hidden="true" />
                </Button>
              ) : null}
              {headerActions}
            </div>
          ) : null}
        </div>
        <Tabs value={tab} onValueChange={(next) => onTabChange?.(next as BotPanelTab)}>
          <TabsList
            aria-label={name}
            className="h-auto! w-full justify-start gap-1 overflow-x-auto rounded-xl bg-muted/50 p-1"
          >
            <TabsTrigger value="computer" className={panelTabClass}>
              <Monitor aria-hidden="true" className="size-4" />
              <Trans>Computer</Trans>
            </TabsTrigger>
            <TabsTrigger value="routines" className={panelTabClass}>
              <Repeat2 aria-hidden="true" className="size-4" />
              <Trans>Routines</Trans>
            </TabsTrigger>
            <TabsTrigger value="pages" className={panelTabClass}>
              <FileText aria-hidden="true" className="size-4" />
              <Trans>Pages</Trans>
            </TabsTrigger>
            {meetingsStatus.data?.enabled ? (
              <TabsTrigger value="meetings" className={panelTabClass}>
                <Video aria-hidden="true" className="size-4" />
                <Trans>Meetings</Trans>
              </TabsTrigger>
            ) : null}
            <TabsTrigger value="settings" className={panelTabClass}>
              <Settings aria-hidden="true" className="size-4" />
              <Trans>Advanced</Trans>
            </TabsTrigger>
          </TabsList>
          <TabsContent value="computer" className="pt-4">
            {isComputerTab ? null : computer}
          </TabsContent>
          <TabsContent value="routines" className="pt-4">
            {isComputerTab ? null : routines}
          </TabsContent>
          <TabsContent value="pages" className="pt-4">
            {tab === "pages" ? <PagesList botId={bot.id} canManageWorkspace={canManage} /> : null}
          </TabsContent>
          <TabsContent value="meetings" className="pt-4">
            {tab === "meetings" ? <Meetings key={bot.id} botId={bot.id} /> : null}
          </TabsContent>
          {/* Stays mounted so scratchpad and knowledge drafts survive a tab switch. */}
          <TabsContent value="settings" keepMounted data-testid="bot-settings-advanced">
            {!canManage ? (
              <p className="mt-4 rounded-xl bg-muted/50 px-4 py-3 text-[13px] text-muted-foreground">
                <Trans>Workspace settings for this bot are managed by workspace admins.</Trans>
              </p>
            ) : null}
            <section className="mt-6">
              <SectionHeading variant="label" className="mb-2">
                <Trans>Notifications</Trans>
              </SectionHeading>
              <div className="flex items-center justify-between gap-3 rounded-xl bg-muted/50 p-4">
                <div>
                  <label
                    htmlFor={`${ids}-notify-finish`}
                    id={`${ids}-notify-finish-label`}
                    className="text-sm"
                  >
                    <Trans>When it finishes or needs input</Trans>
                  </label>
                </div>
                <Switch
                  id={`${ids}-notify-finish`}
                  checked={notifyOnFinish}
                  disabled={!canManage}
                  aria-labelledby={`${ids}-notify-finish-label`}
                  onCheckedChange={(checked) => {
                    setNotifyOnFinish(checked);
                    void enqueueSave({ notifyOnFinish: checked });
                  }}
                />
              </div>
            </section>
            <ErrorBoundary fallback={<SectionLoadFailed />}>
              <Suspense fallback={null}>
                <ScratchpadSection botId={bot.id} />
              </Suspense>
            </ErrorBoundary>
            <ErrorBoundary fallback={<SectionLoadFailed />}>
              <Suspense fallback={null}>
                <KnowledgeSection botId={bot.id} canManageWorkspace={canManage} />
              </Suspense>
            </ErrorBoundary>
            <div className="space-y-6 pt-6">
              <div ref={modelRef}>
                <div className="mb-2 flex items-center justify-between text-xs font-medium text-muted-foreground pe-1">
                  <Trans>Model</Trans>
                  {onOpenConnections && canManage ? (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t`Model connections`}
                      onClick={onOpenConnections}
                    >
                      <Settings className="size-4" />
                    </Button>
                  ) : null}
                </div>
                <div className="rounded-xl bg-muted/50 p-4 space-y-3">
                  <div className="flex min-h-11 items-center justify-between gap-3">
                    <label htmlFor={`${ids}-model`} className="sr-only">
                      <Trans>Model</Trans>
                    </label>
                    {workspaceModel ? (
                      <div className="min-w-0 w-full text-sm">
                        <span>
                          {workspaceModel.provider} · {workspaceModel.modelId}
                        </span>
                        <p className="mt-1 text-muted-foreground">
                          <Trans>
                            Everyone in this workspace uses the model selected by the owner.
                          </Trans>
                        </p>
                      </div>
                    ) : !canManage ? (
                      <div className="min-w-0 w-full text-sm text-foreground">
                        {effectiveProvider && effectiveModelId
                          ? `${effectiveProvider} · ${effectiveModelId}`
                          : t`Space default`}
                      </div>
                    ) : policyQuery.data ? (
                      <div className="min-w-0 w-full [&>div]:mt-0 [&>button]:mt-0">
                        <ChatModelPicker
                          id={`${ids}-model`}
                          choices={modelChoices}
                          value={selectedModelKey}
                          onChange={(key) => {
                            setModelKey(key);
                            setThinkingLevel("");
                          }}
                        />
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        <Trans>Loading workspace model…</Trans>
                      </p>
                    )}
                  </div>
                  {!workspaceModel && policyQuery.data && thinkingOptions.length ? (
                    <label
                      htmlFor={`${ids}-thinking`}
                      className="flex min-h-11 items-center justify-between gap-3 text-sm text-foreground"
                    >
                      <Trans>Thinking</Trans>
                      <NativeSelect
                        id={`${ids}-thinking`}
                        className="max-w-2/3"
                        disabled={!canManage}
                        value={thinkingLevel}
                        onChange={(event) => setThinkingLevel(event.target.value)}
                      >
                        <NativeSelectOption value="">
                          {t`Default (${thinkingLevelLabel(defaultThinkingLevel)})`}
                        </NativeSelectOption>
                        {thinkingOptions.map((level) => (
                          <NativeSelectOption key={level} value={level}>
                            {thinkingLevelLabel(level)}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    </label>
                  ) : null}
                </div>
              </div>
              {bot.replyMode !== undefined ? (
                <BotReplyModeSetting
                  key={`${bot.spaceId}:${bot.id}`}
                  bot={bot}
                  disabled={!canManage}
                />
              ) : null}
              <SettingsGroup label={t`Computer`} plain>
                <ComputerModePicker
                  value={computerMode}
                  onChange={setComputerMode}
                  disabled={!canManage}
                />
                {memoryProviderConfigured ? (
                  <div className="mt-4 text-sm text-foreground">
                    <Trans>Memory scope</Trans>
                    <div className="mt-2 flex gap-2">
                      {(
                        [
                          { value: null, label: t`Inherit default` },
                          { value: "isolated" as const, label: t`Isolated` },
                          { value: "shared" as const, label: t`Shared` },
                        ] satisfies Array<{ value: "isolated" | "shared" | null; label: string }>
                      ).map((option) => (
                        <Toggle
                          key={option.label}
                          variant="outline"
                          size="sm"
                          disabled={!canManage}
                          pressed={memoryScope === option.value}
                          onPressedChange={(pressed) => {
                            if (canManage && pressed) setMemoryScope(option.value);
                          }}
                          className="flex-1 aria-pressed:border-foreground/40 aria-pressed:text-foreground"
                        >
                          {option.label}
                        </Toggle>
                      ))}
                    </div>
                  </div>
                ) : null}
              </SettingsGroup>
              <SettingsGroup label={t`Voice`}>
                <label
                  htmlFor={`${ids}-auto-speak`}
                  className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-sm text-foreground"
                >
                  <span className={rowLabelClass}>
                    <Trans>Read replies aloud</Trans>
                  </span>
                  <Switch
                    id={`${ids}-auto-speak`}
                    checked={autoSpeak}
                    disabled={!canManage}
                    onCheckedChange={(checked) => setAutoSpeak(checked)}
                  />
                </label>
                {voices?.length ? (
                  <label
                    htmlFor={`${ids}-voice`}
                    className="flex min-h-11 items-center justify-between gap-3 text-sm text-foreground"
                  >
                    <Trans>Voice</Trans>
                    <NativeSelect
                      id={`${ids}-voice`}
                      className="max-w-2/3"
                      disabled={!canManage}
                      value={voiceId}
                      onChange={(event) => setVoiceId(event.target.value)}
                    >
                      <NativeSelectOption value="">{t`Account default`}</NativeSelectOption>
                      {voices.map((voice) => (
                        <NativeSelectOption key={voice.id} value={voice.id}>
                          {voice.label}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </label>
                ) : null}
              </SettingsGroup>
              <SettingsGroup label={t`Permissions`}>
                <div className="flex min-h-11 items-center justify-between gap-3 text-sm">
                  <label htmlFor={`${ids}-daily-check-ins`} className={rowLabelClass}>
                    <Trans>Daily check-ins on unfinished work</Trans>
                  </label>
                  <Switch
                    id={`${ids}-daily-check-ins`}
                    checked={dailyCheckIns}
                    disabled={saving || !canManage}
                    onCheckedChange={(checked) => {
                      setDailyCheckIns(checked);
                      void enqueueSave({ dailyCheckIns: checked });
                    }}
                  />
                </div>
                <div className="flex min-h-11 items-center justify-between gap-3 text-sm">
                  <label htmlFor={`${ids}-cross-space`} className={rowLabelClass}>
                    <Trans>Allow cross-space bot communication</Trans>
                  </label>
                  <Switch
                    id={`${ids}-cross-space`}
                    checked={crossSpaceCommunication}
                    disabled={saving || !canManage}
                    onCheckedChange={(checked) => {
                      setCrossSpaceCommunication(checked);
                      void enqueueSave({ crossSpaceCommunication: checked });
                    }}
                  />
                </div>
                <div className="flex min-h-11 items-center justify-between gap-3 text-sm">
                  <label htmlFor={`${ids}-fleet-management`} className={rowLabelClass}>
                    <Trans>Manage other bots</Trans>
                  </label>
                  <Switch
                    id={`${ids}-fleet-management`}
                    checked={fleetManagement}
                    disabled={saving || !canManage}
                    onCheckedChange={(checked) => {
                      setFleetManagement(checked);
                      void enqueueSave({ fleetManagement: checked });
                    }}
                  />
                </div>
              </SettingsGroup>
              <InstructionSettings key={bot.id} bot={bot} canManageWorkspace={canManage} />
              <SettingsGroup label={t`How other bots see it`} plain>
                <Textarea
                  id={`${ids}-description`}
                  aria-label={t`How other bots see it`}
                  value={description}
                  maxLength={BOT_DESCRIPTION_MAX_LENGTH}
                  readOnly={!canManage}
                  onChange={(e) => setDescription(e.target.value)}
                  onBlur={() => {
                    if (canManage) void enqueueSave();
                  }}
                  placeholder={t`What this bot is for`}
                  rows={2}
                  className="min-h-16 max-h-96 resize-none field-sizing-content"
                />
              </SettingsGroup>
              <SettingsGroup label={t`Tools`} plain>
                <section data-testid="bot-settings-tools">
                  <div className="space-y-2 [&>*]:mt-0">
                    {canManage ? (
                      <div>
                        <NativeSelect
                          id={`${ids}-disabled-tools`}
                          aria-label={t`Disable a tool`}
                          value=""
                          onChange={(event) => disableBuiltinTool(event.target.value)}
                          className="w-full"
                        >
                          <NativeSelectOption value="">{t`Disable a tool`}</NativeSelectOption>
                          {BUILTIN_TOOL_NAMES.filter(
                            (name) => !disabledBuiltinTools.includes(name),
                          ).map((name) => (
                            <NativeSelectOption key={name} value={name}>
                              {humanizeTool(name)}
                            </NativeSelectOption>
                          ))}
                        </NativeSelect>
                      </div>
                    ) : disabledBuiltinTools.length === 0 ? (
                      <p className="text-[13px] text-muted-foreground">
                        <Trans>All built-in tools enabled</Trans>
                      </p>
                    ) : null}
                    {disabledBuiltinTools.map((toolName) => (
                      <div
                        key={toolName}
                        className="flex min-h-11 items-center justify-between gap-3 text-sm"
                      >
                        <span>{humanizeTool(toolName)}</span>
                        {canManage ? (
                          <Button
                            id={`${ids}-disabled-${toolName}`}
                            variant="ghost"
                            size="icon-xs"
                            aria-label={t`Enable ${humanizeTool(toolName)}`}
                            title={t`Enable ${humanizeTool(toolName)}`}
                            onClick={() => {
                              const next = disabledBuiltinTools.filter(
                                (entry) => entry !== toolName,
                              );
                              setDisabledBuiltinTools(next);
                              void enqueueSave({ disabledBuiltinTools: next });
                            }}
                          >
                            <X className="size-4" />
                          </Button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </section>
              </SettingsGroup>
              <div className="overflow-hidden rounded-xl bg-muted/50 px-4">
                <button
                  type="button"
                  className="flex min-h-12 w-full items-center justify-between text-sm"
                  onClick={() => {
                    setError(null);
                    onExport().catch((err: unknown) => setError(errorText(err)));
                  }}
                >
                  <Trans>Export</Trans>
                  <Download className="size-4 text-muted-foreground" />
                </button>
                {canManage ? (
                  <button
                    type="button"
                    className="min-h-12 w-full border-t border-border text-start text-sm text-destructive"
                    onClick={onClear}
                  >
                    <Trans>Clear conversation</Trans>
                  </button>
                ) : null}
              </div>
            </div>
            {canManage && dirty ? (
              <Button
                className="sticky bottom-0 mt-5 w-full"
                disabled={saving}
                onClick={() => {
                  void enqueueSave({
                    name,
                    description,
                    color,
                    notifyOnFinish,
                  });
                }}
              >
                <Trans>Save</Trans>
              </Button>
            ) : null}
          </TabsContent>
        </Tabs>
        {error ? <p className="mt-2 text-[13px] text-destructive">{error}</p> : null}
      </div>
    </div>
  );
}

const NO_CREDENTIALS: never[] = [];
const NO_CATALOG: ModelCatalogEntry[] = [];

function sameStringList(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

function catalogEntry(
  catalog: ModelCatalogEntry[],
  provider: string | null | undefined,
  modelId: string,
) {
  if (!provider) return undefined;
  return catalog.find((entry) => entry.provider === provider && entry.id === modelId);
}

function InlineProfileField({
  label,
  editLabel,
  value,
  maxLength,
  className,
  onCommit,
}: {
  label: string;
  editLabel: string;
  value: string;
  maxLength: number;
  className: string;
  onCommit: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const cancelled = useRef(false);
  function commit() {
    if (cancelled.current) return;
    setEditing(false);
    if (draft.trim() !== value.trim()) onCommit(draft);
  }
  return editing ? (
    <Input
      autoFocus
      aria-label={label}
      value={draft}
      maxLength={maxLength}
      className={`h-auto border-transparent bg-transparent p-0 shadow-none ${className}`}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          if (event.key === "Escape") event.stopPropagation();
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
        if (event.key === "Escape") {
          cancelled.current = true;
          setEditing(false);
        }
      }}
    />
  ) : (
    <button
      type="button"
      aria-label={editLabel}
      className={`min-w-0 max-w-full cursor-text break-words rounded px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring ${className}`}
      onClick={() => {
        cancelled.current = false;
        setDraft(value);
        setEditing(true);
      }}
    >
      {value}
    </button>
  );
}

/** `plain` drops the card for a section whose single control already draws its own frame. */
function SettingsGroup({
  label,
  plain = false,
  children,
}: {
  label: string;
  plain?: boolean;
  children: ReactNode;
}) {
  return (
    <section>
      <SectionHeading variant="label" className="mb-2">
        {label}
      </SectionHeading>
      <div className={`space-y-3 [&>*]:mt-0 ${plain ? "" : "rounded-xl bg-muted/50 p-4"}`}>
        {children}
      </div>
    </section>
  );
}
function humanizeTool(name: string) {
  const words = name.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
