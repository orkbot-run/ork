// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// Inherited sidebar behavior is preserved; organization settings access follows LICENSE.md.
import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, Group, NavLink } from "@orkbot/contracts";
import { accountDisplay } from "@orkbot/core";
import {
  Button,
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  Sidebar,
} from "@orkbot/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Search, SlidersHorizontal, X } from "lucide-react";
import type { ReactNode } from "react";
import { useRef, useState } from "react";
import { InviteDialog } from "../../components/InviteDialog";
import { PasskeyOffer } from "../../components/PasskeyOffer";
import { SidebarFooter } from "../../components/SidebarFooter";
import { useBilling } from "../../components/SubscriptionGate";
import { formatBillingDate } from "../../lib/billing";
import type { BotsSidebarDensity } from "../../lib/bots-sidebar-density-pref";
import { switchOrganization, useOrganizations } from "../../lib/organizations";
import { useQueryUserId, useSpaceQueries } from "../../lib/query";
import type { Panel } from "../../lib/right-panel-state";
import { useSignOut } from "../../lib/sign-out";
import { ActivityList } from "../ActivityList";
import { SpaceSearchResults } from "../SpaceSearch";
import type { SettingsSection } from "../shell-overlay";
import { SidebarHeader } from "./sidebar-header";
import type { SnoozedChat } from "./snoozed-chats";
import type { SidebarSearch } from "./use-sidebar-search";
import { SidebarScrollContext } from "./virtual-sidebar-list";

/** Focuses the search box once it renders, its text selected so typing replaces it. */
export function focusSidebarSearch() {
  requestAnimationFrame(() => {
    const input = document.querySelector<HTMLInputElement>('input[name="sidebar-search"]');
    input?.focus();
    input?.select();
  });
}

type User = { name?: string | null; email?: string; image?: string | null };

