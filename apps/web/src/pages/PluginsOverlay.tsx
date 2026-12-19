// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// Inherited Apache material is preserved; neutral integration settings follow LICENSE.md.

import { Plural, Trans, useLingui } from "@lingui/react/macro";
import type {
  CapabilityInstall,
  Connection,
  ConnectionCatalogItem,
  IntegrationCatalogResult,
  IntegrationCatalogSurface,
  IntegrationPermissionMode,
  ManagedIntegrationsOverview,
  McpServer,
  PluginMarketplaceEntry,
  SourcePreset,
} from "@orkbot/contracts";
import {
  CONNECTION_LABEL_MAX_LENGTH,
  isIntegrationToolAllowed,
  MCP_OAUTH_CLIENT_REQUIRED,
  normalizeIntegrationAllowedTools,
  normalizeIntegrationPermissionMode,
  organizationIntegrationsUrl,
  PluginPreviewSchema,
  SUBMIT_PLUGIN_URL,
} from "@orkbot/contracts";
import type { PluginCategory, SourceKind } from "@orkbot/core";
import {
  buildFeaturedConnectorTiles,
  CONNECTION_CATALOG_PAGE_SIZE,
  catalogItemAccounts,
  catalogItemConnectionState,
  catalogItemKey,
  connectCatalogItem,
  connectionCatalogState,
  filterConnectionCatalogItems,
  humanizeToolName,
  installedPluginParts,
  isCatalogItemConnected,
  isRecommendedPlugin,
  managedAppFor,
  matchesPluginQuery,
  matchesWordPrefixes,
  mergeConnectionCatalog,
  OTHER_PLUGINS,
  PLUGIN_CATEGORIES,
  sourceInstallIntent,
} from "@orkbot/core";
import { fetchFresh, writeSaved } from "@orkbot/core/query";
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Disclosure,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  NativeSelect,
  NativeSelectOption,
  SectionHeading,
  Spinner,
  Textarea,
} from "@orkbot/ui-web";
import { queryOptions, skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, Plus, X } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AccountPermissionsControl } from "../components/integrations/account-permissions";
import type { AgentAccess } from "../components/integrations/agent-access";
import { AgentAccessControl } from "../components/integrations/agent-access";
import { EMAIL_BRAND_COLORS } from "../components/integrations/brand-colors";
import { IntegrationSetup } from "../components/integrations/IntegrationSetup";
import { ManagedIntegrationBrandIcon } from "../components/integrations/ManagedIntegrationBrandIcon";
import type {
  ManagedIntegrationId,
  ManagedIntegrationPreset,
} from "../components/integrations/managed-integration-presets";
import {
  findManagedIntegrationPreset,
  matchesManagedIntegrationQuery,
  resolveVisibleManagedPresets,
} from "../components/integrations/managed-integration-presets";
import type {
  ManagedAppLink,
  PluginSelection,
} from "../components/integrations/plugin-marketplace";
import {
  mcpServerReady,
  PluginDetail,
  PluginLogo,
  PluginRow,
  pluginSelection,
  ROW_HOVER,
} from "../components/integrations/plugin-marketplace";
import { McpServerIcon, RemoteMcpBrandIcon } from "../components/integrations/RemoteMcpBrandIcon";
import type {
  CuratedRemoteMcpId,
  CuratedRemoteMcpPreset,
} from "../components/integrations/remote-mcp-presets";
import {
  CURATED_REMOTE_MCP_PRESETS,
  findCuratedPresetForServer,
  findServersForCuratedPreset,
  matchesCuratedMcpQuery,
  mcpServerSiteOrigin,
  nextPresetAccountIdentity,
} from "../components/integrations/remote-mcp-presets";
import {
  AvailabilityControl,
  AvailabilityLabel,
  reachesOtherSpaces,
  useOwnSpaces,
} from "../components/integrations/space-availability";
import { McpServerHealthLine } from "../components/McpServerHealthLine";
import { connectedAppMarks } from "../lib/connected-apps";
import { desktopBridge } from "../lib/desktop";
import { connectMcpOauth } from "../lib/mcp-connect";
import { optionalCatalogFeedProbe } from "../lib/optional-catalog-feed";
import { useSpaceQueries } from "../lib/query";
import type { RpcClient } from "../lib/rpc";
import { captureRpcContext } from "../lib/rpc";
import { errorCode, errorText } from "../lib/user-error";

function ConnectorIcon({ name, logo }: { name: string; logo?: string | null }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [logo]);
  return logo && !failed ? (
    <img
      src={logo}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className="h-9 w-9 shrink-0 rounded-xl bg-accent object-contain"
    />
  ) : (
    <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-accent text-sm font-semibold text-foreground">
      {name[0]?.toUpperCase()}
    </div>
  );
}

function EmailBrandIcon() {
  return (
    <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-sky-500/15">
      <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
        <rect x="2" y="4" width="20" height="16" rx="3" fill={EMAIL_BRAND_COLORS.envelope} />
        <path
          d="M2 7.5 12 14l10-6.5V7a3 3 0 0 0-3-3H5a3 3 0 0 0-3 3v.5Z"
          fill={EMAIL_BRAND_COLORS.flap}
        />
        <path
          d="m4.5 6.8 7.5 4.9 7.5-4.9"
          fill="none"
          stroke={EMAIL_BRAND_COLORS.crease}
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

function BrandMark({
  name,
  logo,
  presetId,
  managedId,
  endpoint,
}: {
  name: string;
  logo?: string | null;
  presetId?: CuratedRemoteMcpId;
  managedId?: ManagedIntegrationId;
  endpoint?: string | null;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [logo]);
  if (managedId) return <ManagedIntegrationBrandIcon id={managedId} size="sm" />;
  if (presetId) return <RemoteMcpBrandIcon id={presetId} size="sm" />;
  if (logo && !failed) {
    return (
      <img
        src={logo}
        alt=""
        onError={() => setFailed(true)}
        className="h-6 w-6 rounded-lg bg-favicon-plate object-contain p-0.5"
      />
    );
  }
  if (endpoint) {
    return <McpServerIcon server={{ name, slug: "", endpoint, installId: null }} size="sm" />;
  }
  return (
    <span className="grid h-6 w-6 place-items-center rounded-lg border border-border/60 bg-accent text-[11px] font-semibold text-foreground">
      {name[0]?.toUpperCase()}
    </span>
  );
}

type OverlayView = "browse" | "manage" | "github" | "source" | "browseMcp" | "domain" | "request";

type McpDetailTarget =
  | {
      kind: "preset";
      presetId: CuratedRemoteMcpId;
      serverId?: string;
      startAddAccount?: boolean;
      returnTo: OverlayView;
    }
  | { kind: "server"; serverId: string; returnTo: OverlayView };

const MCP_TOOLS_PREVIEW_LIMIT = 20;

const NO_CATALOG: ConnectionCatalogItem[] = [];
const NO_CONNECTIONS: Connection[] = [];
const NO_SOURCES: CapabilityInstall[] = [];
const NO_PLUGINS: PluginMarketplaceEntry[] = [];
const SECTION_SIZE = 6;
const CHIP_COUNT = 6;
const PLUGIN_PAGE_SIZE = 24;

/** "GMAIL_SEND_EMAIL" under Gmail reads as "Send email": the app is already the page title. */
function toolLabel(name: string, item: ConnectionCatalogItem) {
  const prefix = `${item.slug}_`;
  const bare = name.toLowerCase().startsWith(prefix.toLowerCase())
    ? name.slice(prefix.length)
    : name;
  return humanizeToolName(bare);
}

/** "notion_search" under Notion reads as "Search"; keep raw name beside it. */
function mcpToolLabel(name: string, slug?: string) {
  let bare = name;
  if (slug) {
    const escaped = slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    bare = bare.replace(new RegExp(`^${escaped}[_-]+`, "i"), "");
  }
  return humanizeToolName(bare || name);
}

function mcpServerAuthLabel(server: McpServer) {
  if (!server.enabled) return <Trans>Disabled</Trans>;
  if (server.oauthStatus === "reconnect") return <Trans>OAuth expired</Trans>;
  if (server.oauthStatus === "connected") return <Trans>OAuth connected</Trans>;
  if (server.hasSecret) return <Trans>Credential saved</Trans>;
  return <Trans>No auth</Trans>;
}

function markConnected(
  items: ConnectionCatalogItem[],
  connectorId: string,
  slug: string,
  connected: boolean,
) {
  return items.map((entry) =>
    entry.connectorId === connectorId && entry.slug === slug ? { ...entry, connected } : entry,
  );
}

export function PluginsOverlay({
  onConnectedAppsChange,
  onClose,
  onOpenMcp,
  onOpenMail,
  onOpenOrgMail,
  activeBotId,
  canManageWorkspace = true,
  sharedWorkspace = false,
}: {
  onConnectedAppsChange?: (apps: ReturnType<typeof connectedAppMarks>) => void;
  onClose: () => void;
  onOpenMcp?: (serverId?: string) => void;
  onOpenMail?: () => void;
  onOpenOrgMail?: () => void;
  activeBotId?: string;
  canManageWorkspace?: boolean;
  sharedWorkspace?: boolean;
}) {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(CONNECTION_CATALOG_PAGE_SIZE);
  // Only accounts whose label is being edited; the rest follow the saved name.
  const [labelDrafts, setLabelDrafts] = useState<Record<string, string>>({});
  const [sourcePresetId, setSourcePresetId] = useState<string | null>(null);
  const sourceFormGeneration = useRef(0);
  const sourceRevision = useRef(0);
  const sourceOwner = useRef<ReturnType<typeof captureRpcContext> | null>(null);
  const presetsOwner = useRef<ReturnType<typeof captureRpcContext> | null>(null);
  const mounted = useRef(true);
  const [sourceKind, setSourceKind] = useState<SourceKind | null>(null);
  const [sourceName, setSourceName] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [credential, setCredential] = useState("");
  const [authType, setAuthType] = useState<"none" | "bearer" | "header">("bearer");
  const [authName, setAuthName] = useState("x-api-key");
  const [pending, setPending] = useState<string | null>(null);
  const [confirmingSource, setConfirmingSource] = useState<string | null>(null);
  const spaceCount = useOwnSpaces().length;
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [sourceHint, setSourceHint] = useState<string | null>(null);
  const [catalogFeedQuery, setCatalogFeedQuery] = useState("");
  const [catalogFeedResults, setCatalogFeedResults] = useState<IntegrationCatalogResult[]>([]);
  const [catalogFeedError, setCatalogFeedError] = useState<string | null>(null);
  const [catalogFeedPending, setCatalogFeedPending] = useState(false);
  const [catalogFeedSearched, setCatalogFeedSearched] = useState(false);
  const [requestName, setRequestName] = useState("");
  const [requestDetails, setRequestDetails] = useState("");
  const [requestPending, setRequestPending] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [requestSentName, setRequestSentName] = useState<string | null>(null);
  const [orgIntegrationsUrl, setOrgIntegrationsUrl] = useState<string | null>(null);
  const [managedOverview, setManagedOverview] = useState<
    ManagedIntegrationsOverview | null | undefined
  >(undefined);
  const [managedBusy, setManagedBusy] = useState<string | null>(null);
  const [managedConnectingProvider, setManagedConnectingProvider] =
    useState<ManagedIntegrationId | null>(null);
  const [managedError, setManagedError] = useState<string | null>(null);
  const [managedDetail, setManagedDetail] = useState<{
    id: ManagedIntegrationId;
    returnTo: OverlayView;
  } | null>(null);
  const [curatedMcpBusy, setCuratedMcpBusy] = useState<string | null>(null);
  const [curatedMcpErrors, setCuratedMcpErrors] = useState<Record<string, string>>({});
  const [showAllCuratedMcp, setShowAllCuratedMcp] = useState(false);
  const [mcpDetail, setMcpDetail] = useState<McpDetailTarget | null>(null);
  const [mcpDetailSecret, setMcpDetailSecret] = useState("");
  const [updatingKeyServerId, setUpdatingKeyServerId] = useState<string | null>(null);
  const [addingMcpAccount, setAddingMcpAccount] = useState(false);
  const [newMcpAccountName, setNewMcpAccountName] = useState("");
  const [mcpAccountNameDrafts, setMcpAccountNameDrafts] = useState<Record<string, string>>({});
  const [mcpToolQuery, setMcpToolQuery] = useState("");
  const [showAllMcpTools, setShowAllMcpTools] = useState(false);
  const [mcpDetailBusy, setMcpDetailBusy] = useState<string | null>(null);
  const [mcpDetailError, setMcpDetailError] = useState<string | null>(null);
  const [confirmRemoveMcpId, setConfirmRemoveMcpId] = useState<string | null>(null);
  const [view, setView] = useState<OverlayView>("browse");
  // Where a source form returns: the domain search that prefilled it, or browse.
  const [sourceBack, setSourceBack] = useState<OverlayView>("browse");
  const [plugin, setPlugin] = useState<PluginSelection | null>(null);
  const [category, setCategory] = useState<string | null>(null);
  const [pluginCount, setPluginCount] = useState(PLUGIN_PAGE_SIZE);
  const [gitSource, setGitSource] = useState("");
  const [detailKey, setDetailKey] = useState<{
    connectorId: string;
    slug: string;
  } | null>(null);
  const connectionAttempt = useRef<AbortController | null>(null);
  const queries = useSpaceQueries();
  const organizationManagementQuery = useQuery(queries.serverAI.status.queryOptions());
  const canManageOrganization = organizationManagementQuery.data?.canManageServer === true;
  const queryClient = useQueryClient();
  const mcpOptions = queries.mcp.servers.list.queryOptions();
  const mcpQuery = useQuery(mcpOptions);
  const botsOptions = queries.bots.list.queryOptions();
  const botsQuery = useQuery(botsOptions);
  const allAssignmentsOptions = queries.mcp.assignments.all.queryOptions();
  const allAssignmentsQuery = useQuery(allAssignmentsOptions);
  const mailAccountsQuery = useQuery(queries.mail.accounts.list.queryOptions());
  const modelPolicyQuery = useQuery(queries.models.workspacePolicy.queryOptions());
  const bots = useMemo(
    () => (Array.isArray(botsQuery.data) ? botsQuery.data.filter((bot) => !bot.archivedAt) : []),
    [botsQuery.data],
  );
  const allAssignments = Array.isArray(allAssignmentsQuery.data) ? allAssignmentsQuery.data : [];
  const allAssignmentsReady = allAssignmentsQuery.isSuccess && !allAssignmentsQuery.isFetching;
  const mailAccounts = Array.isArray(mailAccountsQuery.data) ? mailAccountsQuery.data : [];
  const personalMailAccounts = mailAccounts.filter(
    (account) => (account.scope ?? "personal") === "personal",
  );
  const orgMailAccounts = mailAccounts.filter((account) => account.scope === "organization");
  const isManagedWorkspace = Boolean(
    modelPolicyQuery.data && !Array.isArray(modelPolicyQuery.data) && modelPolicyQuery.data.managed,
  );
  const showSplitMailCards = isManagedWorkspace || sharedWorkspace || orgMailAccounts.length > 0;
  useEffect(() => {
    if (!isManagedWorkspace) {
      setOrgIntegrationsUrl(null);
      setManagedOverview(undefined);
      setManagedConnectingProvider(null);
      setManagedError(null);
      setManagedDetail(null);
      return;
    }
    let current = true;
    const accounts = desktopBridge()?.accounts;
    void Promise.resolve()
      .then(() => accounts?.workspaceTarget?.())
      .then((target) => {
        if (current) setOrgIntegrationsUrl(organizationIntegrationsUrl(target?.organizationId));
      })
      .catch(() => {
        if (current) setOrgIntegrationsUrl(organizationIntegrationsUrl());
      });
    const fetchOverview = accounts?.organizationIntegrationsOverview;
    if (!fetchOverview || (!accounts?.beginIntegrationConnect && !accounts?.beginGmailConnect)) {
      setManagedOverview(undefined);
      return () => {
        current = false;
      };
    }
    const refreshOverview = (clearNote: boolean) => {
      void Promise.resolve()
        .then(() => fetchOverview())
        .then((data) => {
          if (!current) return;
          setManagedOverview(data ?? null);
          setManagedError(null);
          if (clearNote) setManagedConnectingProvider(null);
        })
        .catch((error) => {
          if (!current) return;
          setManagedOverview(null);
          setManagedError(errorText(error, t`Could not load organization integrations`));
          if (clearNote) setManagedConnectingProvider(null);
        });
    };
    refreshOverview(false);
    const onFocus = () => refreshOverview(true);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refreshOverview(true);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      current = false;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [isManagedWorkspace]);
  const mcpServers = mcpQuery.data ?? [];
  const mcpError = mcpQuery.error ? errorText(mcpQuery.error, t`Could not load MCP servers`) : null;
  const integrationKey = [...queries.connections.catalog.queryKey({ input: {} }), "integrations"];
  const presetOptions = queries.capabilities.sourcePresets.queryOptions({ staleTime: 0 });
  const loadPresets = async (origin = captureRpcContext()) => {
    const metadata = await origin.client.capabilities.sourcePresets();
    presetsOwner.current = origin;
    return metadata;
  };
  const presetsQuery = useQuery({ ...presetOptions, queryFn: () => loadPresets() });
  const presets =
    !presetsOwner.current?.isCurrent() || presetsQuery.error ? [] : (presetsQuery.data ?? []);
  const selectedPreset = presets.find((preset) => preset.id === sourcePresetId);
  const presetScope = JSON.stringify(presetOptions.queryKey);
  useEffect(() => {
    if (sourceOwner.current && !sourceOwner.current.isCurrent()) {
      sourceOwner.current = null;
      sourceFormGeneration.current += 1;
      setPending((current) => (current === "install-source" ? null : current));
      setSourcePresetId(null);
      setSourceKind(null);
      setView("browse");
      setCredential("");
      setSourceError(null);
      queryClient.resetQueries({ queryKey: presetOptions.queryKey, exact: true });
    }
  });
  useEffect(() => {
    sourceFormGeneration.current += 1;
    setPending((current) => (current === "install-source" ? null : current));
    setSourcePresetId(null);
    setSourceKind(null);
    setMcpDetail(null);
    setView("browse");
    setCredential("");
    setSourceError(null);
  }, [presetScope]);
  useEffect(() => {
    if (
      sourcePresetId !== null &&
      (presetsQuery.error || (presetsQuery.isSuccess && !selectedPreset))
    ) {
      sourceFormGeneration.current += 1;
      setPending((current) => (current === "install-source" ? null : current));
      setSourcePresetId(null);
      setSourceKind(null);
      setView("browse");
      setCredential("");
      setSourceError(null);
    }
  }, [presetsQuery.error, presetsQuery.isSuccess, selectedPreset, sourcePresetId]);
  async function loadIntegrations(client: RpcClient = captureRpcContext().client) {
    // The catalog call reconciles connection rows, so list them after it settles.
    const catalog = client.connections.catalogSnapshot({});
    const [items, installs, rows] = await Promise.all([
      catalog,
      client.capabilities.list(),
      catalog.catch(() => undefined).then(() => client.connections.list()),
    ]);
    return {
      catalog: mergeConnectionCatalog(
        queryClient.getQueryData<{ catalog: ConnectionCatalogItem[] }>(integrationKey)?.catalog ??
          [],
        items,
      ),
      catalogState: connectionCatalogState(items),
      connections: rows,
      sources: installs.filter(
        (install) => install.kind === "mcp" || install.kind === "api" || install.kind === "graphql",
      ),
      plugins: installs.filter((install) => install.kind === "plugin"),
    };
  }
  const integrationsOptions = queryOptions({
    queryKey: integrationKey,
    queryFn: () => loadIntegrations(),
  });
  const integrations = useQuery(integrationsOptions);
  const catalogLoaded = integrations.data !== undefined;
  const loading = !catalogLoaded && integrations.isFetching;
  const catalog = integrations.data?.catalog ?? NO_CATALOG;
  const connections = integrations.data?.connections ?? NO_CONNECTIONS;
  const sources = integrations.data?.sources ?? NO_SOURCES;
  const pluginInstalls = integrations.data?.plugins ?? NO_SOURCES;
  const pluginCatalog = useQuery(
    queries.marketplace.catalog.queryOptions({ input: { query: "" }, staleTime: 60_000 }),
  );
  const catalogFeed = useQuery({
    ...queries.capabilities.catalogSearch.queryOptions({ input: { query: "" } }),
    queryFn: () =>
      optionalCatalogFeedProbe(
        captureRpcContext().client.capabilities.catalogSearch({ query: "" }),
      ),
  });
  const assignmentsQuery = useQuery(
    queries.mcp.assignments.list.queryOptions({
      input: activeBotId ? { botId: activeBotId } : skipToken,
    }),
  );
  const assigned = useMemo(
    () => new Set((assignmentsQuery.data ?? []).map((row) => row.serverId)),
    [assignmentsQuery.data],
  );
  const catalogFeedEnabled = catalogFeed.data?.enabled ?? false;
  // A failed refresh is shown even over what was cached, so stale apps never pass as current.
  const loadError = integrations.error
    ? errorText(integrations.error, t`Could not load integrations`)
    : presetsQuery.error
      ? errorText(presetsQuery.error, t`Could not load integrations`)
      : integrations.data?.catalogState === "error" || integrations.data?.catalogState === "partial"
        ? t`Could not load integrations`
        : null;
  const toolsOptions = queries.connections.tools.queryOptions({
    input: detailKey ? { connectorId: detailKey.connectorId, provider: detailKey.slug } : skipToken,
  });
  const toolsQuery = useQuery(toolsOptions);
  const tools = (detailKey && toolsQuery.data) || [];
  const toolsLoading = detailKey !== null && toolsQuery.isPending && toolsQuery.isFetching;

  function updateIntegrations(
    update: (
      current: NonNullable<typeof integrations.data>,
    ) => NonNullable<typeof integrations.data>,
  ) {
    return writeSaved(queryClient, integrationsOptions.queryKey, (current) =>
      update(
        current ?? {
          catalog: NO_CATALOG,
          catalogState: "unconfigured" as const,
          connections: NO_CONNECTIONS,
          sources: NO_SOURCES,
          plugins: NO_SOURCES,
        },
      ),
    );
  }

  function captureIntent() {
    const origin = captureRpcContext();
    return { client: origin.client, isCurrent: () => mounted.current && origin.isCurrent() };
  }

  /** Follow-up reads remain in the mutation's original native session and Space. */
  async function refresh(origin = captureIntent()) {
    if (!origin.isCurrent()) return;
    void fetchFresh(queryClient, {
      queryKey: presetOptions.queryKey,
      queryFn: () => loadPresets(origin),
    }).catch(() => undefined);
    void fetchFresh(queryClient, {
      ...mcpOptions,
      queryFn: () => origin.client.mcp.servers.list(),
    }).catch(() => undefined);
    void fetchFresh(queryClient, {
      ...allAssignmentsOptions,
      queryFn: () => origin.client.mcp.assignments.all(),
    }).catch(() => undefined);
    if (activeBotId) {
      const botId = activeBotId;
      void fetchFresh(queryClient, {
        ...queries.mcp.assignments.list.queryOptions({ input: { botId } }),
        queryFn: () => origin.client.mcp.assignments.list({ botId }),
      }).catch(() => undefined);
    }
    await fetchFresh(queryClient, {
      queryKey: integrationsOptions.queryKey,
      queryFn: () => loadIntegrations(origin.client),
    });
  }

  function refreshTools(origin: ReturnType<typeof captureIntent>) {
    if (!origin.isCurrent()) return;
    if (detailKey) {
      const input = { connectorId: detailKey.connectorId, provider: detailKey.slug };
      void fetchFresh(queryClient, {
        queryKey: toolsOptions.queryKey,
        queryFn: () => origin.client.connections.tools(input),
      }).catch(() => undefined);
    }
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sourceFormGeneration.current += 1;
      connectionAttempt.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (catalogLoaded) onConnectedAppsChange?.(connectedAppMarks(catalog, connections));
  }, [catalog, catalogLoaded, connections, onConnectedAppsChange]);

  const detailItem = useMemo(() => {
    if (!detailKey) return null;
    return (
      catalog.find(
        (entry) => entry.connectorId === detailKey.connectorId && entry.slug === detailKey.slug,
      ) ?? null
    );
  }, [catalog, detailKey]);

  const featuredTiles = useMemo(() => buildFeaturedConnectorTiles(catalog), [catalog]);
  const showFeatured = !query.trim();

  const visible = useMemo(() => filterConnectionCatalogItems(catalog, query), [catalog, query]);
  // Apps whose name starts with the query come before plugins; mid-word matches trail them.
  const strongMatches = showFeatured
    ? []
    : visible.filter((item) => matchesWordPrefixes(item.name, query));
  const weakMatches = showFeatured
    ? visible
    : visible.filter((item) => !matchesWordPrefixes(item.name, query));
  const rendered = weakMatches.slice(0, visibleCount);

  const catalogEntries = pluginCatalog.data?.entries ?? NO_PLUGINS;
  // One row per brand: a plugin for a managed app lends that app its skills instead of being
  // listed again. Skill packs with nothing to connect belong to Skills, not here.
  const { plugins, pluginForApp } = useMemo(() => {
    const forApp = new Map<string, PluginMarketplaceEntry>();
    const listed: PluginMarketplaceEntry[] = [];
    for (const entry of catalogEntries) {
      const app = managedAppFor(entry, catalog);
      if (app) {
        if (entry.skillCount && !forApp.has(catalogItemKey(app)))
          forApp.set(catalogItemKey(app), entry);
      } else if (entry.hasConnector) listed.push(entry);
    }
    return { plugins: listed, pluginForApp: forApp };
  }, [catalog, catalogEntries]);
  const categoryLabels: Record<PluginCategory, string> = {
    productivity: t`Productivity`,
    communication: t`Communication`,
    sales: t`Sales & CRM`,
    marketing: t`Marketing`,
    finance: t`Finance`,
    people: t`Recruiting & HR`,
    design: t`Design`,
    code: t`Developer`,
    data: t`Data`,
    ops: t`Security & Ops`,
  };
  const categoryLabel = (name: string) => categoryLabels[name as PluginCategory] ?? name;
  // Managed apps standing in for a plugin keep that plugin's category, so a category lists them too.
  const mergedBrands = catalog.flatMap((item) => {
    const entry = pluginForApp.get(catalogItemKey(item));
    return entry ? [{ item, entry }] : [];
  });
  const categories: string[] = PLUGIN_CATEGORIES.filter(
    (name) =>
      plugins.some((entry) => entry.category === name) ||
      mergedBrands.some(({ entry }) => entry.category === name),
  );
  const brandMatches = category
    ? mergedBrands.filter(
        ({ item, entry }) =>
          entry.category === (category === OTHER_PLUGINS ? null : category) &&
          (matchesWordPrefixes(item.name, query) ||
            matchesPluginQuery(entry, query, categoryLabel(entry.category ?? ""))),
      )
    : [];
  const searching = query.trim().length > 0;
  const pluginMatches = plugins.filter(
    (entry) =>
      (!category || entry.category === (category === OTHER_PLUGINS ? null : category)) &&
      matchesPluginQuery(entry, query, entry.category ? categoryLabel(entry.category) : ""),
  );
  const visibleManagedPresets = useMemo(
    () =>
      resolveVisibleManagedPresets(
        managedOverview,
        isManagedWorkspace,
        Boolean(orgIntegrationsUrl),
      ),
    [managedOverview, isManagedWorkspace, orgIntegrationsUrl],
  );
  const managedMatches =
    searching && !category
      ? visibleManagedPresets.filter((preset) => matchesManagedIntegrationQuery(preset, query))
      : [];
  const connectedManagedPresets = visibleManagedPresets.filter((preset) =>
    (managedOverview?.connections ?? []).some(
      (connection) => connection.provider === preset.id && connection.connected,
    ),
  );
  const curatedMcpMatches =
    searching && !category
      ? CURATED_REMOTE_MCP_PRESETS.filter((preset) => matchesCuratedMcpQuery(preset, query))
      : [];
  const installedPlugin = (installedSource: string) =>
    pluginInstalls.find((row) => row.source === installedSource);
  const pluginServers = (install: CapabilityInstall | undefined) =>
    install ? mcpServers.filter((server) => server.installId === install.id) : [];
  const standaloneServers = mcpServers.filter((server) => !server.installId);
  const mcpDetailPreset = useMemo(() => {
    if (!mcpDetail) return undefined;
    if (mcpDetail.kind === "preset") {
      return CURATED_REMOTE_MCP_PRESETS.find((preset) => preset.id === mcpDetail.presetId);
    }
    const server = mcpServers.find((row) => row.id === mcpDetail.serverId);
    return server ? findCuratedPresetForServer(server) : undefined;
  }, [mcpDetail, mcpServers]);
  const mcpDetailAccounts = useMemo(() => {
    if (!mcpDetail) return [];
    if (mcpDetailPreset) return findServersForCuratedPreset(mcpDetailPreset, mcpServers);
    if (mcpDetail.kind === "server") {
      const server = mcpServers.find((row) => row.id === mcpDetail.serverId);
      return server ? [server] : [];
    }
    return [];
  }, [mcpDetail, mcpDetailPreset, mcpServers]);
  const mcpDetailServer = useMemo(() => {
    if (!mcpDetail) return undefined;
    if (mcpDetail.serverId) {
      const selected = mcpDetailAccounts.find((row) => row.id === mcpDetail.serverId);
      if (selected) return selected;
    }
    const firstConnected = mcpDetailAccounts.find(
      (row) => row.oauthStatus !== "reconnect" && mcpServerReady(row),
    );
    return firstConnected ?? mcpDetailAccounts[0];
  }, [mcpDetail, mcpDetailAccounts]);
  useEffect(() => {
    if (mcpDetail?.kind === "server" && mcpQuery.isSuccess && !mcpDetailServer) {
      setMcpDetail(null);
      setView(mcpDetail.returnTo);
    }
  }, [mcpDetail, mcpDetailServer, mcpQuery.isSuccess]);
  const canLoadMcpTools = Boolean(
    mcpDetailServer?.enabled &&
      mcpDetailServer.oauthStatus !== "reconnect" &&
      mcpServerReady(mcpDetailServer),
  );
  const mcpToolsOptions = queries.mcp.servers.tools.queryOptions({
    input: canLoadMcpTools && mcpDetailServer ? { id: mcpDetailServer.id } : skipToken,
  });
  const mcpToolsQuery = useQuery(mcpToolsOptions);
  const connectedItems = catalog.filter((item) => itemConnected(item));
  // Skills live in their own dialog, so only installs with a connector count as apps here.
  const connectorInstalls = pluginInstalls.filter((install) =>
    installedPluginParts(install.config).includes("connector"),
  );
  const connectedCount =
    connectedItems.length +
    connectedManagedPresets.length +
    standaloneServers.length +
    sources.length +
    connectorInstalls.length;
  const connectedMarks: Array<{
    key: string;
    name: string;
    logo?: string | null;
    presetId?: CuratedRemoteMcpId;
    managedId?: ManagedIntegrationId;
    endpoint?: string | null;
  }> = [
    ...connectedManagedPresets.map((preset) => ({
      key: `managed:${preset.id}`,
      name: preset.name,
      managedId: preset.id,
    })),
    ...connectedItems.map((item) => ({
      key: catalogItemKey(item),
      name: item.name,
      logo: item.logo,
    })),
    ...connectorInstalls.map((install) => {
      const entry = catalogEntries.find((row) => row.installedSource === install.source);
      return { key: install.id, name: entry?.displayName ?? install.name, logo: entry?.logo };
    }),
    ...standaloneServers.map((server) => ({
      key: server.id,
      name: server.name,
      presetId: findCuratedPresetForServer(server)?.id,
      endpoint: server.endpoint,
    })),
  ].slice(0, 4);

  const browsing = !plugin && !detailItem && !mcpDetail && !managedDetail && view === "browse";

  function openPlugin(selection: PluginSelection) {
    setCatalogError(null);
    setMcpDetail(null);
    setPlugin(selection);
  }

  /** A managed app whose brand also has a plugin opens one page with its skills. */
  function openApp(item: ConnectionCatalogItem) {
    const entry = pluginForApp.get(catalogItemKey(item));
    if (entry) openPlugin(pluginSelection(entry));
    else openDetail(item);
  }

  const appForPlugin = (selection: PluginSelection) => {
    const entry = catalogEntries.find((row) => row.installedSource === selection.installedSource);
    return entry ? managedAppFor(entry, catalog) : undefined;
  };

  function installedSelection(install: CapabilityInstall): PluginSelection {
    const entry = catalogEntries.find((row) => row.installedSource === install.source);
    return entry
      ? pluginSelection(entry)
      : { source: install.source, installedSource: install.source, name: install.name };
  }

  function managedLink(selection: PluginSelection): ManagedAppLink | undefined {
    const item = appForPlugin(selection);
    if (!item) return undefined;
    return {
      name: item.name,
      logo: item.logo,
      connected: itemConnected(item),
      connecting: pending === catalogItemKey(item),
      canManage: canManageWorkspace && canManageOrganization,
      onConnect: () => void connect(item),
      onManage: () => {
        setPlugin(null);
        openDetail(item);
      },
    };
  }

  function openDetail(item: ConnectionCatalogItem) {
    setCatalogError(null);
    setMcpDetail(null);
    setDetailKey({ connectorId: item.connectorId, slug: item.slug });
  }

  function openMcpDetail(target: McpDetailTarget) {
    setCatalogError(null);
    setPlugin(null);
    setDetailKey(null);
    setMcpDetailSecret("");
    setUpdatingKeyServerId(null);
    setMcpToolQuery("");
    setShowAllMcpTools(false);
    setMcpDetailError(null);
    setConfirmRemoveMcpId(null);
    setMcpAccountNameDrafts({});
    if (target.kind === "preset" && target.startAddAccount) {
      const preset = CURATED_REMOTE_MCP_PRESETS.find((row) => row.id === target.presetId);
      setAddingMcpAccount(true);
      setNewMcpAccountName(preset ? nextPresetAccountIdentity(preset, mcpServers).name : "");
    } else {
      setAddingMcpAccount(false);
      setNewMcpAccountName("");
    }
    setMcpDetail(target);
  }

  function closeMcpDetail(target: McpDetailTarget) {
    setMcpDetail(null);
    setMcpDetailSecret("");
    setUpdatingKeyServerId(null);
    setAddingMcpAccount(false);
    setNewMcpAccountName("");
    setMcpAccountNameDrafts({});
    setMcpDetailError(null);
    setConfirmRemoveMcpId(null);
    setView(target.returnTo);
  }

  function closeDetail() {
    setDetailKey(null);
  }

  function itemConnected(item: ConnectionCatalogItem) {
    return isCatalogItemConnected(connections, item);
  }

  async function notifyAppConnected(
    item: ConnectionCatalogItem,
    origin: ReturnType<typeof captureIntent>,
  ) {
    if (!activeBotId || !origin.isCurrent()) return;
    await origin.client.onboarding
      .appConnected({
        botId: activeBotId,
        provider: item.slug,
        connectorId: item.connectorId,
      })
      .catch(() => undefined);
  }

  function setItemConnected(item: ConnectionCatalogItem, connected: boolean) {
    return updateIntegrations((current) => ({
      ...current,
      catalog: markConnected(current.catalog, item.connectorId, item.slug, connected),
    }));
  }

  async function connect(item: ConnectionCatalogItem) {
    const origin = captureIntent();
    const isCurrent = origin.isCurrent;
    if (!isCurrent()) return;
    connectionAttempt.current?.abort();
    const controller = new AbortController();
    connectionAttempt.current = controller;
    setCatalogError(null);
    const key = catalogItemKey(item);
    setPending(key);
    try {
      const result = await connectCatalogItem(item, connections, {
        begin: (input) => origin.client.connections.begin(input),
        complete: (input) => origin.client.connections.complete(input),
        openUrl: (url) => window.open(url, "orkbot-plugin-connect", "noopener,noreferrer"),
        signal: controller.signal,
        isCurrent,
      });
      if (result.status === "aborted" || !isCurrent()) return;
      if (result.status === "connected") {
        await setItemConnected(item, true);
        if (!isCurrent()) return;
        void notifyAppConnected(item, origin);
        await refresh(origin).catch(() => undefined);
        if (isCurrent()) refreshTools(origin);
        return;
      }
      setCatalogError(
        t`Connection to ${item.name} is still pending. You can close this and check again.`,
      );
      await refresh(origin).catch(() => undefined);
    } catch (err) {
      if (controller.signal.aborted || !isCurrent()) return;
      if (isCurrent()) setCatalogError(errorText(err, t`Could not connect`));
    } finally {
      if (connectionAttempt.current === controller) {
        connectionAttempt.current = null;
        if (isCurrent()) setPending(null);
      }
    }
  }

  function setAccountRevoked(connectionId: string) {
    return updateIntegrations((current) => ({
      ...current,
      connections: current.connections.map((row) =>
        row.id === connectionId ? { ...row, status: "revoked" } : row,
      ),
    }));
  }

  async function revokeAccount(row: Connection, item: ConnectionCatalogItem) {
    const origin = captureIntent();
    const isCurrent = origin.isCurrent;
    if (!isCurrent()) return;
    setCatalogError(null);
    setPending(row.id);
    try {
      await origin.client.connections.revoke({ connectionId: row.id });
      if (!isCurrent()) return;
      await setAccountRevoked(row.id);
      if (!isCurrent()) return;
      const remaining = catalogItemAccounts(connections, item).filter(
        (entry) => entry.id !== row.id,
      );
      if (remaining.every((entry) => entry.status !== "connected")) {
        await setItemConnected(item, false);
        if (!isCurrent()) return;
      }
      await refresh(origin).catch(() => undefined);
      if (isCurrent()) refreshTools(origin);
    } catch (err) {
      if (isCurrent()) setCatalogError(errorText(err, t`Could not revoke connection`));
    } finally {
      if (isCurrent()) setPending(null);
    }
  }

  async function uninstall(item: ConnectionCatalogItem) {
    const origin = captureIntent();
    const isCurrent = origin.isCurrent;
    if (!isCurrent()) return;
    const matches = catalogItemAccounts(connections, item);
    if (matches.length === 0) {
      void setItemConnected(item, false);
      if (isCurrent()) closeDetail();
      return;
    }
    setCatalogError(null);
    setPending(`uninstall:${catalogItemKey(item)}`);
    try {
      for (const row of matches) {
        await origin.client.connections.revoke({ connectionId: row.id });
        if (!isCurrent()) return;
        await setAccountRevoked(row.id);
        if (!isCurrent()) return;
      }
      await setItemConnected(item, false);
      if (!isCurrent()) return;
      await refresh(origin).catch(() => undefined);
      if (isCurrent()) closeDetail();
    } catch (err) {
      if (isCurrent()) setCatalogError(errorText(err, t`Could not revoke connection`));
      await refresh(origin).catch(() => undefined);
    } finally {
      if (isCurrent()) setPending(null);
    }
  }

  async function renameAccount(row: Connection) {
    const origin = captureIntent();
    const isCurrent = origin.isCurrent;
    if (!isCurrent()) return;
    const displayName = (labelDrafts[row.id] ?? row.displayName).trim();
    const clearDraft = () => setLabelDrafts(({ [row.id]: _draft, ...rest }) => rest);
    if (!displayName || displayName === row.displayName) {
      if (isCurrent()) clearDraft();
      return;
    }
    setPending(`rename:${row.id}`);
    setCatalogError(null);
    try {
      const updated = await origin.client.connections.rename({
        connectionId: row.id,
        displayName,
      });
      if (!isCurrent()) return;
      await updateIntegrations((current) => ({
        ...current,
        connections: current.connections.map((entry) =>
          entry.id === row.id ? { ...entry, displayName: updated.displayName } : entry,
        ),
      }));
      if (isCurrent()) clearDraft();
    } catch (err) {
      if (isCurrent()) setCatalogError(errorText(err, t`Could not rename connection`));
    } finally {
      if (isCurrent()) setPending(null);
    }
  }

  function beginSource(kind: SourceKind, preset?: SourcePreset) {
    const origin = preset ? presetsOwner.current : captureRpcContext();
    if (!origin?.isCurrent()) return;
    sourceOwner.current = origin;
    sourceFormGeneration.current += 1;
    setPending((current) => (current === "install-source" ? null : current));
    setSourcePresetId(preset?.id ?? null);
    setPlugin(null);
    setDetailKey(null);
    setMcpDetail(null);
    setSourceBack("browse");
    setView("source");
    setSourceKind(kind);
    setSourceError(null);
    setSourceHint(null);
    setSourceName(preset?.label ?? "");
    setSourceUrl("");
    setCredential("");
    setAuthType("none");
    setAuthName("x-api-key");
  }

  async function searchCatalogFeed() {
    const origin = captureIntent();
    const isCurrent = origin.isCurrent;
    if (!isCurrent()) return;
    setCatalogFeedError(null);
    setCatalogFeedPending(true);
    setCatalogFeedSearched(false);
    setCatalogFeedResults([]);
    try {
      const response = await origin.client.capabilities.catalogSearch({
        query: catalogFeedQuery,
      });
      if (!isCurrent()) return;
      setCatalogFeedResults(response.results);
      setCatalogFeedSearched(true);
    } catch (err) {
      if (isCurrent()) setCatalogFeedError(errorText(err, t`Could not search catalog`));
    } finally {
      if (isCurrent()) setCatalogFeedPending(false);
    }
  }

  function beginCatalogSurface(
    result: IntegrationCatalogResult,
    surface: IntegrationCatalogSurface,
  ) {
    if (!surface.source || (surface.kind !== "mcp" && surface.kind !== "openapi")) return;
    sourceFormGeneration.current += 1;
    setPending((current) => (current === "install-source" ? null : current));
    sourceOwner.current = captureRpcContext();
    setSourcePresetId(null);
    setSourceBack("domain");
    setView("source");
    setSourceKind(surface.kind === "mcp" ? "mcp" : "api");
    setSourceName(result.name);
    setSourceUrl(surface.source);
    setCredential("");
    setAuthType(surface.auth?.type ?? "none");
    setAuthName(surface.auth?.headerName ?? "x-api-key");
    setSourceHint(surface.auth?.note ?? null);
    setSourceError(null);
  }

  async function installSource() {
    if (!sourceKind) return;
    const origin = sourceOwner.current;
    if (!origin) return;
    const generation = sourceFormGeneration.current;
    const revision = sourceRevision.current;
    const isCurrent = () =>
      mounted.current && origin.isCurrent() && generation === sourceFormGeneration.current;
    if (!isCurrent()) return;
    setSourceError(null);
    setPending("install-source");
    try {
      const input = sourceInstallIntent({
        kind: sourceKind,
        presetId: sourcePresetId,
        presets,
        name:
          sourceName.trim() ||
          selectedPreset?.label ||
          (sourceKind === "graphql" ? "GraphQL" : t`Custom connector`),
        endpoint: sourceUrl,
        credential,
        auth: { type: authType, name: authName },
      });
      await origin.client.capabilities.install(input);
      if (!isCurrent()) return;
      if (revision !== sourceRevision.current) {
        await refresh(origin);
        return;
      }
      setCredential("");
      setSourceKind(null);
      setSourcePresetId(null);
      setView("manage");
      await refresh(origin);
    } catch (err) {
      if (isCurrent() && revision === sourceRevision.current)
        setSourceError(errorText(err, t`Could not install connector`));
    } finally {
      if (isCurrent()) setPending(null);
    }
  }

  async function removeSource(install: CapabilityInstall) {
    const origin = captureIntent();
    const isCurrent = origin.isCurrent;
    if (!isCurrent()) return;
    if (reachesOtherSpaces(install.availability, spaceCount) && confirmingSource !== install.id) {
      setConfirmingSource(install.id);
      return;
    }
    setConfirmingSource(null);
    setPending(install.id);
    setSourceError(null);
    try {
      await origin.client.capabilities.remove({ id: install.id });
      if (!isCurrent()) return;
      await updateIntegrations((current) => ({
        ...current,
        sources: current.sources.filter((source) => source.id !== install.id),
      }));
    } catch (err) {
      if (isCurrent()) setSourceError(errorText(err, t`Could not remove connector`));
    } finally {
      if (isCurrent()) setPending(null);
    }
  }

  function renderCatalogActions(item: ConnectionCatalogItem) {
    const key = catalogItemKey(item);
    const connected = itemConnected(item);
    const connecting = pending === key;
    const managed = item.connectorId === "managed-integration" || pluginForApp.has(key);
    if ((!canManageWorkspace || (managed && !canManageOrganization)) && !connected) {
      return (
        <span className="text-right text-xs text-muted-foreground" role="status">
          <Trans>Admin only</Trans>
        </span>
      );
    }
    if (connected) {
      return (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={connecting}
          onClick={(event) => {
            event.stopPropagation();
            openDetail(item);
          }}
        >
          {connecting ? <Trans>Adding…</Trans> : <Trans>Added</Trans>}
        </Button>
      );
    }
    return (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={connecting}
        onClick={(event) => {
          event.stopPropagation();
          void connect(item);
        }}
      >
        {connecting ? (
          <Trans>Adding…</Trans>
        ) : catalogItemConnectionState(connections, item) === "pending" ? (
          <Trans>Pending</Trans>
        ) : catalogItemConnectionState(connections, item) === "reconnect" ? (
          <Trans>Reconnect</Trans>
        ) : (
          <Trans>Add</Trans>
        )}
      </Button>
    );
  }

  function renderCatalogTile(
    item: ConnectionCatalogItem,
    label: string,
    logo?: string | null,
    opts?: { tileTestId?: boolean },
  ) {
    const connected = itemConnected(item);
    const openable = connected || pluginForApp.has(catalogItemKey(item));
    const tileTestId = opts?.tileTestId !== false && connected;
    const icon = <ConnectorIcon name={label} logo={logo} />;
    const title = (
      <div className="min-w-0 flex-1 text-start">
        <div className="truncate text-[15px] font-medium text-foreground">{label}</div>
      </div>
    );
    return (
      <div
        key={catalogItemKey(item)}
        data-testid={tileTestId ? `connection-tile-${item.slug.toLowerCase()}` : undefined}
        className={`flex min-w-0 items-center gap-3 rounded-xl px-2.5 py-2${openable ? ` ${ROW_HOVER}` : ""}`}
      >
        {openable ? (
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-3 text-start focus-visible:outline-none"
            onClick={() => openApp(item)}
          >
            {icon}
            {title}
          </button>
        ) : (
          <>
            {icon}
            {title}
          </>
        )}
        {renderCatalogActions(item)}
      </div>
    );
  }

  function renderDetail(item: ConnectionCatalogItem) {
    const accounts = catalogItemAccounts(connections, item);
    const key = catalogItemKey(item);
    const connecting = pending === key;
    const uninstalling = pending === `uninstall:${key}`;
    const toolCount = tools.length;

    return (
      <div data-testid="connection-detail" className="space-y-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label={t`Back`}
              onClick={closeDetail}
            >
              <ChevronLeft />
            </Button>
            <ConnectorIcon name={item.name} logo={item.logo} />
            <div className="truncate text-[17px] font-medium text-foreground">{item.name}</div>
          </div>
          {canManageWorkspace ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={uninstalling || connecting}
              onClick={() => void uninstall(item)}
            >
              {uninstalling ? <Trans>Removing…</Trans> : <Trans>Uninstall</Trans>}
            </Button>
          ) : null}
        </div>

        <section data-testid="connection-accounts" className="space-y-1">
          {accounts.map((row) => (
            <div key={row.id} className="group/account flex items-center gap-2">
              <Input
                value={labelDrafts[row.id] ?? row.displayName}
                aria-label={t`Account label`}
                maxLength={CONNECTION_LABEL_MAX_LENGTH}
                readOnly={!canManageWorkspace}
                className="h-9 rounded-lg border-transparent bg-transparent px-2 text-[14px] shadow-none hover:bg-accent/60 focus-visible:bg-background dark:bg-transparent"
                onChange={(event) =>
                  setLabelDrafts((current) => ({
                    ...current,
                    [row.id]: event.target.value,
                  }))
                }
                onBlur={() => {
                  if (canManageWorkspace) void renameAccount(row);
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) {
                    if (event.key === "Escape") event.stopPropagation();
                    return;
                  }
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                }}
              />
              {canManageWorkspace ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-8 shrink-0 px-2.5 text-[12px] text-muted-foreground pointer-fine:opacity-0 pointer-fine:group-focus-within/account:opacity-100 pointer-fine:group-hover/account:opacity-100"
                  size="sm"
                  disabled={pending === row.id || uninstalling}
                  onClick={() => void revokeAccount(row, item)}
                >
                  {pending === row.id ? <Trans>Removing…</Trans> : <Trans>Remove</Trans>}
                </Button>
              ) : null}
            </div>
          ))}
          {canManageWorkspace ? (
            <Button
              type="button"
              variant="ghost"
              className="h-9 px-2 text-[14px] text-muted-foreground"
              size="sm"
              disabled={connecting || uninstalling}
              onClick={() => void connect(item)}
            >
              <Plus />
              {connecting ? <Trans>Adding…</Trans> : <Trans>Add another</Trans>}
            </Button>
          ) : null}
        </section>

        {toolsLoading || tools.length > 0 ? (
          <Disclosure
            data-testid="connection-tools"
            className="px-2"
            summaryClassName="text-[13px] text-muted-foreground"
            summary={
              toolsLoading ? (
                <Trans>Tools</Trans>
              ) : (
                <Plural value={toolCount} one="# tool" other="# tools" />
              )
            }
          >
            <div className="flex flex-wrap gap-1.5 pt-3">
              {tools.map((tool) => (
                <Badge
                  key={tool.name}
                  variant="secondary"
                  className="h-6 px-2.5 text-[12px] font-normal"
                  title={tool.description || undefined}
                >
                  {toolLabel(tool.name, item)}
                </Badge>
              ))}
            </div>
          </Disclosure>
        ) : null}
      </div>
    );
  }

  function renderPluginRow(entry: PluginMarketplaceEntry) {
    const selection = pluginSelection(entry);
    return (
      <PluginRow
        key={entry.id}
        name={entry.displayName}
        description={entry.description}
        logo={entry.logo}
        site={selection.site}
        installed={Boolean(installedPlugin(entry.installedSource))}
        onOpen={() => openPlugin(selection)}
      />
    );
  }

  function renderPluginSections() {
    if (pluginCatalog.isPending)
      return (
        <div className="grid place-items-center py-8">
          <Spinner className="size-5 text-muted-foreground" aria-label={t`Loading plugins…`} />
        </div>
      );
    const unavailable =
      pluginCatalog.error || pluginCatalog.data?.unavailableRegistries.length ? (
        <div role="alert" className="mt-6 flex items-center gap-3 text-sm text-muted-foreground">
          <Trans>Some plugins could not be loaded.</Trans>
          <Button variant="outline" size="sm" onClick={() => void pluginCatalog.refetch()}>
            <Trans>Retry</Trans>
          </Button>
        </div>
      ) : null;
    return (
      <>
        {unavailable}
        {renderPluginResults()}
      </>
    );
  }

  function renderPluginResults() {
    if (category || searching)
      return pluginMatches.length || brandMatches.length ? (
        <section data-testid="plugin-results" className="mt-2">
          <div className="grid grid-cols-2 gap-2">
            {brandMatches.map(({ item }) => renderCatalogTile(item, item.name, item.logo))}
            {pluginMatches.slice(0, pluginCount).map(renderPluginRow)}
          </div>
          {pluginCount < pluginMatches.length ? (
            <div className="mt-4 flex justify-center">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setPluginCount((count) => count + PLUGIN_PAGE_SIZE)}
              >
                <Trans>Show more</Trans>
              </Button>
            </div>
          ) : null}
        </section>
      ) : null;
    // A recommended brand this deployment already offers as a managed app is listed as that app.
    const recommended = catalogEntries
      .filter(isRecommendedPlugin)
      .map((entry) => ({ entry, item: managedAppFor(entry, catalog) }))
      .filter(({ entry, item }) => item || entry.hasConnector)
      .slice(0, SECTION_SIZE);
    const uncategorized = plugins.filter((entry) => !entry.category);
    const sections: Array<[string, string, PluginMarketplaceEntry[]]> = [
      ...categories.map((name): [string, string, PluginMarketplaceEntry[]] => [
        name,
        categoryLabel(name),
        plugins.filter((entry) => entry.category === name),
      ]),
      ...(uncategorized.length
        ? [[OTHER_PLUGINS, t`More`, uncategorized] as [string, string, PluginMarketplaceEntry[]]]
        : []),
    ].filter(([, , entries]) => entries.length);
    return (
      <>
        {recommended.length ? (
          <section data-testid="plugin-section" className="mt-8">
            <SectionHeading as="h2" className="mb-2 px-2.5">
              <Trans>Recommended</Trans>
            </SectionHeading>
            <div className="grid grid-cols-2 gap-2">
              {recommended.map(({ entry, item }) =>
                item ? renderCatalogTile(item, item.name, item.logo) : renderPluginRow(entry),
              )}
            </div>
          </section>
        ) : null}
        {sections.map(([name, label, entries]) => (
          <section key={name} data-testid="plugin-section" className="mt-8">
            <div className="mb-2 flex items-center justify-between px-2.5">
              <SectionHeading as="h2">{label}</SectionHeading>
              {entries.length > SECTION_SIZE ? (
                <Button variant="text" size="sm" onClick={() => setCategory(name)}>
                  <Trans>View all</Trans>
                </Button>
              ) : null}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {entries.slice(0, SECTION_SIZE).map(renderPluginRow)}
            </div>
          </section>
        ))}
      </>
    );
  }

  function openAddView(next: OverlayView) {
    setPlugin(null);
    setDetailKey(null);
    setMcpDetail(null);
    setSourceError(null);
    setView(next);
  }

  function openRequestView() {
    setRequestError(null);
    setRequestSentName(null);
    openAddView("request");
  }

  async function submitRequest(event: React.FormEvent) {
    event.preventDefault();
    const name = requestName.trim();
    if (!name || requestPending) return;
    setRequestPending(true);
    setRequestError(null);
    const origin = captureIntent();
    try {
      await origin.client.capabilities.requestIntegration({
        name,
        details: requestDetails.trim() || undefined,
      });
      if (!origin.isCurrent()) return;
      setRequestName("");
      setRequestDetails("");
      setRequestSentName(name);
    } catch (err) {
      if (origin.isCurrent()) {
        setRequestError(errorText(err, t`Could not send integration request`));
      }
    } finally {
      if (origin.isCurrent()) setRequestPending(false);
    }
  }

  function accessOf(server: McpServer): AgentAccess {
    return {
      allBots: server.allBots ?? false,
      botIds: bots
        .filter((bot) =>
          allAssignments.some((entry) => entry.botId === bot.id && entry.serverId === server.id),
        )
        .map((bot) => bot.id),
    };
  }

  async function setServerAgents(server: McpServer, access: AgentAccess) {
    if (!allAssignmentsReady) return;
    setSourceError(null);
    const origin = captureIntent();
    try {
      const updated = await origin.client.mcp.servers.agents({ id: server.id, ...access });
      if (!origin.isCurrent()) return;
      await Promise.all([
        writeSaved(queryClient, mcpOptions.queryKey, (current) =>
          (current ?? []).map((item) => (item.id === server.id ? updated.server : item)),
        ),
        writeSaved(queryClient, allAssignmentsOptions.queryKey, (current) => [
          ...(Array.isArray(current) ? current : []).filter(
            (entry) => entry.serverId !== server.id,
          ),
          ...updated.assignments,
        ]),
        ...(activeBotId
          ? [
              writeSaved(
                queryClient,
                queries.mcp.assignments.list.queryOptions({ input: { botId: activeBotId } })
                  .queryKey,
                () => updated.assignments.filter((entry) => entry.botId === activeBotId),
              ),
            ]
          : []),
      ]);
    } catch (err) {
      if (origin.isCurrent()) setSourceError(errorText(err, t`Could not update bot access`));
    }
  }

  async function setServerPermissions(
    server: McpServer,
    next: { permissionMode: IntegrationPermissionMode; allowedTools: string[] },
  ) {
    const origin = captureIntent();
    const updated = await origin.client.mcp.servers.permissions({
      id: server.id,
      permissionMode: next.permissionMode,
      allowedTools: next.allowedTools,
    });
    if (!origin.isCurrent()) return;
    await writeSaved(queryClient, mcpOptions.queryKey, (current) =>
      (current ?? []).map((item) => (item.id === server.id ? updated : item)),
    );
  }

  async function refreshManagedOverview() {
    const fetchOverview = desktopBridge()?.accounts?.organizationIntegrationsOverview;
    if (!fetchOverview) return;
    const origin = captureRpcContext();
    const updated = await fetchOverview();
    if (mounted.current && origin.isCurrent()) setManagedOverview(updated ?? null);
  }

  function managedIntegrationDescription(preset: ManagedIntegrationPreset): string {
    switch (preset.id) {
      case "gmail":
        return t`Search and read Gmail threads, messages, labels, and drafts.`;
      case "google-calendar":
        return t`List calendars and read, create, or update events.`;
      case "google-drive":
        return t`Search and read Google Drive files, Docs, and Sheets.`;
      case "slack":
        return t`Search channels, read threads, access files, and post replies.`;
      case "hubspot":
        return t`Access CRM contacts, companies, deals, and tickets.`;
      case "asana":
        return t`Read and manage Asana projects, tasks, and workspaces.`;
      case "microsoft-365":
        return t`Access Outlook mail, Calendar events, and OneDrive files.`;
    }
  }

  function curatedMcpDescription(preset: CuratedRemoteMcpPreset): string {
    switch (preset.id) {
      case "notion":
        return t`Search, read, and update Notion pages and databases.`;
      case "figma":
        return t`Inspect Figma design files, frames, components, and Dev Mode context.`;
      case "linear":
        return t`Track and update Linear issues, projects, and cycles.`;
      case "sentry":
        return t`Inspect Sentry errors, stack traces, and releases.`;
      case "stripe":
        return t`Look up Stripe customers, payments, invoices, and subscriptions.`;
      case "supabase":
        return t`Query Supabase databases, inspect schemas, and manage projects.`;
      default:
        return preset.description;
    }
  }

  async function createPresetAccount(
    origin: ReturnType<typeof captureIntent>,
    preset: CuratedRemoteMcpPreset,
    options?: { name?: string; secret?: string },
  ): Promise<McpServer> {
    const attemptCreate = (list: readonly McpServer[]) => {
      const identity = nextPresetAccountIdentity(preset, list, options?.name);
      return origin.client.mcp.servers.create({
        slug: identity.slug,
        name: identity.name,
        description: preset.description,
        transport: preset.transport ?? "streamable_http",
        endpoint: preset.endpoint,
        enabled: true,
        headers: {},
        ...(options?.secret ? { secret: options.secret } : {}),
      });
    };
    try {
      return await attemptCreate(mcpServers);
    } catch (err) {
      if (errorCode(err) !== "CONFLICT") throw err;
      const freshList = await origin.client.mcp.servers.list();
      return attemptCreate(freshList);
    }
  }

  async function ensurePresetServer(
    origin: ReturnType<typeof captureIntent>,
    preset: CuratedRemoteMcpPreset,
    secret?: string,
  ): Promise<McpServer> {
    const existing = findServersForCuratedPreset(preset, mcpServers)[0];
    if (!existing) {
      return createPresetAccount(origin, preset, secret ? { secret } : undefined);
    }
    if (secret) {
      return origin.client.mcp.servers.update({ id: existing.id, secret });
    }
    return existing;
  }

  async function handleConnectCuratedMcp(preset: CuratedRemoteMcpPreset) {
    if (preset.auth === "bearer") {
      openMcpDetail({ kind: "preset", presetId: preset.id, returnTo: view });
      return;
    }
    const origin = captureIntent();
    if (!origin.isCurrent()) return;
    setCuratedMcpBusy(preset.id);
    setCuratedMcpErrors((current) => {
      if (!(preset.id in current)) return current;
      const { [preset.id]: _removed, ...rest } = current;
      return rest;
    });
    try {
      const server = await ensurePresetServer(origin, preset);
      if (preset.auth === "none") {
        await origin.client.mcp.servers.test({ id: server.id });
      } else {
        await connectMcpOauth(server.id);
      }
    } catch (err) {
      if (origin.isCurrent()) {
        const message =
          errorCode(err) === MCP_OAUTH_CLIENT_REQUIRED
            ? t`This server requires an OAuth client ID or API key. Click Configure to finish setup.`
            : errorText(err, t`Could not connect ${preset.name}`);
        setCuratedMcpErrors((current) => ({ ...current, [preset.id]: message }));
      }
    } finally {
      await queryClient.invalidateQueries({ queryKey: mcpOptions.queryKey }).catch(() => undefined);
      await queryClient
        .invalidateQueries({ queryKey: allAssignmentsOptions.queryKey })
        .catch(() => undefined);
      if (origin.isCurrent()) {
        await refresh(origin).catch(() => undefined);
        setCuratedMcpBusy((current) => (current === preset.id ? null : current));
      }
    }
  }

  async function handleAddPresetAccount(preset: CuratedRemoteMcpPreset) {
    const secret = preset.auth === "bearer" ? mcpDetailSecret.trim() : undefined;
    if (preset.auth === "bearer" && !secret) return;
    const origin = captureIntent();
    if (!origin.isCurrent()) return;
    setMcpDetailBusy("addAccount");
    setMcpDetailError(null);
    try {
      const created = await createPresetAccount(origin, preset, {
        name: newMcpAccountName.trim() || undefined,
        ...(secret ? { secret } : {}),
      });
      if (!origin.isCurrent()) return;
      let saved = created;
      if (preset.auth === "oauth") {
        await connectMcpOauth(created.id);
      } else {
        saved = await origin.client.mcp.servers.test({ id: created.id });
      }
      if (!origin.isCurrent()) return;
      await writeSaved(queryClient, mcpOptions.queryKey, (current) => {
        const list = current ?? [];
        return list.some((item) => item.id === saved.id)
          ? list.map((item) => (item.id === saved.id ? saved : item))
          : [...list, saved];
      });
      await queryClient.invalidateQueries({
        queryKey: queries.mcp.servers.tools.queryKey({ input: { id: saved.id } }),
      });
      setMcpDetailSecret("");
      setNewMcpAccountName("");
      setAddingMcpAccount(false);
      setMcpDetail((current) =>
        current && current.kind === "preset"
          ? { ...current, serverId: saved.id, startAddAccount: false }
          : current,
      );
    } catch (err) {
      if (origin.isCurrent()) {
        const message =
          errorCode(err) === MCP_OAUTH_CLIENT_REQUIRED
            ? t`This server requires an OAuth client ID or API key. Click Configure to finish setup.`
            : errorText(err, t`Could not add ${preset.name} account`);
        setMcpDetailError(message);
      }
    } finally {
      await queryClient.invalidateQueries({ queryKey: mcpOptions.queryKey }).catch(() => undefined);
      await queryClient
        .invalidateQueries({ queryKey: allAssignmentsOptions.queryKey })
        .catch(() => undefined);
      if (origin.isCurrent()) {
        await refresh(origin).catch(() => undefined);
        setMcpDetailBusy((current) => (current === "addAccount" ? null : current));
      }
    }
  }

  async function handleSaveCuratedKeyMcp(preset: CuratedRemoteMcpPreset, targetServer?: McpServer) {
    const secret = mcpDetailSecret.trim();
    if (!secret) return;
    const origin = captureIntent();
    if (!origin.isCurrent()) return;
    setMcpDetailBusy(targetServer ? `saveKey:${targetServer.id}` : "saveKey");
    setMcpDetailError(null);
    try {
      const server = targetServer
        ? await origin.client.mcp.servers.update({ id: targetServer.id, secret })
        : await createPresetAccount(origin, preset, {
            name: newMcpAccountName.trim() || undefined,
            secret,
          });
      const tested = await origin.client.mcp.servers.test({ id: server.id });
      if (!origin.isCurrent()) return;
      await writeSaved(queryClient, mcpOptions.queryKey, (current) => {
        const list = current ?? [];
        return list.some((item) => item.id === tested.id)
          ? list.map((item) => (item.id === tested.id ? tested : item))
          : [...list, tested];
      });
      await queryClient.invalidateQueries({
        queryKey: queries.mcp.servers.tools.queryKey({ input: { id: tested.id } }),
      });
      setMcpDetailSecret("");
      setUpdatingKeyServerId(null);
      setNewMcpAccountName("");
      setAddingMcpAccount(false);
      setMcpDetail((current) =>
        current && current.kind === "preset"
          ? { ...current, serverId: tested.id, startAddAccount: false }
          : current,
      );
    } catch (err) {
      if (origin.isCurrent()) {
        setMcpDetailError(errorText(err, t`Could not save ${preset.name} key`));
      }
    } finally {
      await queryClient.invalidateQueries({ queryKey: mcpOptions.queryKey }).catch(() => undefined);
      await queryClient
        .invalidateQueries({ queryKey: allAssignmentsOptions.queryKey })
        .catch(() => undefined);
      if (origin.isCurrent()) {
        await refresh(origin).catch(() => undefined);
        setMcpDetailBusy((current) => (current?.startsWith("saveKey") ? null : current));
      }
    }
  }

  async function handleRenameMcpAccount(server: McpServer) {
    const trimmed = (mcpAccountNameDrafts[server.id] ?? server.name).trim();
    const clearDraft = () => setMcpAccountNameDrafts(({ [server.id]: _removed, ...rest }) => rest);
    if (!trimmed || trimmed === server.name) {
      clearDraft();
      return;
    }
    const origin = captureIntent();
    if (!origin.isCurrent()) return;
    setMcpDetailBusy(`rename:${server.id}`);
    setMcpDetailError(null);
    try {
      const updated = await origin.client.mcp.servers.update({ id: server.id, name: trimmed });
      if (!origin.isCurrent()) return;
      await writeSaved(queryClient, mcpOptions.queryKey, (current) =>
        (current ?? []).map((item) => (item.id === server.id ? updated : item)),
      );
      clearDraft();
    } catch (err) {
      if (origin.isCurrent()) {
        setMcpDetailError(errorText(err, t`Could not rename ${server.name}`));
      }
    } finally {
      if (origin.isCurrent()) {
        setMcpDetailBusy((current) => (current === `rename:${server.id}` ? null : current));
      }
    }
  }

  async function connectServerInDetail(server: McpServer) {
    const origin = captureIntent();
    if (!origin.isCurrent()) return;
    setMcpDetailBusy("connect");
    setMcpDetailError(null);
    try {
      await connectMcpOauth(server.id);
    } catch (err) {
      if (origin.isCurrent()) {
        setMcpDetailError(
          errorCode(err) === MCP_OAUTH_CLIENT_REQUIRED
            ? t`This server requires an OAuth client ID or API key. Click Configure to finish setup.`
            : errorText(err, t`Could not connect ${server.name}`),
        );
      }
    } finally {
      await queryClient.invalidateQueries({ queryKey: mcpOptions.queryKey }).catch(() => undefined);
      if (origin.isCurrent()) {
        await refresh(origin).catch(() => undefined);
        setMcpDetailBusy((current) => (current === "connect" ? null : current));
      }
    }
  }

  async function testMcpServerInDetail(server: McpServer) {
    const origin = captureIntent();
    if (!origin.isCurrent()) return;
    setMcpDetailBusy("test");
    setMcpDetailError(null);
    try {
      const updated = await origin.client.mcp.servers.test({ id: server.id });
      if (!origin.isCurrent()) return;
      await writeSaved(queryClient, mcpOptions.queryKey, (current) =>
        (current ?? []).map((item) => (item.id === server.id ? updated : item)),
      );
      await queryClient.invalidateQueries({
        queryKey: queries.mcp.servers.tools.queryKey({ input: { id: server.id } }),
      });
    } catch (err) {
      if (origin.isCurrent()) {
        setMcpDetailError(errorText(err, t`Could not check ${server.name}`));
      }
    } finally {
      if (origin.isCurrent()) {
        await refresh(origin).catch(() => undefined);
        setMcpDetailBusy((current) => (current === "test" ? null : current));
      }
    }
  }

  async function disconnectMcpServerInDetail(server: McpServer) {
    const origin = captureIntent();
    if (!origin.isCurrent()) return;
    setMcpDetailBusy("disconnect");
    setMcpDetailError(null);
    try {
      await origin.client.mcp.oauth.disconnect({ serverId: server.id });
      if (!origin.isCurrent()) return;
      queryClient.removeQueries({
        queryKey: queries.mcp.servers.tools.queryKey({ input: { id: server.id } }),
      });
      await refresh(origin);
    } catch (err) {
      if (origin.isCurrent()) {
        setMcpDetailError(errorText(err, t`Could not disconnect ${server.name}`));
      }
    } finally {
      if (origin.isCurrent()) {
        setMcpDetailBusy((current) => (current === "disconnect" ? null : current));
      }
    }
  }

  async function removeMcpServerInDetail(server: McpServer, returnTo: OverlayView) {
    const origin = captureIntent();
    if (!origin.isCurrent()) return;
    setMcpDetailBusy(`remove:${server.id}`);
    setMcpDetailError(null);
    try {
      await origin.client.mcp.servers.remove({ id: server.id });
      if (!origin.isCurrent()) return;
      queryClient.removeQueries({
        queryKey: queries.mcp.servers.tools.queryKey({ input: { id: server.id } }),
      });
      setConfirmRemoveMcpId(null);
      const remaining = mcpDetailAccounts.filter((item) => item.id !== server.id);
      if (mcpDetail?.kind === "preset" && remaining.length > 0) {
        setMcpDetail({ ...mcpDetail, serverId: remaining[0]!.id });
      } else {
        setMcpDetail(null);
        setView(returnTo);
      }
      await refresh(origin);
    } catch (err) {
      if (origin.isCurrent()) {
        setMcpDetailError(errorText(err, t`Could not remove ${server.name}`));
      }
    } finally {
      if (origin.isCurrent()) {
        setMcpDetailBusy((current) => (current === `remove:${server.id}` ? null : current));
      }
    }
  }

  function renderMcpDetail(target: McpDetailTarget) {
    const preset = mcpDetailPreset;
    const accounts = mcpDetailAccounts;
    const server = mcpDetailServer;
    const title = preset?.name ?? server?.name ?? "MCP";
    const endpoint = preset?.endpoint ?? server?.endpoint ?? server?.command ?? null;
    const description = preset
      ? curatedMcpDescription(preset)
      : server?.description?.trim() ||
        t`Connect your bots to tools and context exposed by this MCP server.`;
    const connected = Boolean(
      server && server.oauthStatus !== "reconnect" && mcpServerReady(server),
    );
    const busy =
      mcpDetailBusy !== null || (preset ? curatedMcpBusy === preset.id : curatedMcpBusy !== null);
    const error = mcpDetailError ?? (preset ? curatedMcpErrors[preset.id] : undefined);
    const allTools = mcpToolsQuery.data ?? [];
    const normalizedFilter = mcpToolQuery.trim().toLowerCase();
    const filteredTools = normalizedFilter
      ? allTools.filter(
          (tool) =>
            tool.name.toLowerCase().includes(normalizedFilter) ||
            mcpToolLabel(tool.name, server?.slug ?? preset?.slug)
              .toLowerCase()
              .includes(normalizedFilter) ||
            tool.description.toLowerCase().includes(normalizedFilter),
        )
      : allTools;
    const shownTools =
      showAllMcpTools || normalizedFilter
        ? filteredTools
        : filteredTools.slice(0, MCP_TOOLS_PREVIEW_LIMIT);
    const knownToolCount = mcpToolsQuery.isSuccess
      ? allTools.length
      : (server?.health.toolCount ?? null);
    const showAddAccountForm = Boolean(
      preset &&
        canManageWorkspace &&
        (addingMcpAccount || (preset.auth === "bearer" && accounts.length === 0)),
    );

    return (
      <div data-testid="mcp-detail" className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="mt-3 -ms-2 text-muted-foreground"
              aria-label={t`Back`}
              disabled={busy}
              onClick={() => closeMcpDetail(target)}
            >
              <ChevronLeft />
            </Button>
            <McpServerIcon server={server} preset={preset} size="lg" />
            <div className="min-w-0 flex-1 pt-1">
              <h2 className="truncate text-[20px] font-semibold text-foreground">{title}</h2>
              {endpoint ? (
                <p className="truncate text-[13px] text-muted-foreground">{endpoint}</p>
              ) : null}
            </div>
          </div>
          {canManageWorkspace && preset ? (
            <div className="flex flex-wrap items-center gap-2 pt-1.5">
              {accounts.length === 0 && preset.auth !== "bearer" ? (
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleConnectCuratedMcp(preset)}
                >
                  {curatedMcpBusy === preset.id ? (
                    <Trans>Connecting…</Trans>
                  ) : (
                    <Trans>Connect</Trans>
                  )}
                </Button>
              ) : accounts.length > 0 && !addingMcpAccount ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setMcpDetailSecret("");
                    setUpdatingKeyServerId(null);
                    setNewMcpAccountName(nextPresetAccountIdentity(preset, mcpServers).name);
                    setAddingMcpAccount(true);
                  }}
                >
                  <Plus />
                  <Trans>Add account</Trans>
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>

        <section className="space-y-3">
          <p className="text-[14.5px] leading-6 text-muted-foreground">{description}</p>
          {preset?.auth === "none" ? (
            <p className="text-[13px] text-muted-foreground">
              <Trans>No API key or account sign-in required.</Trans>
            </p>
          ) : null}
          {showAddAccountForm && preset ? (
            <form
              data-testid={
                preset.auth === "bearer" ? "mcp-detail-key-form" : "mcp-add-account-form"
              }
              className="space-y-3 rounded-xl border border-border/70 bg-background/40 px-4 py-3.5"
              onSubmit={(event) => {
                event.preventDefault();
                if (preset.auth === "bearer") void handleSaveCuratedKeyMcp(preset);
                else void handleAddPresetAccount(preset);
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <FieldLabel
                  htmlFor={
                    preset.auth === "bearer" ? "curated-mcp-secret" : "curated-mcp-account-name"
                  }
                >
                  {preset.auth === "bearer" ? (preset.secretLabel ?? t`API key`) : t`Account name`}
                </FieldLabel>
                {preset.auth === "bearer" && preset.secretHelpUrl ? (
                  <a
                    href={preset.secretHelpUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[12.5px] text-muted-foreground hover:text-foreground"
                  >
                    <Trans>Get key</Trans>
                    <ArrowUpRight size={13} />
                  </a>
                ) : null}
              </div>
              {preset.auth === "bearer" ? (
                <div className="grid gap-2">
                  <Input
                    id="curated-mcp-secret"
                    type="password"
                    autoComplete="off"
                    value={mcpDetailSecret}
                    disabled={busy}
                    onChange={(event) => setMcpDetailSecret(event.target.value)}
                    placeholder={preset.secretPlaceholder ?? t`Paste key or token`}
                    className="min-w-0 flex-1"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      id="curated-mcp-account-name"
                      aria-label={t`Account name`}
                      value={newMcpAccountName}
                      disabled={busy}
                      maxLength={120}
                      onChange={(event) => setNewMcpAccountName(event.target.value)}
                      placeholder={nextPresetAccountIdentity(preset, mcpServers).name}
                      className="min-w-0 flex-1"
                    />
                    <Button type="submit" disabled={busy || !mcpDetailSecret.trim()}>
                      {mcpDetailBusy === "saveKey" ? (
                        <Trans>Saving…</Trans>
                      ) : (
                        <Trans>Save &amp; connect</Trans>
                      )}
                    </Button>
                    {accounts.length > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          setAddingMcpAccount(false);
                          setNewMcpAccountName("");
                          setMcpDetailSecret("");
                        }}
                      >
                        <Trans>Cancel</Trans>
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    id="curated-mcp-account-name"
                    aria-label={t`Account name`}
                    value={newMcpAccountName}
                    disabled={busy}
                    maxLength={120}
                    onChange={(event) => setNewMcpAccountName(event.target.value)}
                    placeholder={nextPresetAccountIdentity(preset, mcpServers).name}
                    className="min-w-0 flex-1"
                  />
                  <Button type="submit" disabled={busy}>
                    {mcpDetailBusy === "addAccount" ? (
                      <Trans>Connecting…</Trans>
                    ) : (
                      <Trans>Connect account</Trans>
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      setAddingMcpAccount(false);
                      setNewMcpAccountName("");
                    }}
                  >
                    <Trans>Cancel</Trans>
                  </Button>
                </div>
              )}
            </form>
          ) : null}
          {accounts.length > 0 ? (
            <div data-testid="mcp-detail-accounts" className="space-y-2.5">
              {accounts.map((account) => {
                const accountConnected =
                  account.oauthStatus !== "reconnect" && mcpServerReady(account);
                const accountReconnect = account.oauthStatus === "reconnect";
                const isSelected = server?.id === account.id;
                const everywhere = reachesOtherSpaces(account.availability, spaceCount);
                const confirming = confirmRemoveMcpId === account.id;
                const isUpdatingKey = updatingKeyServerId === account.id;
                return (
                  <div
                    key={account.id}
                    data-testid={`mcp-account-${account.id}`}
                    className={`space-y-2.5 rounded-xl border px-4 py-3 ${
                      accounts.length > 1 && isSelected
                        ? "border-ring/70 bg-background/60"
                        : "border-border/70 bg-background/40"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {canManageWorkspace ? (
                            <Input
                              aria-label={t`Account name`}
                              value={mcpAccountNameDrafts[account.id] ?? account.name}
                              maxLength={120}
                              disabled={busy}
                              className="h-8 w-56 rounded-lg border-transparent bg-transparent px-2 text-[14px] font-medium shadow-none hover:bg-accent/60 focus-visible:bg-background"
                              onFocus={() => {
                                if (target.kind === "preset" && !isSelected) {
                                  setMcpDetail({ ...target, serverId: account.id });
                                }
                              }}
                              onChange={(event) =>
                                setMcpAccountNameDrafts((current) => ({
                                  ...current,
                                  [account.id]: event.target.value,
                                }))
                              }
                              onBlur={() => void handleRenameMcpAccount(account)}
                              onKeyDown={(event) => {
                                if (event.nativeEvent.isComposing || event.keyCode === 229) {
                                  if (event.key === "Escape") event.stopPropagation();
                                  return;
                                }
                                if (event.key === "Enter") event.currentTarget.blur();
                                if (event.key === "Escape") {
                                  setMcpAccountNameDrafts(
                                    ({ [account.id]: _removed, ...rest }) => rest,
                                  );
                                }
                              }}
                            />
                          ) : (
                            <button
                              type="button"
                              className="text-start text-[14px] font-medium text-foreground"
                              onClick={() => {
                                if (target.kind === "preset") {
                                  setMcpDetail({ ...target, serverId: account.id });
                                }
                              }}
                            >
                              {account.name}
                            </button>
                          )}
                          <span className="text-[12.5px] text-muted-foreground">
                            {mcpServerAuthLabel(account)}
                          </span>
                          {accounts.length > 1 && !isSelected ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-[12px]"
                              onClick={() => {
                                if (target.kind === "preset") {
                                  setMcpDetail({ ...target, serverId: account.id });
                                }
                              }}
                            >
                              <Trans>Inspect tools</Trans>
                            </Button>
                          ) : null}
                        </div>
                        <McpServerHealthLine
                          health={account.health}
                          checking={mcpDetailBusy === "test" && isSelected}
                        />
                      </div>
                      {canManageWorkspace ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <AccountPermissionsControl
                            accountName={account.name}
                            permissionMode={account.permissionMode}
                            allowedTools={account.allowedTools}
                            canManage={canManageWorkspace}
                            disabled={busy}
                            loadTools={async () => {
                              const origin = captureIntent();
                              const loaded = await origin.client.mcp.servers.tools({
                                id: account.id,
                              });
                              return loaded.map((tool) => ({
                                name: tool.name,
                                label: mcpToolLabel(tool.name, account.slug),
                                description: tool.description,
                                readOnly: tool.readOnly === true,
                              }));
                            }}
                            onSave={(next) => setServerPermissions(account, next)}
                          />
                          <AgentAccessControl
                            bots={bots}
                            access={accessOf(account)}
                            alwaysShow
                            disabled={!allAssignmentsReady || busy}
                            onChange={(next) => void setServerAgents(account, next)}
                          />
                          {!sharedWorkspace ? (
                            <AvailabilityControl
                              kind="mcpServer"
                              id={account.id}
                              availability={account.availability}
                              onChanged={refresh}
                            />
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                    {canManageWorkspace ? (
                      <div className="flex flex-wrap items-center gap-2 border-t border-border/50 pt-2">
                        {!accountConnected && preset?.auth !== "bearer" ? (
                          preset ||
                          ((account.transport !== "stdio" || Boolean(account.oauthClientId)) &&
                            account.enabled) ? (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={busy}
                              onClick={() => void connectServerInDetail(account)}
                            >
                              {mcpDetailBusy === "connect" && isSelected ? (
                                <Trans>Connecting…</Trans>
                              ) : accountReconnect ? (
                                <Trans>Reconnect</Trans>
                              ) : (
                                <Trans>Connect</Trans>
                              )}
                            </Button>
                          ) : null
                        ) : null}
                        {preset?.auth === "bearer" ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            onClick={() => {
                              setMcpDetailSecret("");
                              setAddingMcpAccount(false);
                              setUpdatingKeyServerId(isUpdatingKey ? null : account.id);
                            }}
                          >
                            {isUpdatingKey ? <Trans>Cancel</Trans> : <Trans>Update key</Trans>}
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() => {
                            if (target.kind === "preset" && !isSelected) {
                              setMcpDetail({ ...target, serverId: account.id });
                            }
                            void testMcpServerInDetail(account);
                          }}
                        >
                          {mcpDetailBusy === "test" && isSelected ? (
                            <Trans>Checking…</Trans>
                          ) : (
                            <Trans>Test</Trans>
                          )}
                        </Button>
                        {onOpenMcp ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            onClick={() => onOpenMcp(account.id)}
                          >
                            <Trans>Configure</Trans>
                          </Button>
                        ) : null}
                        {account.oauthStatus === "connected" ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            onClick={() => void disconnectMcpServerInDetail(account)}
                          >
                            {mcpDetailBusy === "disconnect" && isSelected ? (
                              <Trans>Disconnecting…</Trans>
                            ) : (
                              <Trans>Disconnect</Trans>
                            )}
                          </Button>
                        ) : null}
                        {confirming ? (
                          <>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={busy}
                              onClick={() => setConfirmRemoveMcpId(null)}
                            >
                              <Trans>Cancel</Trans>
                            </Button>
                            <Button
                              type="button"
                              variant="destructive"
                              size="sm"
                              disabled={busy}
                              onClick={() => void removeMcpServerInDetail(account, target.returnTo)}
                            >
                              {mcpDetailBusy === `remove:${account.id}` ? (
                                <Trans>Removing…</Trans>
                              ) : everywhere ? (
                                <Trans>Remove from every space?</Trans>
                              ) : (
                                <Trans>Confirm removal</Trans>
                              )}
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            onClick={() => setConfirmRemoveMcpId(account.id)}
                          >
                            <Trans>Remove</Trans>
                          </Button>
                        )}
                      </div>
                    ) : null}
                    {isUpdatingKey && preset?.auth === "bearer" ? (
                      <form
                        data-testid="mcp-detail-key-form"
                        className="flex flex-wrap items-center gap-2 border-t border-border/50 pt-2.5"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void handleSaveCuratedKeyMcp(preset, account);
                        }}
                      >
                        <Input
                          type="password"
                          autoComplete="off"
                          value={mcpDetailSecret}
                          disabled={busy}
                          onChange={(event) => setMcpDetailSecret(event.target.value)}
                          placeholder={preset.secretPlaceholder ?? t`Paste key or token`}
                          className="min-w-0 flex-1"
                        />
                        <Button type="submit" size="sm" disabled={busy || !mcpDetailSecret.trim()}>
                          {mcpDetailBusy === `saveKey:${account.id}` ? (
                            <Trans>Saving…</Trans>
                          ) : (
                            <Trans>Update key</Trans>
                          )}
                        </Button>
                      </form>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
        </section>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <section data-testid="mcp-detail-tools" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="flex items-center gap-2 text-[14px] font-medium text-foreground">
              <Trans>Available tools</Trans>
              {accounts.length > 1 && server ? (
                <Badge variant="secondary" className="h-5 px-2 text-[11px] font-normal">
                  {server.name}
                </Badge>
              ) : null}
              {knownToolCount !== null ? (
                <span className="text-muted-foreground">{knownToolCount}</span>
              ) : null}
            </h3>
            {allTools.length > 12 ? (
              <Input
                value={mcpToolQuery}
                onChange={(event) => setMcpToolQuery(event.target.value)}
                aria-label={t`Filter tools`}
                placeholder={t`Filter tools`}
                className="h-8 w-56 rounded-lg text-[13px]"
              />
            ) : null}
          </div>

          {!server || !connected ? (
            <p className="rounded-xl border border-border/70 bg-background/40 px-4 py-3 text-[13.5px] text-muted-foreground">
              {server ? (
                <Trans>Reconnect or test this server to inspect its available tools.</Trans>
              ) : (
                <Trans>Connect this integration to inspect its available tools.</Trans>
              )}
            </p>
          ) : mcpToolsQuery.isPending && mcpToolsQuery.isFetching ? (
            <div className="flex items-center gap-2.5 rounded-xl border border-border/70 bg-background/40 px-4 py-4 text-[13.5px] text-muted-foreground">
              <Spinner className="size-4" aria-label={t`Loading tools…`} />
              <Trans>Loading tools…</Trans>
            </div>
          ) : allTools.length === 0 ? (
            <p className="rounded-xl border border-border/70 bg-background/40 px-4 py-3 text-[13.5px] text-muted-foreground">
              <Trans>No tools reported by this server.</Trans>
            </p>
          ) : filteredTools.length === 0 ? (
            <p className="rounded-xl border border-border/70 bg-background/40 px-4 py-3 text-[13.5px] text-muted-foreground">
              <Trans>No tools match your search.</Trans>
            </p>
          ) : (
            <div className="space-y-3">
              <ul className="divide-y divide-border/60 rounded-xl border border-border/70">
                {shownTools.map((tool) => (
                  <li key={tool.name} className="space-y-1 px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-medium text-foreground">
                        {mcpToolLabel(tool.name, server.slug)}
                      </span>
                      {tool.readOnly === true ? (
                        <Badge variant="secondary" className="h-5 px-2 text-[11px] font-normal">
                          <Trans>Read-only</Trans>
                        </Badge>
                      ) : null}
                      {!isIntegrationToolAllowed(
                        { name: tool.name, readOnly: tool.readOnly === true },
                        {
                          permissionMode: normalizeIntegrationPermissionMode(server.permissionMode),
                          allowedTools: normalizeIntegrationAllowedTools(server.allowedTools),
                        },
                      ) ? (
                        <Badge variant="destructive" className="h-5 px-2 text-[11px] font-normal">
                          <Trans>Denied</Trans>
                        </Badge>
                      ) : null}
                      <code className="font-mono text-[11.5px] text-muted-foreground">
                        {tool.name}
                      </code>
                    </div>
                    {tool.description ? (
                      <p className="line-clamp-2 text-[12.5px] text-muted-foreground">
                        {tool.description}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
              {filteredTools.length > shownTools.length ? (
                <div className="flex justify-center">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setShowAllMcpTools(true)}
                  >
                    <Plural
                      value={filteredTools.length}
                      one="Show all # tool"
                      other="Show all # tools"
                    />
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </section>
      </div>
    );
  }

  function renderCuratedMcpCard(preset: CuratedRemoteMcpPreset) {
    const accounts = findServersForCuratedPreset(preset, mcpServers);
    const existing = accounts[0];
    const connectedAccounts = accounts.filter(
      (account) => account.oauthStatus !== "reconnect" && mcpServerReady(account),
    );
    const connected = connectedAccounts.length > 0;
    const reconnectRequired = accounts.length === 1 && existing?.oauthStatus === "reconnect";
    const busy = curatedMcpBusy === preset.id;
    const error = curatedMcpErrors[preset.id];
    return (
      <div
        key={preset.id}
        data-testid={`curated-mcp-card-${preset.id}`}
        className={`flex min-w-0 flex-col justify-center rounded-xl border border-border/70 bg-background/40 px-3.5 py-3 ${ROW_HOVER}`}
      >
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() =>
              openMcpDetail({ kind: "preset", presetId: preset.id, returnTo: "browse" })
            }
          >
            <RemoteMcpBrandIcon id={preset.id} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] font-medium text-foreground">{preset.name}</div>
              <p className="line-clamp-2 text-[13px] text-muted-foreground">
                {accounts.length > 1 ? (
                  connectedAccounts.length > 0 ? (
                    <Plural
                      value={connectedAccounts.length}
                      one="# account connected"
                      other="# accounts connected"
                    />
                  ) : (
                    <Plural
                      value={accounts.length}
                      one="# account configured"
                      other="# accounts configured"
                    />
                  )
                ) : connected ? (
                  <Trans>Connected</Trans>
                ) : reconnectRequired ? (
                  <Trans>Reconnect required</Trans>
                ) : (
                  curatedMcpDescription(preset)
                )}
              </p>
            </div>
          </button>
          {!canManageWorkspace ? (
            <span className="shrink-0 text-xs text-muted-foreground">
              {connected ? <Trans>Connected</Trans> : <Trans>Admin only</Trans>}
            </span>
          ) : accounts.length > 1 ? (
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  openMcpDetail({
                    kind: "preset",
                    presetId: preset.id,
                    startAddAccount: true,
                    returnTo: "browse",
                  })
                }
              >
                <Trans>Add account</Trans>
              </Button>
            </div>
          ) : connected && existing ? (
            <div className="flex shrink-0 items-center gap-1.5">
              <AgentAccessControl
                bots={bots}
                access={accessOf(existing)}
                alwaysShow
                disabled={!allAssignmentsReady}
                onChange={(next) => void setServerAgents(existing, next)}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  openMcpDetail({
                    kind: "preset",
                    presetId: preset.id,
                    startAddAccount: true,
                    returnTo: "browse",
                  })
                }
              >
                <Trans>Add account</Trans>
              </Button>
              {onOpenMcp ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onOpenMcp(existing.id)}
                >
                  <Trans>Manage</Trans>
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={curatedMcpBusy !== null}
                onClick={() => void handleConnectCuratedMcp(preset)}
              >
                {busy ? (
                  <Trans>Connecting…</Trans>
                ) : reconnectRequired ? (
                  <Trans>Reconnect</Trans>
                ) : preset.auth === "bearer" ? (
                  <Trans>Add key</Trans>
                ) : (
                  <Trans>Connect</Trans>
                )}
              </Button>
              {existing && onOpenMcp ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onOpenMcp(existing.id)}
                >
                  <Trans>Configure</Trans>
                </Button>
              ) : null}
            </div>
          )}
        </div>
        {canManageWorkspace && accounts.length > 1 ? (
          <div className="mt-3 space-y-2 border-t border-border/60 pt-2.5">
            {accounts.map((account) => {
              const accountReconnect = account.oauthStatus === "reconnect";
              return (
                <div
                  key={account.id}
                  data-testid={`curated-mcp-account-${account.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 text-[13px]"
                >
                  <button
                    type="button"
                    className="flex min-w-0 items-center gap-2 truncate font-medium text-foreground hover:underline"
                    onClick={() =>
                      openMcpDetail({
                        kind: "preset",
                        presetId: preset.id,
                        serverId: account.id,
                        returnTo: "browse",
                      })
                    }
                  >
                    <span className="truncate">{account.name}</span>
                    {accountReconnect ? (
                      <Badge variant="destructive" className="h-5 px-1.5 text-[10.5px] font-normal">
                        <Trans>Reconnect</Trans>
                      </Badge>
                    ) : null}
                  </button>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <AgentAccessControl
                      bots={bots}
                      access={accessOf(account)}
                      alwaysShow
                      disabled={!allAssignmentsReady}
                      onChange={(next) => void setServerAgents(account, next)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="mt-2 text-[12px] text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  function canConnectManagedDirectly(provider: ManagedIntegrationId): boolean {
    const accountsBridge = desktopBridge()?.accounts;
    return Boolean(
      accountsBridge?.organizationIntegrationsOverview &&
        managedOverview &&
        (accountsBridge.beginIntegrationConnect ||
          (provider === "gmail" && accountsBridge.beginGmailConnect)),
    );
  }

  function canDisconnectManaged(provider: ManagedIntegrationId): boolean {
    const accountsBridge = desktopBridge()?.accounts;
    return Boolean(
      accountsBridge?.disconnectIntegration ||
        (provider === "gmail" && accountsBridge?.disconnectGmail),
    );
  }

  async function handleConnectManaged(provider: ManagedIntegrationId) {
    const accountsBridge = desktopBridge()?.accounts;
    const begin = accountsBridge?.beginIntegrationConnect
      ? () => accountsBridge.beginIntegrationConnect!(provider)
      : provider === "gmail" && accountsBridge?.beginGmailConnect
        ? () => accountsBridge.beginGmailConnect!()
        : null;
    if (!begin) return;
    const preset = findManagedIntegrationPreset(provider);
    setManagedError(null);
    setManagedBusy(`connect:${provider}`);
    const origin = captureRpcContext();
    try {
      await begin();
      if (mounted.current && origin.isCurrent()) setManagedConnectingProvider(provider);
    } catch (error) {
      if (mounted.current && origin.isCurrent()) {
        setManagedError(errorText(error, t`Could not start ${preset?.name ?? provider} sign-in`));
      }
    } finally {
      if (mounted.current && origin.isCurrent()) setManagedBusy(null);
    }
  }

  async function handleDisconnectManaged(provider: ManagedIntegrationId, connectionId: string) {
    const accountsBridge = desktopBridge()?.accounts;
    const disconnect = accountsBridge?.disconnectIntegration
      ? () => accountsBridge.disconnectIntegration!(provider, connectionId)
      : provider === "gmail" && accountsBridge?.disconnectGmail
        ? () => accountsBridge.disconnectGmail!(connectionId)
        : null;
    if (!disconnect) return;
    const preset = findManagedIntegrationPreset(provider);
    setManagedError(null);
    setManagedBusy(connectionId);
    const origin = captureRpcContext();
    try {
      await disconnect();
      await refreshManagedOverview();
    } catch (error) {
      if (mounted.current && origin.isCurrent()) {
        setManagedError(errorText(error, t`Could not disconnect ${preset?.name ?? provider}`));
      }
    } finally {
      if (mounted.current && origin.isCurrent()) setManagedBusy(null);
    }
  }

  async function updateManagedBotAccess(
    connectionId: string,
    workspaceId: string,
    prevAllBots: boolean,
    currentIds: string[],
    next: AgentAccess,
  ) {
    const setAccess = desktopBridge()?.accounts?.setIntegrationBotAccess;
    if (!setAccess) return;
    const workspaceBotIds = bots.map((bot) => bot.id);
    const desiredIds = next.allBots
      ? workspaceBotIds
      : prevAllBots && next.botIds.length === workspaceBotIds.length
        ? []
        : next.botIds;
    const desiredSet = new Set(desiredIds);
    const currentSet = new Set(currentIds);
    const updates = workspaceBotIds
      .filter((id) => desiredSet.has(id) !== currentSet.has(id))
      .map((id) => ({ id, allowed: desiredSet.has(id) }));
    if (updates.length === 0) return;
    setManagedError(null);
    setManagedBusy(connectionId);
    const origin = captureRpcContext();
    try {
      await Promise.all(
        updates.map(({ id, allowed }) => setAccess(connectionId, workspaceId, id, allowed)),
      );
    } catch (error) {
      if (mounted.current && origin.isCurrent()) {
        setManagedError(errorText(error, t`Could not update integration access`));
      }
    } finally {
      try {
        await refreshManagedOverview();
      } catch {
        // Keep any failure already reported above.
      }
      if (mounted.current && origin.isCurrent()) setManagedBusy(null);
    }
  }

  function managedConnectionsFor(provider: ManagedIntegrationId) {
    return (managedOverview?.connections ?? []).filter(
      (connection) => connection.provider === provider && connection.connected,
    );
  }

  function managedAccessFor(connectionId: string) {
    const currentWorkspaceSummary = managedOverview?.workspaces.find(
      (ws) => ws.workspaceId === managedOverview.currentWorkspaceId,
    );
    const grantedIds =
      currentWorkspaceSummary?.integrations
        .find((entry) => entry.connectionId === connectionId)
        ?.bots.map((bot) => bot.id) ?? [];
    const access: AgentAccess = {
      allBots: bots.length > 0 && bots.every((bot) => grantedIds.includes(bot.id)),
      botIds: grantedIds,
    };
    return { grantedIds, access };
  }

  function renderManagedIntegrationCard(
    preset: ManagedIntegrationPreset,
    returnTo: OverlayView = "browse",
  ) {
    const canConnectDirectly = canConnectManagedDirectly(preset.id);
    const providerConnections = managedConnectionsFor(preset.id);
    const firstConnection = providerConnections[0];
    const accountsBridge = desktopBridge()?.accounts;
    const isConnecting = managedConnectingProvider === preset.id;
    return (
      <div
        key={`managed-${preset.id}`}
        data-testid={`managed-integration-card-${preset.id}`}
        className={`flex min-w-0 flex-col justify-center rounded-xl border border-border/70 bg-background/40 px-3.5 py-3 ${ROW_HOVER}`}
      >
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setManagedDetail({ id: preset.id, returnTo })}
          >
            <ManagedIntegrationBrandIcon id={preset.id} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] font-medium text-foreground">{preset.name}</div>
              <p className="line-clamp-2 text-[13px] text-muted-foreground">
                {providerConnections.length > 1 ? (
                  <Plural
                    value={providerConnections.length}
                    one="# account connected"
                    other="# accounts connected"
                  />
                ) : providerConnections.length === 1 ? (
                  <Trans>Connected</Trans>
                ) : (
                  managedIntegrationDescription(preset)
                )}
              </p>
            </div>
          </button>
          {!canManageWorkspace ? (
            <span className="shrink-0 text-xs text-muted-foreground">
              {providerConnections.length > 0 ? (
                <Trans>Connected</Trans>
              ) : (
                <Trans>Admin only</Trans>
              )}
            </span>
          ) : providerConnections.length > 1 && canConnectDirectly ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="shrink-0"
              disabled={managedBusy !== null}
              onClick={() => void handleConnectManaged(preset.id)}
            >
              <Trans>Add account</Trans>
            </Button>
          ) : providerConnections.length === 1 &&
            firstConnection &&
            canConnectDirectly &&
            managedOverview ? (
            (() => {
              const { grantedIds, access } = managedAccessFor(firstConnection.id);
              return (
                <div className="flex shrink-0 items-center gap-1.5">
                  <AgentAccessControl
                    bots={bots}
                    access={access}
                    alwaysShow
                    disabled={managedBusy !== null || !accountsBridge?.setIntegrationBotAccess}
                    onChange={(next) =>
                      void updateManagedBotAccess(
                        firstConnection.id,
                        managedOverview.currentWorkspaceId,
                        access.allBots,
                        grantedIds,
                        next,
                      )
                    }
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={managedBusy !== null}
                    onClick={() => void handleConnectManaged(preset.id)}
                  >
                    <Trans>Add account</Trans>
                  </Button>
                </div>
              );
            })()
          ) : canConnectDirectly ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="shrink-0"
              disabled={managedBusy !== null}
              onClick={() => void handleConnectManaged(preset.id)}
            >
              {managedBusy === `connect:${preset.id}` ? (
                <Trans>Connecting…</Trans>
              ) : (
                <Trans>Connect</Trans>
              )}
            </Button>
          ) : orgIntegrationsUrl ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="shrink-0"
              onClick={() => window.open(orgIntegrationsUrl, "_blank", "noopener,noreferrer")}
            >
              <Trans>Manage</Trans>
            </Button>
          ) : null}
        </div>
        {canManageWorkspace &&
        canConnectDirectly &&
        managedOverview &&
        providerConnections.length > 1 ? (
          <div className="mt-3 space-y-2 border-t border-border/60 pt-2.5">
            {providerConnections.map((connection, index) => {
              const { grantedIds, access } = managedAccessFor(connection.id);
              return (
                <div
                  key={connection.id}
                  data-testid={`managed-connection-${connection.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 text-[13px]"
                >
                  <button
                    type="button"
                    className="truncate font-medium text-foreground hover:underline"
                    onClick={() => setManagedDetail({ id: preset.id, returnTo })}
                  >
                    {t`${preset.name} #${index + 1}`}
                  </button>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <AgentAccessControl
                      bots={bots}
                      access={access}
                      alwaysShow
                      disabled={managedBusy !== null || !accountsBridge?.setIntegrationBotAccess}
                      onChange={(next) =>
                        void updateManagedBotAccess(
                          connection.id,
                          managedOverview.currentWorkspaceId,
                          access.allBots,
                          grantedIds,
                          next,
                        )
                      }
                    />
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
        {isConnecting ? (
          <p className="mt-2 text-[12px] text-muted-foreground">
            <Trans>Finish signing in to {preset.vendorName} in your browser.</Trans>
          </p>
        ) : null}
      </div>
    );
  }

  function renderManagedIntegrationDetail(target: {
    id: ManagedIntegrationId;
    returnTo: OverlayView;
  }) {
    const preset = findManagedIntegrationPreset(target.id);
    if (!preset) return null;
    const canConnectDirectly = canConnectManagedDirectly(preset.id);
    const providerConnections = managedConnectionsFor(preset.id);
    const accountsBridge = desktopBridge()?.accounts;
    const isConnecting = managedConnectingProvider === preset.id;
    return (
      <div data-testid={`managed-integration-detail-${preset.id}`} className="max-w-2xl space-y-6">
        <div className="flex items-center justify-between gap-3">
          {renderViewTitle(preset.name, () => {
            setManagedDetail(null);
            setView(target.returnTo);
          })}
          {orgIntegrationsUrl ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => window.open(orgIntegrationsUrl, "_blank", "noopener,noreferrer")}
            >
              <Trans>Ork Accounts</Trans>
              <ArrowUpRight size={14} />
            </Button>
          ) : null}
        </div>
        <div className="flex items-start gap-4">
          <ManagedIntegrationBrandIcon id={preset.id} size="lg" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[20px] font-semibold text-foreground">{preset.name}</h3>
              <Badge variant={providerConnections.length > 0 ? "default" : "secondary"}>
                {providerConnections.length > 0 ? (
                  <Plural
                    value={providerConnections.length}
                    one="# connected"
                    other="# connected"
                  />
                ) : (
                  <Trans>Not connected</Trans>
                )}
              </Badge>
            </div>
            <p className="text-[14px] leading-6 text-muted-foreground">
              {managedIntegrationDescription(preset)}
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {canManageWorkspace && canConnectDirectly ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={managedBusy !== null}
                  onClick={() => void handleConnectManaged(preset.id)}
                >
                  {managedBusy === `connect:${preset.id}` ? (
                    <Trans>Connecting…</Trans>
                  ) : providerConnections.length > 0 ? (
                    <Trans>Add account</Trans>
                  ) : (
                    <Trans>Connect</Trans>
                  )}
                </Button>
              ) : orgIntegrationsUrl ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => window.open(orgIntegrationsUrl, "_blank", "noopener,noreferrer")}
                >
                  <Trans>Manage in Ork Accounts</Trans>
                  <ArrowUpRight size={14} />
                </Button>
              ) : null}
            </div>
          </div>
        </div>
        {isConnecting ? (
          <p className="rounded-xl border border-border/70 bg-muted/40 px-4 py-3 text-[13px] text-muted-foreground">
            <Trans>Finish signing in to {preset.vendorName} in your browser.</Trans>
          </p>
        ) : null}
        {managedError ? (
          <p role="alert" className="text-[13px] text-destructive">
            {managedError}
          </p>
        ) : null}
        <section className="space-y-3">
          <SectionHeading as="h3">
            <Trans>Connected accounts</Trans>
          </SectionHeading>
          {providerConnections.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border/70 px-4 py-5 text-[13.5px] text-muted-foreground">
              <Trans>No {preset.name} accounts connected in this organization yet.</Trans>
            </p>
          ) : (
            <div className="space-y-2.5">
              {providerConnections.map((connection, index) => {
                const { grantedIds, access } = managedAccessFor(connection.id);
                return (
                  <div
                    key={connection.id}
                    data-testid={`managed-connection-${connection.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-background/40 px-4 py-3"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[14px] font-medium text-foreground">
                        {providerConnections.length === 1
                          ? preset.name
                          : t`${preset.name} #${index + 1}`}
                      </div>
                      <p className="font-mono text-[11.5px] text-muted-foreground">
                        {connection.id.slice(0, 8)}
                      </p>
                    </div>
                    {canManageWorkspace && managedOverview ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <AccountPermissionsControl
                          accountName={
                            providerConnections.length === 1
                              ? preset.name
                              : t`${preset.name} #${index + 1}`
                          }
                          permissionMode={connection.permissionMode}
                          allowedTools={connection.allowedTools}
                          canManage={Boolean(accountsBridge?.setIntegrationPermissions)}
                          disabled={managedBusy !== null}
                          loadTools={
                            accountsBridge?.listIntegrationTools
                              ? async () => {
                                  const response = await accountsBridge.listIntegrationTools!(
                                    connection.id,
                                  );
                                  return response.tools;
                                }
                              : undefined
                          }
                          onSave={async (next) => {
                            if (!accountsBridge?.setIntegrationPermissions) return;
                            await accountsBridge.setIntegrationPermissions(
                              connection.id,
                              next.permissionMode,
                              next.allowedTools,
                            );
                            await refreshManagedOverview();
                          }}
                        />
                        <AgentAccessControl
                          bots={bots}
                          access={access}
                          alwaysShow
                          disabled={
                            managedBusy !== null || !accountsBridge?.setIntegrationBotAccess
                          }
                          onChange={(next) =>
                            void updateManagedBotAccess(
                              connection.id,
                              managedOverview.currentWorkspaceId,
                              access.allBots,
                              grantedIds,
                              next,
                            )
                          }
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={managedBusy !== null || !canDisconnectManaged(preset.id)}
                          onClick={() => void handleDisconnectManaged(preset.id, connection.id)}
                        >
                          <Trans>Disconnect</Trans>
                        </Button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    );
  }

  function leaveSource() {
    sourceFormGeneration.current += 1;
    setPending((current) => (current === "install-source" ? null : current));
    setSourcePresetId(null);
    setCredential("");
    setSourceKind(null);
    setSourceError(null);
    setSourceHint(null);
    setView(sourceBack);
  }

  function renderAddMenu() {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon-sm" aria-label={t`Add custom`} />}
        >
          <Plus />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem onClick={() => openAddView("github")}>
            <Trans>From GitHub</Trans>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => beginSource("mcp")}>
            <Trans>MCP server</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => beginSource("api")}>OpenAPI</DropdownMenuItem>
          <DropdownMenuItem onClick={() => beginSource("graphql")}>GraphQL</DropdownMenuItem>
          {presets.map((preset) => (
            <DropdownMenuItem key={preset.id} onClick={() => beginSource(preset.kind, preset)}>
              {preset.label}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => openAddView("browseMcp")}>
            <Trans>Browse MCP servers</Trans>
          </DropdownMenuItem>
          {catalogFeedEnabled ? (
            <DropdownMenuItem onClick={() => openAddView("domain")}>
              <Trans>Search by domain</Trans>
            </DropdownMenuItem>
          ) : null}
          {onOpenMcp ? (
            <DropdownMenuItem onClick={() => onOpenMcp()}>
              <Trans>Manage MCP servers</Trans>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={openRequestView}>
            <Trans>Request an integration</Trans>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  function renderViewTitle(title: ReactNode, onBack: () => void) {
    return (
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="-ms-2 text-muted-foreground"
          aria-label={t`Back`}
          onClick={onBack}
        >
          <ChevronLeft />
        </Button>
        <h2 className="text-[17px] font-medium text-foreground">{title}</h2>
      </div>
    );
  }

  function renderGithubImport() {
    return (
      <div data-testid="plugin-git-import" className="max-w-xl space-y-6">
        {renderViewTitle(<Trans>From GitHub</Trans>, () => setView("browse"))}
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            const source = gitSource.trim();
            if (!source) return;
            openPlugin({
              source,
              installedSource: source.replace(/\/$/, ""),
              name: source.replace(/\/$/, "").split("/").pop() ?? source,
            });
          }}
        >
          <Field>
            <FieldLabel htmlFor="plugin-git-url">
              <Trans>Plugin GitHub URL</Trans>
            </FieldLabel>
            <Input
              id="plugin-git-url"
              value={gitSource}
              onChange={(event) => setGitSource(event.target.value)}
              placeholder="https://github.com/owner/plugin"
              maxLength={2048}
              autoFocus
            />
          </Field>
          <Button type="submit" disabled={!gitSource.trim()}>
            <Trans>Preview</Trans>
          </Button>
        </form>
      </div>
    );
  }

  function renderSourceForm() {
    if (!sourceKind) return null;
    const custom = sourcePresetId === null;
    return (
      <div data-testid="integrations-source-form" className="max-w-xl space-y-6">
        {renderViewTitle(
          selectedPreset ? (
            selectedPreset.label
          ) : sourceKind === "mcp" ? (
            <Trans>MCP server</Trans>
          ) : sourceKind === "graphql" ? (
            "GraphQL"
          ) : (
            "OpenAPI"
          ),
          leaveSource,
        )}
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void installSource();
          }}
        >
          <Field>
            <FieldLabel htmlFor="source-name">
              <Trans>Name</Trans>
            </FieldLabel>
            <Input
              id="source-name"
              value={sourceName}
              onChange={(event) => {
                sourceRevision.current += 1;
                setSourceName(event.target.value);
              }}
              autoFocus
            />
          </Field>
          {custom || selectedPreset?.endpoint === "input" ? (
            <Field>
              <FieldLabel htmlFor="source-url">URL</FieldLabel>
              <Input
                id="source-url"
                value={sourceUrl}
                onChange={(event) => {
                  sourceRevision.current += 1;
                  setSourceUrl(event.target.value);
                }}
                placeholder={
                  sourceKind === "mcp"
                    ? "https://example.com/mcp"
                    : sourceKind === "graphql"
                      ? "https://example.com/graphql"
                      : "https://example.com/openapi.json"
                }
              />
            </Field>
          ) : null}
          {custom ? (
            <Field>
              <FieldLabel htmlFor="source-auth">
                <Trans>Authentication</Trans>
              </FieldLabel>
              <NativeSelect
                id="source-auth"
                className="w-full"
                value={authType}
                onChange={(event) => {
                  sourceRevision.current += 1;
                  setAuthType(event.target.value as typeof authType);
                }}
              >
                <NativeSelectOption value="none">
                  <Trans>No authentication</Trans>
                </NativeSelectOption>
                <NativeSelectOption value="bearer">
                  <Trans>Bearer token</Trans>
                </NativeSelectOption>
                <NativeSelectOption value="header">
                  <Trans>API key header</Trans>
                </NativeSelectOption>
              </NativeSelect>
            </Field>
          ) : null}
          {custom && authType === "header" ? (
            <Field>
              <FieldLabel htmlFor="source-header">
                <Trans>Header name</Trans>
              </FieldLabel>
              <Input
                id="source-header"
                value={authName}
                onChange={(event) => {
                  sourceRevision.current += 1;
                  setAuthName(event.target.value);
                }}
              />
            </Field>
          ) : null}
          {(selectedPreset ? selectedPreset.credential !== "none" : authType !== "none") ? (
            <Field>
              <FieldLabel htmlFor="source-credential">
                <Trans>Credential</Trans>
              </FieldLabel>
              <Input
                id="source-credential"
                type="password"
                autoComplete="new-password"
                value={credential}
                onChange={(event) => {
                  sourceRevision.current += 1;
                  setCredential(event.target.value);
                }}
              />
              <FieldDescription>
                <Trans>Credentials are encrypted and never sent to the model.</Trans>
              </FieldDescription>
            </Field>
          ) : null}
          {sourceHint ? <p className="text-sm text-muted-foreground">{sourceHint}</p> : null}
          {sourceError ? (
            <p role="alert" className="text-sm text-destructive">
              {sourceError}
            </p>
          ) : null}
          <Button type="submit" disabled={pending === "install-source"}>
            {pending === "install-source" ? (
              <Trans>Verifying…</Trans>
            ) : (
              <Trans>Verify and add</Trans>
            )}
          </Button>
        </form>
      </div>
    );
  }

  function renderDomainSearch() {
    return (
      <div data-testid="integrations-catalog-feed" className="max-w-2xl space-y-6">
        {renderViewTitle(<Trans>Search by domain</Trans>, () => setView("browse"))}
        <div className="space-y-3">
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void searchCatalogFeed();
            }}
          >
            <Input
              value={catalogFeedQuery}
              disabled={catalogFeedPending}
              onChange={(event) => {
                setCatalogFeedQuery(event.target.value);
                setCatalogFeedResults([]);
                setCatalogFeedError(null);
                setCatalogFeedSearched(false);
              }}
              placeholder="github.com"
              aria-label={t`Integration domain`}
            />
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              disabled={!catalogFeedQuery.trim() || catalogFeedPending}
            >
              {catalogFeedPending ? <Trans>Searching…</Trans> : <Trans>Search</Trans>}
            </Button>
          </form>
          {catalogFeedError ? <p className="text-sm text-destructive">{catalogFeedError}</p> : null}
          {catalogFeedSearched && !catalogFeedPending && catalogFeedResults.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <Trans>No results</Trans>
            </p>
          ) : null}
          {catalogFeedResults.map((result) => (
            <div
              key={`${result.domain}:${result.name}:${result.pageUrl ?? ""}`}
              className="rounded-xl border border-border/70 p-3"
            >
              <div className="font-medium text-foreground">
                {result.pageUrl ? (
                  <a
                    href={result.pageUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:underline"
                  >
                    {result.name}
                  </a>
                ) : (
                  result.name
                )}
              </div>
              <div className="text-xs text-muted-foreground">{result.domain}</div>
              {result.description ? (
                <p className="mt-2 text-sm leading-5 text-muted-foreground">{result.description}</p>
              ) : null}
              <div className="mt-3 flex flex-wrap gap-2">
                {result.surfaces.map((surface) => {
                  const canAdd =
                    Boolean(surface.source) &&
                    (surface.kind === "mcp" || surface.kind === "openapi");
                  return (
                    <Button
                      key={`${result.domain}:${surface.slug}`}
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={!canAdd}
                      title={canAdd ? undefined : t`Manual setup required`}
                      onClick={() => beginCatalogSurface(result, surface)}
                    >
                      <span>{surface.kind.toUpperCase()}</span>
                      <span>{canAdd ? t`Add` : t`Manual`}</span>
                    </Button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  function renderBrowseMcp() {
    return (
      <div className="space-y-6">
        {renderViewTitle(<Trans>Browse MCP servers</Trans>, () => setView("browse"))}
        <IntegrationSetup
          botId={activeBotId}
          onDone={() => {
            setView("manage");
            void refresh().catch((err: unknown) =>
              setCatalogError(errorText(err, t`Could not load integrations`)),
            );
          }}
        />
      </div>
    );
  }

  function renderInstalledPlugin(install: CapabilityInstall, part: "connector" | "skills") {
    const selection = installedSelection(install);
    const servers = pluginServers(install);
    const parsed = PluginPreviewSchema.safeParse(install.config);
    const skillCount = parsed.success ? parsed.data.skills.length : 0;
    const signInNeeded = part === "connector" && !servers.every(mcpServerReady);
    return (
      <div
        key={`${install.id}:${part}`}
        data-testid="installed-plugin"
        className={`flex min-w-0 items-center gap-3 rounded-xl px-2.5 py-2 ${ROW_HOVER}`}
      >
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-3 text-start focus-visible:outline-none"
          onClick={() => openPlugin(selection)}
        >
          <PluginLogo
            name={selection.name}
            logo={selection.logo}
            site={selection.site ?? mcpServerSiteOrigin(servers[0]?.endpoint)}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-medium">{selection.name}</span>
            <span className="block truncate text-[13px] text-muted-foreground">
              {part === "connector" ? (
                <Plural value={servers.length} one="# connector" other="# connectors" />
              ) : (
                <Plural value={skillCount} one="# skill" other="# skills" />
              )}
            </span>
          </span>
        </button>
        <AvailabilityLabel availability={install.availability} />
        {canManageWorkspace && signInNeeded ? (
          <Button variant="secondary" size="sm" onClick={() => openPlugin(selection)}>
            <Trans>Sign in</Trans>
          </Button>
        ) : null}
      </div>
    );
  }

  function renderRequestForm() {
    return (
      <div className="max-w-lg space-y-5">
        {renderViewTitle(<Trans>Request an integration</Trans>, () => setView("browse"))}
        <p className="text-[13.5px] leading-6 text-muted-foreground">
          <Trans>
            Need a specific app or tool connected? Tell our team what you want to integrate and how
            your bots will use it.
          </Trans>
        </p>
        {requestSentName ? (
          <div
            data-testid="integration-request-sent"
            className="space-y-4 rounded-xl border border-border/70 bg-background/40 p-4"
          >
            <div className="space-y-1">
              <p className="text-[15px] font-medium text-foreground">
                <Trans>Request received</Trans>
              </p>
              <p className="text-[13.5px] text-muted-foreground">
                <Trans>We received your request for {requestSentName}.</Trans>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setRequestSentName(null)}
              >
                <Trans>Request another</Trans>
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setView("browse")}>
                <Trans>Back to integrations</Trans>
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={(event) => void submitRequest(event)} className="space-y-4">
            <Field>
              <FieldLabel htmlFor="request-integration-name">
                <Trans>App or service name</Trans>
              </FieldLabel>
              <Input
                id="request-integration-name"
                value={requestName}
                onChange={(event) => setRequestName(event.target.value)}
                placeholder="Stripe, HubSpot, Notion…"
                required
                maxLength={120}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="request-integration-details">
                <Trans>How would you use it? (optional)</Trans>
              </FieldLabel>
              <Textarea
                id="request-integration-details"
                rows={3}
                value={requestDetails}
                onChange={(event) => setRequestDetails(event.target.value)}
                placeholder={t`Example: Read incoming invoices and notify the finance channel`}
                maxLength={2000}
              />
            </Field>
            {requestError ? (
              <p role="alert" className="text-sm text-destructive">
                {requestError}
              </p>
            ) : null}
            <div className="flex items-center gap-2">
              <Button type="submit" disabled={requestPending || !requestName.trim()}>
                {requestPending ? <Trans>Sending…</Trans> : <Trans>Send request</Trans>}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setView("browse")}>
                <Trans>Cancel</Trans>
              </Button>
            </div>
          </form>
        )}
      </div>
    );
  }

  function renderManage() {
    const appPlugins = connectorInstalls;
    const hasApps = connectedCount > 0 || Boolean(mcpError);
    return (
      <div data-testid="integrations-manage" className="space-y-8">
        {renderViewTitle(<Trans>Connected</Trans>, () => setView("browse"))}

        {isManagedWorkspace && orgIntegrationsUrl ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-background/40 px-4 py-3">
            <p className="text-[13.5px] text-muted-foreground">
              <Trans>Manage organization Google accounts and bot access in Ork Accounts.</Trans>
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={() => window.open(orgIntegrationsUrl, "_blank", "noopener,noreferrer")}
            >
              <Trans>Ork Accounts</Trans>
              <ArrowUpRight size={14} />
            </Button>
          </div>
        ) : null}

        {hasApps ? (
          <section data-testid="connected-apps">
            <div className="mb-2 flex items-center justify-between gap-3">
              <SectionHeading className="px-2.5">
                <Trans>Apps</Trans>
              </SectionHeading>
              {canManageWorkspace && onOpenMcp && standaloneServers.length ? (
                <Button variant="link" size="xs" onClick={() => onOpenMcp()}>
                  <Trans>Manage MCP servers</Trans>
                </Button>
              ) : null}
            </div>
            {mcpError ? (
              <div
                role="alert"
                className="mb-2 flex items-center gap-2 px-2.5 text-sm text-destructive"
              >
                {mcpError}
                <Button variant="link" size="xs" onClick={() => void mcpQuery.refetch()}>
                  <Trans>Retry</Trans>
                </Button>
              </div>
            ) : null}
            {sourceError ? (
              <p role="alert" className="mb-2 px-2.5 text-sm text-destructive">
                {sourceError}
              </p>
            ) : null}
            <div className="grid grid-cols-2 gap-2">
              {connectedManagedPresets.map((preset) =>
                renderManagedIntegrationCard(preset, "manage"),
              )}
              {connectedItems.map((item) =>
                renderCatalogTile(item, item.name, item.logo, { tileTestId: false }),
              )}
              {appPlugins.map((install) => renderInstalledPlugin(install, "connector"))}
              <div data-testid="registered-mcp-servers" className="contents">
                {standaloneServers.map((server) => (
                  <div
                    key={server.id}
                    data-testid="registered-mcp-server"
                    className={`flex min-w-0 items-center gap-3 rounded-xl px-2.5 py-2 ${ROW_HOVER}`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <McpServerIcon server={server} />
                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          className="block w-full min-w-0 text-start focus-visible:outline-none"
                          onClick={() =>
                            openMcpDetail({
                              kind: "server",
                              serverId: server.id,
                              returnTo: "manage",
                            })
                          }
                        >
                          <span className="block truncate text-[15px] font-medium">
                            {server.name}
                          </span>
                          <span className="block truncate text-[13px] text-muted-foreground">
                            {mcpServerAuthLabel(server)}
                          </span>
                        </button>
                        <McpServerHealthLine health={server.health} />
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {canManageWorkspace &&
                      onOpenMcp &&
                      server.health.code === MCP_OAUTH_CLIENT_REQUIRED &&
                      !server.oauthClientId ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => onOpenMcp(server.id)}
                        >
                          <Trans>Configure</Trans>
                        </Button>
                      ) : null}
                      {canManageWorkspace ? (
                        <AgentAccessControl
                          bots={bots}
                          access={accessOf(server)}
                          disabled={!allAssignmentsReady}
                          onChange={(access) => void setServerAgents(server, access)}
                        />
                      ) : null}
                      <AvailabilityLabel availability={server.availability} />
                    </div>
                  </div>
                ))}
              </div>
              <div data-testid="tool-sources" className="contents">
                {sources.map((source) => (
                  <div
                    key={source.id}
                    data-testid="tool-source"
                    className="flex min-w-0 items-center gap-3 rounded-xl px-2.5 py-2"
                  >
                    <ConnectorIcon name={source.name} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-medium">{source.name}</span>
                      <span className="block truncate text-[13px] text-muted-foreground">
                        {source.kind === "api"
                          ? "OpenAPI"
                          : source.kind === "graphql"
                            ? "GraphQL"
                            : "MCP"}{" "}
                        {source.source}
                      </span>
                      {canManageWorkspace && !sharedWorkspace ? (
                        <span className="mt-1 block">
                          <AvailabilityControl
                            kind="install"
                            id={source.id}
                            availability={source.availability}
                            onChanged={refresh}
                          />
                        </span>
                      ) : null}
                    </span>
                    {canManageWorkspace ? (
                      <Button
                        type="button"
                        variant={confirmingSource === source.id ? "destructive" : "secondary"}
                        size="sm"
                        disabled={pending === source.id}
                        onClick={() => void removeSource(source)}
                      >
                        {pending === source.id ? (
                          <Trans>Removing…</Trans>
                        ) : confirmingSource === source.id ? (
                          <Trans>Remove from every space?</Trans>
                        ) : (
                          <Trans>Remove</Trans>
                        )}
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          </section>
        ) : null}
      </div>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="flex h-[760px] max-h-[calc(100%-2rem)] w-[1080px] max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden rounded-2xl bg-card p-0 sm:max-w-[1080px]"
      >
        <DialogHeader className="flex-row items-start justify-between px-8 pt-7">
          <DialogTitle className="text-heading2 text-foreground">
            <Trans>Integrations</Trans>
          </DialogTitle>
          <div className="flex items-center gap-2">
            {browsing && connectedCount > 0 ? (
              <Button
                variant="ghost"
                className="-my-1 h-9 gap-2.5 px-2.5 text-[14px] text-muted-foreground"
                onClick={() => setView("manage")}
              >
                <span aria-hidden className="flex -space-x-1.5">
                  {connectedMarks.map((mark) => (
                    <span key={mark.key} className="rounded-[9px] ring-2 ring-card">
                      <BrandMark
                        name={mark.name}
                        logo={mark.logo}
                        presetId={mark.presetId}
                        managedId={mark.managedId}
                        endpoint={mark.endpoint}
                      />
                    </span>
                  ))}
                </span>
                <Plural value={connectedCount} one="# connected" other="# connected" />
                <ChevronRight />
              </Button>
            ) : null}
            {canManageWorkspace && (browsing || view === "manage") ? renderAddMenu() : null}
            <DialogClose
              render={<Button variant="ghost" size="icon-sm" aria-label={t`Close integrations`} />}
            >
              <X />
            </DialogClose>
          </div>
        </DialogHeader>

        {browsing ? (
          <div className="space-y-4 px-8 pt-4">
            <Input
              disabled={loading}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setVisibleCount(CONNECTION_CATALOG_PAGE_SIZE);
              }}
              aria-label={t`Search apps`}
              placeholder={t`Search apps`}
              className="h-11 rounded-xl px-4 md:text-[15px]"
            />
            {categories.length >= 2 || category ? (
              <div className="flex flex-wrap gap-2" data-testid="integration-categories">
                {[null, ...categories.slice(0, CHIP_COUNT)].map((name) => (
                  <Button
                    key={name ?? "all"}
                    type="button"
                    size="sm"
                    variant={category === name ? "default" : "secondary"}
                    aria-pressed={category === name}
                    className="h-8 rounded-full px-3.5 text-[13px]"
                    onClick={() => {
                      setCategory(name);
                      setPluginCount(PLUGIN_PAGE_SIZE);
                    }}
                  >
                    {name ? categoryLabel(name) : <Trans>All</Trans>}
                  </Button>
                ))}
                {categories.length > CHIP_COUNT ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          size="sm"
                          variant={
                            category && !categories.slice(0, CHIP_COUNT).includes(category)
                              ? "default"
                              : "secondary"
                          }
                          className="h-8 rounded-full px-3.5 text-[13px]"
                        />
                      }
                    >
                      {category && !categories.slice(0, CHIP_COUNT).includes(category) ? (
                        categoryLabel(category)
                      ) : (
                        <Trans>More</Trans>
                      )}
                      <ChevronDown />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-auto">
                      {categories.slice(CHIP_COUNT).map((name) => (
                        <DropdownMenuItem
                          key={name}
                          onClick={() => {
                            setCategory(name);
                            setPluginCount(PLUGIN_PAGE_SIZE);
                          }}
                        >
                          {categoryLabel(name)}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {loading ? (
          <div className="grid flex-1 place-items-center" aria-busy="true">
            <Spinner
              className="size-5 text-muted-foreground"
              aria-label={t`Loading integrations…`}
            />
          </div>
        ) : null}

        <div
          id="integration-list"
          hidden={loading}
          className="rk-scroll flex-1 overflow-y-auto px-8 py-6"
        >
          {!canManageWorkspace && !plugin && !detailItem && !mcpDetail && !managedDetail ? (
            <p className="mb-4 rounded-xl bg-muted/50 px-4 py-3 text-[13px] text-muted-foreground">
              <Trans>Integrations in this workspace are managed by workspace admins.</Trans>
            </p>
          ) : null}
          {catalogError || loadError ? (
            <div className="mb-4 flex items-center gap-3">
              <p className="text-sm text-destructive">{catalogError ?? loadError}</p>
              {!catalogLoaded || (loadError && !catalogError) ? (
                <Button variant="outline" size="sm" onClick={() => void integrations.refetch()}>
                  <Trans>Retry</Trans>
                </Button>
              ) : null}
            </div>
          ) : null}

          {plugin ? (
            <PluginDetail
              key={plugin.installedSource}
              selection={plugin}
              installs={pluginInstalls}
              servers={mcpServers}
              assigned={assigned}
              activeBotId={activeBotId}
              managed={managedLink(plugin)}
              canManageWorkspace={canManageWorkspace}
              sharedWorkspace={sharedWorkspace}
              serversLoading={mcpQuery.isFetching}
              serversError={mcpError}
              onRetryServers={() => void mcpQuery.refetch()}
              onConfigureServer={onOpenMcp ? (serverId) => onOpenMcp(serverId) : undefined}
              onBack={() => setPlugin(null)}
              onChanged={refresh}
            />
          ) : detailItem ? (
            renderDetail(detailItem)
          ) : managedDetail ? (
            renderManagedIntegrationDetail(managedDetail)
          ) : mcpDetail ? (
            renderMcpDetail(mcpDetail)
          ) : view === "manage" ? (
            renderManage()
          ) : view === "github" ? (
            renderGithubImport()
          ) : view === "source" ? (
            renderSourceForm()
          ) : view === "domain" ? (
            renderDomainSearch()
          ) : view === "browseMcp" ? (
            renderBrowseMcp()
          ) : view === "request" ? (
            renderRequestForm()
          ) : (
            <>
              {catalogLoaded &&
              integrations.data?.catalogState === "empty" &&
              !plugins.length &&
              !connectedCount &&
              !query.trim() ? (
                <p className="text-muted-foreground">
                  <Trans>No results</Trans>
                </p>
              ) : null}
              {catalogLoaded && !loadError && !category && !searching ? (
                <>
                  {onOpenMail || onOpenOrgMail || mailAccounts.length > 0 ? (
                    <section data-testid="core-integrations" className="mb-6 space-y-2.5">
                      <SectionHeading as="h2" className="px-2.5">
                        <Trans>Available now</Trans>
                      </SectionHeading>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {onOpenMail || personalMailAccounts.length > 0 ? (
                          <div
                            data-testid="personal-mail-card"
                            className="flex min-w-0 items-center gap-3 rounded-xl border border-border/70 bg-background/40 px-3.5 py-3"
                          >
                            <EmailBrandIcon />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[15px] font-medium text-foreground">
                                {showSplitMailCards ? (
                                  <Trans>Personal Email (IMAP / SMTP)</Trans>
                                ) : (
                                  <Trans>Email (IMAP / SMTP)</Trans>
                                )}
                              </div>
                              <p className="line-clamp-2 text-[13px] text-muted-foreground">
                                {personalMailAccounts.length > 0 ? (
                                  <Plural
                                    value={personalMailAccounts.length}
                                    one="# account configured"
                                    other="# accounts configured"
                                  />
                                ) : showSplitMailCards ? (
                                  <Trans>
                                    Connect your personal mailbox using IMAP and SMTP credentials.
                                  </Trans>
                                ) : (
                                  <Trans>
                                    Connect any mailbox using IMAP and SMTP credentials.
                                  </Trans>
                                )}
                              </p>
                            </div>
                            {onOpenMail ? (
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                className="shrink-0"
                                onClick={onOpenMail}
                              >
                                {personalMailAccounts.length > 0 ? (
                                  <Trans>Manage</Trans>
                                ) : (
                                  <Trans>Configure</Trans>
                                )}
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
                        {showSplitMailCards && (onOpenOrgMail || orgMailAccounts.length > 0) ? (
                          <div
                            data-testid="organization-mail-card"
                            className="flex min-w-0 items-center gap-3 rounded-xl border border-border/70 bg-background/40 px-3.5 py-3"
                          >
                            <EmailBrandIcon />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[15px] font-medium text-foreground">
                                <Trans>Organization Email (IMAP / SMTP)</Trans>
                              </div>
                              <p className="line-clamp-2 text-[13px] text-muted-foreground">
                                {orgMailAccounts.length > 0 ? (
                                  <Plural
                                    value={orgMailAccounts.length}
                                    one="# shared account configured"
                                    other="# shared accounts configured"
                                  />
                                ) : (
                                  <Trans>
                                    Connect a shared organization mailbox (IMAP / SMTP) for
                                    workspace bots.
                                  </Trans>
                                )}
                              </p>
                            </div>
                            {canManageWorkspace && onOpenOrgMail ? (
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                className="shrink-0"
                                onClick={onOpenOrgMail}
                              >
                                {orgMailAccounts.length > 0 ? (
                                  <Trans>Manage</Trans>
                                ) : (
                                  <Trans>Configure</Trans>
                                )}
                              </Button>
                            ) : (
                              <span className="shrink-0 rounded-full border border-border/70 px-2.5 py-1 text-xs font-medium text-muted-foreground">
                                <Trans>Admin only</Trans>
                              </span>
                            )}
                          </div>
                        ) : null}
                      </div>
                    </section>
                  ) : null}

                  {(() => {
                    const appPresets = CURATED_REMOTE_MCP_PRESETS.filter(
                      (preset) => preset.group !== "api_key",
                    );
                    const keyPresets = CURATED_REMOTE_MCP_PRESETS.filter(
                      (preset) => preset.group === "api_key",
                    );
                    const visibleAppPresets = showAllCuratedMcp
                      ? appPresets
                      : appPresets.filter(
                          (preset) =>
                            preset.featured ||
                            findServersForCuratedPreset(preset, mcpServers).length > 0,
                        );
                    return (
                      <>
                        <section
                          data-testid="curated-mcp-integrations"
                          className="mb-6 space-y-2.5"
                        >
                          <div className="flex items-center justify-between gap-2 px-2.5">
                            <SectionHeading as="h2">
                              <Trans>MCP apps</Trans>
                            </SectionHeading>
                            {appPresets.length > visibleAppPresets.length || showAllCuratedMcp ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 text-xs text-muted-foreground"
                                onClick={() => setShowAllCuratedMcp((current) => !current)}
                              >
                                {showAllCuratedMcp ? (
                                  <Trans>Show fewer</Trans>
                                ) : (
                                  <Plural
                                    value={appPresets.length}
                                    one="Show all # app"
                                    other="Show all # apps"
                                  />
                                )}
                              </Button>
                            ) : null}
                          </div>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {visibleManagedPresets.map((preset) =>
                              renderManagedIntegrationCard(preset, "browse"),
                            )}
                            {visibleAppPresets.map(renderCuratedMcpCard)}
                          </div>
                        </section>

                        <section
                          data-testid="curated-key-mcp-integrations"
                          className="mb-6 space-y-2.5"
                        >
                          <SectionHeading as="h2" className="px-2.5">
                            <Trans>API key &amp; token integrations</Trans>
                          </SectionHeading>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {keyPresets.map(renderCuratedMcpCard)}
                          </div>
                        </section>
                      </>
                    );
                  })()}

                  <section data-testid="integrations-hub-actions" className="mb-6 space-y-2.5">
                    <SectionHeading as="h2" className="px-2.5">
                      <Trans>Build or request</Trans>
                    </SectionHeading>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {canManageWorkspace ? (
                        <div className="flex flex-col justify-between gap-3 rounded-xl border border-border/70 bg-background/40 p-4">
                          <div className="space-y-1">
                            <div className="text-[15px] font-medium text-foreground">
                              <Trans>Add your own</Trans>
                            </div>
                            <p className="text-[13px] text-muted-foreground">
                              <Trans>
                                Connect an MCP server, OpenAPI spec, or GraphQL endpoint with your
                                own key.
                              </Trans>
                            </p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => beginSource("mcp")}
                            >
                              <Trans>MCP server</Trans>
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => beginSource("api")}
                            >
                              OpenAPI
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => beginSource("graphql")}
                            >
                              GraphQL
                            </Button>
                          </div>
                        </div>
                      ) : null}
                      <div className="flex flex-col justify-between gap-3 rounded-xl border border-border/70 bg-background/40 p-4">
                        <div className="space-y-1">
                          <div className="text-[15px] font-medium text-foreground">
                            <Trans>Request an integration</Trans>
                          </div>
                          <p className="text-[13px] text-muted-foreground">
                            <Trans>
                              Need another app verified and added by our team? Tell us what you
                              need.
                            </Trans>
                          </p>
                        </div>
                        <div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={openRequestView}
                          >
                            <Trans>Request integration</Trans>
                          </Button>
                        </div>
                      </div>
                    </div>
                  </section>
                </>
              ) : null}
              {catalogLoaded && showFeatured && !category ? (
                <div className="mb-6" data-testid="featured-connectors">
                  {catalog.length === 0 ? null : (
                    <div className="grid grid-cols-2 gap-2">
                      {featuredTiles.map((tile) => {
                        const item = tile.item;
                        const key = item ? catalogItemKey(item) : tile.id;
                        const disabled = tile.missing || !item;
                        if (item && !tile.missing) {
                          // Featured is the stable hit target for connection-tile-* in E2E.
                          return renderCatalogTile(item, tile.label, item.logo, {
                            tileTestId: true,
                          });
                        }
                        return (
                          <div
                            key={key}
                            className={`flex min-w-0 items-center gap-3 rounded-xl px-2.5 py-2 ${
                              disabled ? "opacity-70" : ""
                            }`}
                          >
                            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-accent text-sm font-semibold text-foreground">
                              {tile.label[0]}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[15px] font-medium text-foreground">
                                {tile.label}
                              </div>
                              {disabled ? (
                                <div className="truncate text-[12.5px] text-muted-foreground">
                                  <Trans>Not in the plugin catalog</Trans>
                                </div>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : null}

              {catalogLoaded &&
              !loadError &&
              !category &&
              searching &&
              (managedMatches.length > 0 || curatedMcpMatches.length > 0) ? (
                <section data-testid="curated-mcp-search-results" className="mb-4 space-y-2.5">
                  <SectionHeading as="h2" className="px-2.5">
                    <Trans>MCP apps</Trans>
                  </SectionHeading>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {managedMatches.map((preset) => renderManagedIntegrationCard(preset, "browse"))}
                    {curatedMcpMatches.map(renderCuratedMcpCard)}
                  </div>
                </section>
              ) : null}

              {catalogLoaded &&
              catalog.length === 0 &&
              integrations.data?.catalogState === "unconfigured" &&
              !showFeatured &&
              !pluginMatches.length &&
              !brandMatches.length &&
              !managedMatches.length &&
              !curatedMcpMatches.length ? (
                <p className="text-muted-foreground/80">
                  <Trans>No managed app catalog is configured on this deployment.</Trans>
                </p>
              ) : null}
              {catalogLoaded &&
              visible.length === 0 &&
              !showFeatured &&
              !pluginMatches.length &&
              !brandMatches.length &&
              !managedMatches.length &&
              !curatedMcpMatches.length ? (
                <p className="text-muted-foreground/80">
                  <Trans>No apps match your search.</Trans>
                </p>
              ) : null}
              {showFeatured ? (
                <>
                  {renderPluginSections()}
                  {catalogLoaded && catalog.length > 0 && !category ? (
                    <SectionHeading as="h2" className="mt-8 mb-2 px-2.5">
                      <Trans>More apps</Trans>
                    </SectionHeading>
                  ) : null}
                  {visible.length > 0 && !category ? (
                    <div className="grid grid-cols-2 gap-2">
                      {rendered.map((item) =>
                        renderCatalogTile(item, item.name, item.logo, {
                          // Avoid duplicate connection-tile-* ids while featured is also shown.
                          tileTestId: !showFeatured,
                        }),
                      )}
                    </div>
                  ) : null}
                  {rendered.length < visible.length && !category ? (
                    <div className="mt-4 flex justify-center">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() =>
                          setVisibleCount((count) => count + CONNECTION_CATALOG_PAGE_SIZE)
                        }
                      >
                        <Trans>Show more</Trans>
                      </Button>
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  {strongMatches.length > 0 && !category ? (
                    <div className="mb-2 grid grid-cols-2 gap-2">
                      {strongMatches.map((item) =>
                        renderCatalogTile(item, item.name, item.logo, { tileTestId: true }),
                      )}
                    </div>
                  ) : null}
                  {renderPluginSections()}
                  {rendered.length > 0 && !category ? (
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      {rendered.map((item) =>
                        renderCatalogTile(item, item.name, item.logo, { tileTestId: true }),
                      )}
                    </div>
                  ) : null}
                  {rendered.length < weakMatches.length && !category ? (
                    <div className="mt-4 flex justify-center">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() =>
                          setVisibleCount((count) => count + CONNECTION_CATALOG_PAGE_SIZE)
                        }
                      >
                        <Trans>Show more</Trans>
                      </Button>
                    </div>
                  ) : null}
                </>
              )}
              {catalogLoaded && !category ? (
                <div className="mt-10 flex justify-center">
                  <a
                    href={SUBMIT_PLUGIN_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"
                  >
                    <Trans>Submit a plugin</Trans>
                    <ArrowUpRight size={14} />
                  </a>
                </div>
              ) : null}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