/** The bots sidebar: a drawer on phones, collapsible to icons elsewhere. */
export function ShellSidebar({
  isMobile,
  mobileOpen,
  setMobileOpen,
  density,
  collapsed,
  mini,
  setCollapsedPref,
  createMenuOpen,
  setCreateMenuOpen,
  search,
  bots,
  groups,
  snoozedChats,
  collapsedSidebarSections,
  toggleSidebarSection,
  setPanel,
  navigate,
  setNewSpaceOpen,
  setCreateBotOpen,
  workspaceRail,
  roster,
  archived,
  snoozed,
  footerLogos,
  user,
  ticketBoardEnabled,
  navLinks,
  openSettings,
  openIntegrations,
  openSkills,
  openSpaceChat,
  canManageWorkspace = true,
}: {
  isMobile: boolean;
  mobileOpen: boolean;
  setMobileOpen: (open: boolean) => void;
  density: BotsSidebarDensity;
  collapsed: boolean;
  mini: boolean;
  setCollapsedPref: (collapsed: boolean) => void;
  createMenuOpen: boolean;
  setCreateMenuOpen: (open: boolean) => void;
  search: SidebarSearch;
  bots: Bot[];
  groups: Group[];
  snoozedChats: SnoozedChat[];
  collapsedSidebarSections: ReadonlySet<string>;
  toggleSidebarSection: (key: string) => void;
  setPanel: (panel: Panel) => void;
  navigate: (path: string) => void;
  setNewSpaceOpen?: (open: boolean) => void;
  setCreateBotOpen: (open: boolean) => void;
  workspaceRail?: ReactNode;
  roster: ReactNode;
  archived: ReactNode;
  snoozed: ReactNode;
  footerLogos: Array<{ name: string; logo?: string | null }>;
  user: User | undefined;
  ticketBoardEnabled: boolean;
  navLinks: NavLink[];
  openSettings: (section: SettingsSection) => void;
  openIntegrations: () => void;
  openSkills: () => void;
  openSpaceChat: (spaceId: string, path: string) => void;
  canManageWorkspace?: boolean;
}) {
  const { t } = useLingui();
  const scrollRef = useRef<HTMLDivElement>(null);
  const {
    query,
    setQuery,
    searchOpen,
    setSearchOpen,
    searchHits,
    searchLoading,
    searchError,
    retrySearch,
    showSpaceSearch,
    jumpToSearchHit,
    activityMode,
    toggleActivityMode,
    activityFilters,
    setActivityFilters,
    activityFiltersExpanded,
    setActivityFiltersExpanded,
    activityFiltersId,
    activityFilterCount,
  } = search;
  return (
    <>
      <button
        type="button"
        aria-label={t`Close navigation`}
        aria-hidden={mobileOpen ? undefined : true}
        inert={mobileOpen ? undefined : true}
        tabIndex={mobileOpen ? undefined : -1}
        onClick={() => setMobileOpen(false)}
        className={`absolute inset-y-0 end-0 start-[min(calc(100%-48px),296px)] z-30 bg-overlay transition-opacity duration-150 ease-out motion-reduce:transition-none md:hidden ${
          mobileOpen ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      />
      <Sidebar
        collapsible={isMobile ? "none" : "icon"}
        side={document.documentElement.dir === "rtl" ? "right" : "left"}
        data-testid="bots-sidebar"
        inert={isMobile && !mobileOpen ? true : undefined}
        aria-hidden={isMobile && !mobileOpen ? true : undefined}
        data-bots-sidebar-density={density}
        data-collapsed={collapsed ? "true" : "false"}
        className={
          isMobile
            ? `absolute inset-y-0 start-0 z-40 flex w-[calc(100%-48px)] max-w-[296px] shrink-0 flex-col border-e border-sidebar-border bg-sidebar transition-transform duration-200 ease-out motion-reduce:transition-none ${mobileOpen ? "translate-x-0" : "-translate-x-full rtl:translate-x-full"}`
            : "h-full overflow-hidden border-sidebar-border"
        }
      >
        <div className="flex min-h-0 flex-1">
          {workspaceRail}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <SidebarHeader
              mini={mini}
              hasWorkspaceRail={Boolean(workspaceRail)}
              createMenuOpen={createMenuOpen}
              setCreateMenuOpen={setCreateMenuOpen}
              activityMode={activityMode}
              toggleActivityMode={() => {
                if (mini) setCollapsedPref(false);
                toggleActivityMode();
              }}
              searchOpen={searchOpen && !mini}
              onSearch={() => {
                if (searchOpen && !mini) {
                  if (activityMode) setActivityFilters({ ...activityFilters, query: "" });
                  else setQuery("");
                  setSearchOpen(false);
                  return;
                }
                if (mini) setCollapsedPref(false);
                setSearchOpen(true);
                focusSidebarSearch();
              }}
              setBotsSidebarCollapsedPref={setCollapsedPref}
              bots={bots}
              setMobileSidebarOpen={setMobileOpen}
              setPanel={setPanel}
              navigate={navigate}
              setNewSpaceOpen={setNewSpaceOpen}
              setCreateBotOpen={setCreateBotOpen}
              canManageWorkspace={canManageWorkspace}
            />
            {mini
              ? null
              : (() => {
                  const activeQuery = activityMode ? activityFilters.query : query;
                  const clearSearch = () => {
                    if (activityMode) setActivityFilters({ ...activityFilters, query: "" });
                    else setQuery("");
                  };
                  return (
                    <InputGroup
                      data-testid="sidebar-search"
                      className="mx-2 mb-2.5 h-9 w-auto rounded-[10px] border border-sidebar-border bg-secondary text-[13.5px] text-muted-foreground focus-within:border-ring"
                    >
                      <InputGroupAddon>
                        <Search size={14.5} strokeWidth={1.8} aria-hidden="true" />
                      </InputGroupAddon>
                      <InputGroupInput
                        value={activeQuery}
                        onChange={(e) => {
                          if (activityMode)
                            setActivityFilters({ ...activityFilters, query: e.target.value });
                          else setQuery(e.target.value);
                        }}
                        onKeyDown={(event) => {
                          if (
                            event.key !== "Escape" ||
                            event.nativeEvent.isComposing ||
                            event.keyCode === 229
                          )
                            return;
                          clearSearch();
                          setSearchOpen(false);
                        }}
                        placeholder={activityMode ? t`Search runs` : t`Search`}
                        aria-label={activityMode ? t`Search runs` : t`Search`}
                        autoComplete="off"
                        name="sidebar-search"
                        className="text-[13.5px] placeholder:text-faint-foreground"
                      />
                      {activeQuery.length > 0 || activityMode ? (
                        <InputGroupAddon align="inline-end">
                          {activeQuery.length > 0 ? (
                            <InputGroupButton
                              size="icon-xs"
                              aria-label={t`Clear`}
                              onClick={() => {
                                clearSearch();
                                focusSidebarSearch();
                              }}
                              className="rounded-md"
                            >
                              <X size={14} aria-hidden="true" />
                            </InputGroupButton>
                          ) : null}
                          {activityMode ? (
                            <InputGroupButton
                              size="icon-sm"
                              aria-label={t`Filters`}
                              aria-expanded={activityFiltersExpanded}
                              aria-controls={activityFiltersId}
                              onClick={() => setActivityFiltersExpanded((expanded) => !expanded)}
                              className="relative rounded-lg"
                            >
                              <SlidersHorizontal size={16} aria-hidden="true" />
                              {activityFilterCount > 0 ? (
                                <span
                                  data-testid="activity-filter-indicator"
                                  aria-hidden="true"
                                  className="absolute end-1 top-1 size-1.5 rounded-full bg-primary"
                                />
                              ) : null}
                            </InputGroupButton>
                          ) : null}
                        </InputGroupAddon>
                      ) : null}
                    </InputGroup>
                  );
                })()}
            <SidebarScrollContext.Provider value={scrollRef}>
              <div
                ref={scrollRef}
                data-testid="sidebar-scroll"
                className="rk-scroll scroll-fade-y scroll-fade-12 overscroll-contain flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3"
              >
                {showSpaceSearch && !mini ? (
                  <SpaceSearchResults
                    hits={searchHits}
                    loading={searchLoading}
                    error={searchError}
                    onRetry={retrySearch}
                    onSelect={(hit) => jumpToSearchHit(hit)}
                  />
                ) : (
                  <>
                    {activityMode && !mini ? (
                      <ActivityList
                        bots={bots}
                        groups={groups}
                        snoozedChats={snoozedChats}
                        toggledSections={collapsedSidebarSections}
                        onToggleSection={toggleSidebarSection}
                        filters={activityFilters}
                        onFiltersChange={setActivityFilters}
                        filtersExpanded={activityFiltersExpanded}
                        filtersId={activityFiltersId}
                        onOpenRun={(run) => {
                          setMobileOpen(false);
                          if (run.groupId) navigate(`/app/g/${run.groupId}`);
                          else navigate(`/app/${run.botId}`);
                        }}
                      />
                    ) : null}
                    {roster}
                  </>
                )}
                <div className={mini ? "hidden" : "contents"}>
                  {snoozed}
                  {archived}
                </div>
              </div>
            </SidebarScrollContext.Provider>
            <div className={mini ? "hidden" : "contents"}>
              <PasskeyOffer />
            </div>
            <ShellSidebarFooter
              mini={mini}
              logos={footerLogos}
              user={user}
              ticketBoardEnabled={ticketBoardEnabled}
              navLinks={navLinks}
              closeMobileSidebar={() => setMobileOpen(false)}
              navigate={navigate}
              openSettings={openSettings}
              openIntegrations={openIntegrations}
              openSkills={openSkills}
              openSpaceChat={openSpaceChat}
            />
          </div>
        </div>
      </Sidebar>
    </>
  );
}

function ShellSidebarFooter({
  mini,
  logos,
  user,
  ticketBoardEnabled,
  navLinks,
  closeMobileSidebar,
  navigate,
  openSettings,
  openIntegrations,
  openSkills,
  openSpaceChat,
}: {
  mini: boolean;
  logos: Array<{ name: string; logo?: string | null }>;
  user: User | undefined;
  ticketBoardEnabled: boolean;
  navLinks: NavLink[];
  closeMobileSidebar: () => void;
  navigate: (path: string) => void;
  openSettings: (section: SettingsSection) => void;
  openIntegrations: () => void;
  openSkills: () => void;
  openSpaceChat: (spaceId: string, path: string) => void;
}) {
  const { t, i18n } = useLingui();
  const userId = useQueryUserId();
  const queries = useSpaceQueries();
  const modelPolicy = useQuery(queries.models.workspacePolicy.queryOptions());
  const { organizations, activeOrganizationId } = useOrganizations();
  const { status: billing, showPlans } = useBilling();
  const freeUntil =
    billing?.funding === "byok" &&
    billing.byokFreeUntil &&
    new Date(billing.byokFreeUntil) > new Date()
      ? billing.byokFreeUntil
      : null;
  const [menuOpen, setMenuOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const referral = billing?.referral;
  const [logOutError, setLogOutError] = useState<string | null>(null);
  const { signingOut, logOut } = useSignOut("/sign-in", (message) => {
    // A failed sign-out reloads the page: reopen the menu so its error shows.
    setMenuOpen(true);
    setLogOutError(message);
  });
  const { label: userName, initial: initials } = accountDisplay(user ?? {}, t`You`);
  const day = freeUntil ? formatBillingDate(freeUntil, i18n.locale || "en") : "";
  return (
    <>
      {freeUntil && !mini ? (
        <div className="mx-2.5 flex items-center justify-between gap-2 ps-2.5 text-sm text-muted-foreground">
          <span className="min-w-0 truncate">
            <Trans>Free plan ends {day}</Trans>
          </span>
          {billing?.canManage ? (
            <Button variant="outline" size="sm" onClick={showPlans}>
              <Trans>Upgrade</Trans>
            </Button>
          ) : null}
        </div>
      ) : null}
      <SidebarFooter
        mini={mini}
        logos={logos}
        name={userName}
        initials={initials}
        image={user?.image}
        email={user?.email}
        open={menuOpen}
        onOpenChange={(open) => {
          setMenuOpen(open);
          if (!open) setLogOutError(null);
        }}
        onIntegrations={() => {
          setMenuOpen(false);
          openIntegrations();
        }}
        onSkills={() => {
          setMenuOpen(false);
          openSkills();
        }}
        onBoard={
          ticketBoardEnabled
            ? () => {
                setMenuOpen(false);
                closeMobileSidebar();
                navigate("/app/board");
              }
            : undefined
        }
        links={navLinks}
        onLink={(link) => {
          setMenuOpen(false);
          closeMobileSidebar();
          navigate(`/app/x/${link.id}`);
        }}
        onArtifacts={() => {
          setMenuOpen(false);
          closeMobileSidebar();
          navigate("/app/artifacts");
        }}
        onSettings={() => {
          setMenuOpen(false);
          openSettings("general");
        }}
        onOrganizationSettings={
          modelPolicy.data?.managed
            ? () => {
                setMenuOpen(false);
                openSettings("organization");
              }
            : undefined
        }
        onInvite={
          referral
            ? () => {
                setMenuOpen(false);
                setInviteOpen(true);
              }
            : undefined
        }
        onLogOut={() => {
          setLogOutError(null);
          void logOut();
        }}
        signingOut={signingOut}
        logOutError={logOutError}
        organizations={organizations}
        activeOrganizationId={activeOrganizationId}
        onSwitchOrganization={(organization) => {
          setMenuOpen(false);
          if (organization.id !== activeOrganizationId)
            void switchOrganization(userId, organization, openSpaceChat);
        }}
      />
      {referral ? (
        <InviteDialog referral={referral} open={inviteOpen} onOpenChange={setInviteOpen} />
      ) : null}
    </>
  );
}
