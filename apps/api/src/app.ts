// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache-2.0 composition is preserved. Native OIDC callbacks and delegated server updates are Ork additions.
// Ork deferred messaging SDK loading is PolyForm-covered.
// Ork adds optional durable messaging progress admission.
// Ork adds RPC phase timing.
// Ork forwards renewed session cookies on application responses.

import { hostname } from "node:os";
import { join } from "node:path";
import type {
  AgentContextStrategy,
  AgentRuntime,
  BillingProvider,
  ConnectorProvider,
  JobPublisher,
  ManagedConnectorProvider,
  MessagingInboundEvent,
  MessagingSurface,
  NotificationProvider,
  RealtimeFanout,
  SandboxProvider,
  ServerUpdateAdapter,
  TransactionalEmailProvider,
} from "@orkbot/adapter-kit";
import {
  SandboxAllowanceUsedError,
  SandboxDamagedError,
  SandboxRateLimitError,
  SandboxUnavailableError,
  SandboxUnresponsiveError,
  VoiceAccountError,
} from "@orkbot/adapter-kit";
import type {
  ComposioProvider,
  ConnectorRegistry,
  MeetingConnection,
  PluginRepoFetcher,
  PluginTextReader,
  RemoteConnectorDependencies,
  UserDeviceGateway,
} from "@orkbot/adapters";
import {
  applyMessagingOutboundStatus,
  auditLogConfig,
  ChatSdkMessagingSurface,
  ComposioConnector,
  contentKeyProviderFromEnv,
  createApnsVoipProvider,
  createAuditLogReconciler,
  createBackgroundJobHandlers,
  createCloudAgentConnection,
  createConnectorStack,
  createIdleComputerSweeper,
  createJobReconciler,
  createMeetingConnection,
  createMessagingContextLoader,
  createMessagingTeamChatHistory,
  createMessagingTeamChatSender,
  createModelCreditReconciler,
  createPaymentWalletProvider,
  createProductAnalytics,
  createRunExecutor,
  createRunResources,
  createRunSecretWriter,
  createSecretStore,
  createStrategicInitiativeReconciler,
  createTicketChangeNotifier,
  createWebProvider,
  deploymentModelUsageLookup,
  EmailEmulator,
  ExpoPushProvider,
  GraphileJobPublisher,
  InMemoryJobQueue,
  InMemoryRealtimeFanout,
  InstalledConnectorProvider,
  IntegrationProviderSettings,
  installedMessaging,
  isComposioEnabled,
  isMessagingSurfaceEnabled,
  isPipedreamEnabled,
  MailMcpConnector,
  ManagedIntegrationConnector,
  McpConnector,
  McpOAuthBroker,
  messagingPlatformsFromEnv,
  ObjectAgentHomeStore,
  PiOAuthLogins,
  PipedreamConnector,
  PostgresRealtimeFanout,
  PrismaPushTokenStore,
  pipedreamConfigFromEnv,
  piSessionsRoot,
  RunJobPublisher,
  RunStarter,
  reconcileCloudAgents,
  reconcileComputerOrphans,
  reconcileComputerUpdates,
  reconcileMediaVideos,
  reconcileMeetings,
  reconcilePurchases,
  removePiUserSessions,
  resolveDeploymentModel,
  ServerAICatalog,
  ServerAIModels,
  ServerAIOAuth,
  StripeBillingProvider,
  sandboxProviderOptionsFromEnv,
  stripeBillingConfigFromEnv,
  toTeamChatInbound,
  UserDeviceHub,
  UserDevices,
  userDeviceForwardSecret,
  userDeviceInternalAddress,
  verifyModelServesAgents,
  withSecretPersistence,
} from "@orkbot/adapters";
import { InstallationTransport } from "@orkbot/adapters/installation-transport";
import {
  authorizeWorkspaceSession,
  createAuth,
  FilePersonalRevocations,
  InstallationClient,
  isBlockedAuthPath,
  loopbackTwinOrigins,
  startServerClaimWorker,
  startWorkspaceAuthority,
  verifiedNativeSessionIdentity,
  WorkspaceAuthority,
} from "@orkbot/auth";
import type { Actor, AuthCapabilities } from "@orkbot/contracts";
import {
  isLocalhostOrLoopbackIp,
  PLUGIN_SUBMISSIONS_PATH,
  SERVER_BUILD_HEADER,
  SERVER_PROTOCOL_RANGE,
} from "@orkbot/contracts";
import { encryptionKeyWarning, signupPolicyFromEnv } from "@orkbot/core";
import type { Pool, PrismaClient } from "@orkbot/db";
import {
  configureProviderTransactionPool,
  createBoardEvents,
  createDb,
  createPool,
  createRosterChanges,
  createSecurityEventPruner,
  createThreadEvents,
  databaseOperationFailed,
  describeRowSecurity,
  IsolationError,
  installAuditEventStore,
  installSecurityEventStore,
  isDatabaseUnavailable,
  ProviderTransactionBusyError,
  parsePositiveInteger,
  provisionMessagingIdentity,
  pushSessionExpiresAt,
  requireMembership,
  rowSecurityWarning,
  runAsSystem,
  SpaceDeletionInProgressError,
  securityEventRetentionDays,
  verifyContentKeys,
} from "@orkbot/db";
import type { Logger } from "@orkbot/logging";
import {
  createServiceLogger,
  enrichLogContext,
  getLogger,
  installLogger,
  SERVICE_NAMES,
} from "@orkbot/logging";
import { markExpectedFailure, requestLogging } from "@orkbot/logging/hono";
import { ORPCError, onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { Hono } from "hono";
import { cors } from "hono/cors";
import {
  deleteAccountContent,
  finishStalledOrganizationDeletions,
} from "#modules/accounts/account-deletion";
import { mountAccountExportRoute } from "#modules/accounts/account-export";
import { mountAccountImportRoute } from "#modules/accounts/account-import";
import { expireNonOidcSessions } from "#modules/accounts/accounts-only-sessions";
import { mountAuthCallback } from "#modules/accounts/auth-callback";
import { mountDesktopInstallation } from "#modules/accounts/desktop-installation";
import { managedAccountKeyForRequest } from "#modules/accounts/managed-account";
import { nativeProtocolGuard } from "#modules/accounts/native-protocol-guard";
import { sessionRenewal } from "#modules/accounts/session-renewal";
import { createBillingService } from "#modules/billing/billing";
import { mountBillingRoutes } from "#modules/billing/billing-webhook";
import { marketingEmailRoutes, sendWelcomeEmail } from "#modules/billing/marketing-email";
import { sendReferralEmails } from "#modules/billing/referral-email";
import { isDeferredReservationLost, TeamChatBridge } from "#modules/bots/team-chat-bridge";
import { ModelTeamChatEngagementJudge } from "#modules/bots/team-chat-judge";
import {
  PendingTeamChatInbound,
  prefersTeamChatSurface,
  settleWithTimeout,
  TEAM_CHAT_STARTUP_SHUTDOWN_MS,
  TeamChatStartupRetries,
} from "#modules/bots/team-chat-startup";
import { ComputerStreamHub } from "#modules/computers/computer-stream";
import { homeRetentionSweep } from "#modules/computers/home-retention";
import { mountLocalComputerHost } from "#modules/computers/local-settings";
import { mountScreenTarget } from "#modules/computers/screen-proxy";
import { storeInboundAttachment } from "#modules/content/artifacts";
import { mountScriptAssets } from "#modules/content/script-assets";
import { mountSharedPages } from "#modules/content/shared-pages";
import { endUserDeviceSession, mountUserDeviceRoutes } from "#modules/devices/user-devices";
import { pluginSubmissionRoutes } from "#modules/integrations/plugin-submissions";
import { mountMailMcpHttpRoutes } from "#modules/mail/http";
import { moveMcpArgsIntoSecrets } from "#modules/mcp/mcp-args-migration";
import { mountMeetingWebhook } from "#modules/meetings/routes";
import { configuredEmailProvider } from "#modules/messaging/email";
import {
  createMessagingInboundHandler,
  teamChatSenderCanWakeMessageRoutines,
  wakeMessageRoutines,
} from "#modules/messaging/messaging-inbound";
import { createMessagingReceipts } from "#modules/messaging/messaging-receipts";
import { mountMessagingWebhookRoutes } from "#modules/messaging/messaging-webhook";
import { mountWebhookHttpRoutes } from "#modules/messaging/webhook";
import { setAIAdministrator } from "#modules/models/ai-administrators";
import { mountAppAssociation, nativePasskeys } from "#modules/platform/app-association";
import { authorizedResponse } from "#modules/platform/authorized-response";
import { clientBuildMiddleware, readDeployedWebBuild } from "#modules/platform/client-build";
import {
  clientIpMiddleware,
  createClientIpResolver,
  defaultTrustedProxies,
  requestClientIp,
  withClientIp,
} from "#modules/platform/client-ip";
import { clientProtocolMiddleware } from "#modules/platform/client-protocol";
import {
  databaseErrorHandler,
  retryUnavailableRequests,
} from "#modules/platform/database-unavailable";
import type { AppEnv } from "#modules/platform/env";
import { loadEnv } from "#modules/platform/env";
import { healthRoutes } from "#modules/platform/health";
import { startHourlySweep } from "#modules/platform/hourly-sweep";
import { trackInFlightRequests } from "#modules/platform/in-flight-requests";
import { monitoringRoutes } from "#modules/platform/monitoring";
import { mountApiRequestBodyLimits, rpcBodyLimit } from "#modules/platform/request-body-limit";
import { createRouter } from "#modules/platform/router";
import { mountAuditExportRoute } from "#modules/security/audit-export";
import { cspReportRoutes } from "#modules/security/csp-report";
import { createAuthResponseAudit } from "#modules/security/security-audit";
import { createPendingServerUpdates, createServerUpdates } from "#modules/server-updates/service";
import { startWorkspaceLifecycle } from "#modules/spaces/workspace-lifecycle";
import { installationHttpListener } from "#modules/transport/installation-http";
import { startInstallationRelay } from "#modules/transport/installation-relay";
import { createSpeechSummarizer } from "#modules/voice/speech-summary";
import {
  mountVoiceHttpRoutes,
  transcribeInboundVoice,
  voiceAccountErrorStatus,
} from "#modules/voice/voice";
import { createServerObserver } from "./server-observation.js";

/**
 * Native clients always send the app scheme, including in Expo Go, so no
 * exp:// origin is trusted: it would accept any Expo host as a redirect target.
 * The loopback entries are the Expo web dev server.
 */
export const MOBILE_AUTH_ORIGINS = [
  "orkbot://",
  "http://localhost:8081",
  "http://127.0.0.1:8081",
  "http://localhost:19006",
  "http://127.0.0.1:19006",
];

// Deploys give the old API 30 seconds to stop before killing it.
const REQUEST_DRAIN_MS = 20_000;

export interface AppHandles {
  app: Hono;
  prisma: PrismaClient;
  jobs: JobPublisher;
  sandbox: SandboxProvider;
  composio?: ComposioProvider;
  connectors: ConnectorRegistry;
  messaging?: MessagingSurface;
  email?: TransactionalEmailProvider;
  notifications: NotificationProvider;
  executor: ReturnType<typeof createRunExecutor>;
  runtime: AgentRuntime;
  awaitIdle?: () => Promise<void>;
  backgroundFailures?: () => Array<{ name: string; count: number }>;
  /** Node `upgrade` listener for desktop device sockets; absent when the feature is off. */
  handleUpgrade?: UserDeviceHub["handleUpgrade"];
  stop: () => Promise<void>;
}

// Startup and everything it schedules (pollers, team chat, the in-memory job
// queue, retries) runs across tenants. Requests start without a context and get
// one per route: tenant for signed-in procedures, system for auth and webhooks.
export function createApp(overrides: CreateAppOverrides = {}): Promise<AppHandles> {
  return runAsSystem("api startup and background work", () => buildApp(overrides));
}

type CreateAppOverrides = Partial<AppEnv> & {
  /** Explicit operator delegation; workspace roles never enable deployment control. */
  serverUpdateSetup?: {
    adapter: ServerUpdateAdapter;
    installationId: string;
    delegatedAccountKey: string | null;
  };
  prisma?: PrismaClient;
  realtime?: RealtimeFanout;
  sandbox?: SandboxProvider;
  composio?: ComposioProvider;
  /** Test-only connector providers registered beside the configured ones. */
  connectors?: ConnectorProvider[];
  pipedream?: ManagedConnectorProvider;
  messaging?: MessagingSurface;
  email?: TransactionalEmailProvider;
  notifications?: NotificationProvider;
  billing?: BillingProvider;
  meetings?: MeetingConnection | null;
  remoteConnectors?: RemoteConnectorDependencies;
  pluginRepoFetcher?: PluginRepoFetcher;
  pluginMarketplaceRead?: PluginTextReader;
  modelConnectionFetch?: typeof fetch;
  logger?: Logger;
  runtime?: AgentRuntime;
  contextStrategy?: AgentContextStrategy;
  /** Test-only stand-in for desktops connected to this server. */
  userDevices?: UserDeviceGateway;
  /** Test-only present moment the agent is told. */
  now?: () => Date;
};

async function buildApp(overrides: CreateAppOverrides): Promise<AppHandles> {
  const {
    serverUpdateSetup,
    prisma: prismaOverride,
    realtime: realtimeOverride,
    sandbox: sandboxOverride,
    composio: composioOverride,
    connectors: connectorOverrides = [],
    pipedream: pipedreamOverride,
    messaging: messagingOverride,
    email: emailOverride,
    notifications: notificationsOverride,
    billing: billingOverride,
    meetings: meetingsOverride,
    remoteConnectors,
    modelConnectionFetch,
    pluginRepoFetcher,
    pluginMarketplaceRead,
    logger: loggerOverride,
    runtime: runtimeOverride,
    contextStrategy,
    userDevices: userDevicesOverride,
    now,
    ...envOverrides
  } = overrides;
  const env = { ...loadEnv(process.env), ...envOverrides };
  const discoveryRemote = { ...remoteConnectors, discoveryLimits: env.mcpDiscovery };
  if (env.passwordAuth === false) env.messagingOpenSignup = false;
  const logger = loggerOverride ?? createServiceLogger({ service: SERVICE_NAMES.api });
  installLogger(logger);
  const poolMax = parsePositiveInteger(process.env.DB_POOL_MAX, 4);
  configureProviderTransactionPool(poolMax);
  const created = prismaOverride
    ? { prisma: prismaOverride, pool: undefined }
    : createDb(env.databaseUrl, {
        poolMax,
        applicationName: "orkbot-api",
        keyProvider: contentKeyProviderFromEnv(),
        encryptContent: env.contentEncryption,
      });
  let { prisma } = created;
  // Built before anything listens, so a bad TRUSTED_PROXIES entry stops startup.
  const clientIp = createClientIpResolver({
    // Unset trusts the proxies a stack is built with: on loopback or on the API's own networks.
    // Trusting none would make the web proxy every client, one sign-in rate-limit bucket for all.
    trustedProxies: env.trustedProxies.length > 0 ? env.trustedProxies : defaultTrustedProxies(),
    header: env.clientIpHeader,
  });
  const rowSecurity = rowSecurityWarning(await describeRowSecurity(prisma));
  if (rowSecurity) logger.warn(rowSecurity);
  const weakEncryptionKey = encryptionKeyWarning(process.env);
  if (weakEncryptionKey) logger.warn(weakEncryptionKey);
  const realtime =
    realtimeOverride ??
    (created.pool
      ? new PostgresRealtimeFanout({
          connectionString: env.realtimeDatabaseUrl,
          publisher: created.pool,
        })
      : new InMemoryRealtimeFanout());
  const secrets = createSecretStore(env.encryptionKey, process.env, realtime);
  await secrets.start();
  if (secrets.describe().capabilities.degraded)
    logger.warn("Secret storage degraded; encrypted credentials remain available");
  prisma = withSecretPersistence(prisma, secrets);
  installSecurityEventStore(prisma);
  installAuditEventStore(prisma);
  const accountsIssuer = env.accountsIssuer ?? "https://api.ork.run";
  const installation = env.accountsEnabled
    ? new InstallationClient(prisma, { issuer: accountsIssuer, encryptionKey: env.encryptionKey })
    : undefined;
  const hostAccessAllowed = installation
    ? async () => !(await installation.registered())
    : undefined;
  const workspaceAuthority = installation
    ? new WorkspaceAuthority(
        prisma,
        installation,
        accountsIssuer,
        realtime,
        new FilePersonalRevocations(join(env.dataDir, "identity", "personal-revocations")),
      )
    : undefined;
  const serverAI = workspaceAuthority
    ? new ServerAICatalog({
        prisma,
        secrets,
        realtime,
        principal: async (actor) =>
          actor.sessionId &&
          (await workspaceAuthority.session(actor.sessionId, actor.userId, actor.spaceId))
            ? verifiedNativeSessionIdentity(prisma, actor.sessionId, actor.userId, accountsIssuer)
            : null,
        authorizeWork: (actor) =>
          workspaceAuthority.work(actor.spaceId, actor.userId, actor.membershipVersion),
      })
    : undefined;
  const serverAIOAuth = serverAI
    ? new ServerAIOAuth({ prisma, secrets, catalog: serverAI })
    : undefined;
  const serverAIModels = serverAI
    ? new ServerAIModels({
        prisma,
        secrets,
        catalog: serverAI,
        allowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
      })
    : undefined;
  const workspaceSessionAllowed = async (session: {
    user: { id: string };
    session: { id: string };
  }) => {
    if (installation && (await installation.registered()))
      return !!(await workspaceAuthority!.session(session.session.id, session.user.id));
    if (!env.accountsEnabled || env.desktopAccountKey) return true;
    if (!env.bootstrapSecret) return false;
    return runAsSystem("verify workspace membership", () =>
      authorizeWorkspaceSession(prisma, {
        issuer: accountsIssuer,
        bootstrapSecret: env.bootstrapSecret!,
        sessionId: session.session.id,
        userId: session.user.id,
      }),
    );
  };
  const unreadableMasterKeys = await verifyContentKeys(prisma);
  if (unreadableMasterKeys.length)
    logger.error("Stored space keys need master keys that are not configured", undefined, {
      masterKeyIds: unreadableMasterKeys,
    });
  const analytics = createProductAnalytics();
  const events = createThreadEvents(prisma, realtime, {
    analytics,
    runSecretWriter: createRunSecretWriter(secrets),
  });
  const ticketBoardEnabled = env.ticketBoardEnabled;
  const boardEvents = createBoardEvents(realtime);
  const environmentSignupPolicy = signupPolicyFromEnv(env);
  // Mirror the env policy for the previous release during a rolling deploy.
  await prisma.deploymentSettings.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      signupsEnabled: environmentSignupPolicy.enabled,
      signupAllowlist: environmentSignupPolicy.allowlist.join(","),
      signupPolicyInitialized: true,
    },
    update: {
      signupsEnabled: environmentSignupPolicy.enabled,
      signupAllowlist: environmentSignupPolicy.allowlist.join(","),
      signupPolicyInitialized: true,
    },
  });

  const jobKind = env.wakeupDriver;
  const inMemoryJobs = jobKind === "memory" ? new InMemoryJobQueue() : undefined;
  // prismaOverride skips createDb, so there is no shared pool; keep a bounded one for jobs.
  let ownedJobPool: Pool | undefined;
  if (!inMemoryJobs && !created.pool) {
    ownedJobPool = createPool(env.databaseUrl, {
      poolMax: parsePositiveInteger(process.env.DB_POOL_MAX, 4),
      applicationName: "orkbot-api-jobs",
    });
  }
  const jobPool = created.pool ?? ownedJobPool;
  const shutdown = new AbortController();
  // Chat starts in the process that receives it; the worker only takes what this one can't.
  const runs = inMemoryJobs ? undefined : new RunStarter(realtime, { signal: shutdown.signal });
  const jobs =
    inMemoryJobs ??
    new RunJobPublisher(
      prisma,
      new GraphileJobPublisher(
        jobPool ??
          (() => {
            throw new Error("Graphile job publisher requires a PostgreSQL pool");
          })(),
        prisma,
      ),
      runs!,
    );
  const ticketChanges = createTicketChangeNotifier({
    boardEvents,
    jobs,
    prisma,
    ticketBoardEnabled,
  });
  const {
    runtime,
    sandbox,
    memory,
    memoryProviders,
    home,
    artifacts,
    codexCatalog,
    mediaGeneration,
  } = await createRunResources({
    prisma,
    secrets,
    dataDir: env.dataDir,
    runtimeKind: env.agentRuntime,
    sessionRoot: env.piSessionRecording ? piSessionsRoot(env.dataDir) : undefined,
    runtime: runtimeOverride,
    sandbox: sandboxOverride,
    sandboxKind: env.sandboxProvider,
    sandboxOptions: sandboxOverride
      ? {}
      : {
          ...sandboxProviderOptionsFromEnv(),
          hostAccessAllowed,
          supervisorUrl: env.sandboxSupervisorUrl,
          supervisorToken: env.sandboxSupervisorToken,
          e2bApiKey: env.e2bApiKey,
          novitaApiKey: env.novitaApiKey,
          sandboxTemplate: env.sandboxTemplate,
          daytonaApiKey: env.daytonaApiKey,
          daytonaApiUrl: env.daytonaApiUrl,
          daytonaTarget: env.daytonaTarget,
          boatApiKey: env.boatApiKey,
          boatApiUrl: env.boatApiUrl,
        },
  });
  const mcpOAuth = new McpOAuthBroker(
    prisma,
    secrets,
    remoteConnectors,
    env.mcpAllowPrivateEndpoint,
  );
  const oauthLogins = new PiOAuthLogins(undefined, { prisma, secrets });
  void home.removeStaleStaging().catch((error) => getLogger().error("home staging cleanup", error));
  const mcp = new McpConnector(
    prisma,
    secrets,
    {
      allowedCommands: env.mcpStdioAllowedCommands,
      ...env.mcpStdio,
      stdioEnabled: env.mcpStdioEnabled && !installation,
      discoveryLimits: env.mcpDiscovery,
      network: remoteConnectors,
      events,
      allowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
    },
    mcpOAuth,
  );
  const pipedreamConfig = pipedreamConfigFromEnv(env);
  const pipedream =
    pipedreamOverride ??
    (isPipedreamEnabled(pipedreamConfig)
      ? new PipedreamConnector(pipedreamConfig, discoveryRemote)
      : undefined);
  // This process registers the inbound sink, so it must hold Telegram's getUpdates connection.
  const messagingPlatforms = await messagingPlatformsFromEnv(
    env.slackClientId ? { ...env, slackBotToken: undefined } : env,
    { pollInboundMessages: true },
  );
  const legacyMessaging =
    messagingOverride ??
    (isMessagingSurfaceEnabled(messagingPlatforms, {
      deploymentModelConfigured: env.deploymentModelConfigured,
      openSignup: env.messagingOpenSignup,
    })
      ? new ChatSdkMessagingSurface(messagingPlatforms)
      : undefined);
  const { messaging, installations: messagingInstallations } = messagingOverride
    ? { messaging: messagingOverride, installations: undefined }
    : installedMessaging(prisma, secrets, env, legacyMessaging, jobs);
  const configuredEmail = emailOverride ?? configuredEmailProvider(env);
  const localEmailEmulator =
    !configuredEmail && env.emailEmulator
      ? new EmailEmulator((message) => {
          getLogger().info("email emulator captured message", {
            "email.subject": message.subject,
          });
        })
      : undefined;
  if (localEmailEmulator && !isLocalhostOrLoopbackIp(env.apiHost)) {
    throw new Error("EMAIL_EMULATOR requires API_HOST to be a loopback host");
  }
  const email: TransactionalEmailProvider | undefined = configuredEmail ?? localEmailEmulator;
  const onEmailError = (error: unknown) =>
    getLogger().error("transactional email delivery failed", error);
  const stripeBilling = stripeBillingConfigFromEnv(env);
  const billingProvider: BillingProvider | undefined =
    billingOverride ?? (stripeBilling ? new StripeBillingProvider(stripeBilling) : undefined);
  const billing = billingProvider
    ? createBillingService({
        prisma,
        provider: billingProvider,
        sandbox,
        webOrigin: env.webOrigin,
        managedModelsAvailable: resolveDeploymentModel().configured,
        analytics,
      })
    : undefined;
  const modelCreditsEnabled = billing?.modelCreditsEnabled ?? false;
  await prisma.deploymentSettings.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      modelCreditsEnabled,
    },
    update: { modelCreditsEnabled },
  });
  const installed = new InstalledConnectorProvider(
    prisma,
    secrets,
    discoveryRemote,
    env.mcpAllowPrivateEndpoint,
  );
  const integrationSettings = new IntegrationProviderSettings(prisma, secrets, env.encryptionKey, {
    composio:
      composioOverride ??
      (isComposioEnabled(env.composioApiKey)
        ? new ComposioConnector({ apiKey: env.composioApiKey })
        : undefined),
    pipedream,
  });
  const stack = createConnectorStack(composioOverride, [
    installed,
    ...integrationSettings
      .providers()
      .filter((provider) => !composioOverride || provider.describe().id !== "composio"),
    mcp,
    new MailMcpConnector(prisma, secrets, { allowPrivateEndpoint: env.mcpAllowPrivateEndpoint }),
    ...(installation ? [new ManagedIntegrationConnector(prisma, installation)] : []),
    ...connectorOverrides,
  ]);
  integrationSettings.warmDirectories();
  if (env.passwordAuth === false && (env.oidc || env.accountsEnabled)) {
    await expireNonOidcSessions(
      prisma,
      env.oidc?.issuer ?? accountsIssuer,
      installation && (await installation.registered()) ? undefined : env.desktopAccountKey,
    );
  }
  const pushTokens = new PrismaPushTokenStore(prisma, env.encryptionKey);
  const notifications =
    notificationsOverride ??
    new ExpoPushProvider(pushTokens, {
      sessionExpiresAt: (sessionId) => pushSessionExpiresAt(prisma, sessionId),
      jobs,
      accessToken: env.expoAccessToken,
      voip: await createApnsVoipProvider(env.apnsVoip),
    });
  const userDeviceSecret = userDeviceForwardSecret(env.encryptionKey);
  const userDeviceHub = env.userDevicesEnabled
    ? new UserDeviceHub({
        prisma,
        address: userDeviceInternalAddress(env.apiHost, env.port),
        allowHostAccess: hostAccessAllowed,
        ...(env.accountsEnabled
          ? {
              authorizeSession: async (userId: string, sessionId: string) =>
                (!hostAccessAllowed || (await hostAccessAllowed())) &&
                workspaceSessionAllowed({ user: { id: userId }, session: { id: sessionId } }),
            }
          : {}),
      })
    : undefined;
  const userDevices = userDeviceHub
    ? new UserDevices({
        prisma,
        forwardSecret: userDeviceSecret,
        hub: userDeviceHub,
        allowHostAccess: hostAccessAllowed,
      })
    : undefined;
  const deviceSessions = {
    prisma,
    devices: userDevices ?? new UserDevices({ prisma, forwardSecret: userDeviceSecret }),
  };
  const auth = createAuth(prisma, {
    workspaceAuthority,
    analytics,
    passwordAuth: env.passwordAuth,
    breachedPasswordCheck: env.breachedPasswordCheck,
    oidc: env.oidc,
    nativeAccounts: env.accountsEnabled
      ? { issuer: accountsIssuer, bootstrapSecret: env.bootstrapSecret }
      : undefined,
    secret: env.authSecret,
    baseURL: env.authUrl,
    webOrigin: env.webOrigin,
    signupsEnabled: env.signupsEnabled,
    signupAllowlist: env.signupAllowlist,
    singleAccount: Boolean(env.desktopStackToken),
    singleAccountOwnerKey: env.desktopAccountKey,
    email,
    logger: {
      level: "error",
      log: (_level, _message, ...args) => {
        const error = args.find((arg) => arg instanceof Error);
        if (isDatabaseUnavailable(error)) {
          databaseOperationFailed(error);
          markExpectedFailure();
          enrichLogContext({ "db.unavailable": true });
          return;
        }
        getLogger().error("auth.request.failed", error);
      },
    },
    onEmailError,
    afterSignIn:
      email && env.welcomeEmailEnabled
        ? (userId, headers) =>
            sendWelcomeEmail(
              {
                prisma,
                email,
                origin: env.authUrl,
                secret: env.authSecret,
                onError: (error) => getLogger().error("welcome email delivery failed", error),
              },
              userId,
              headers,
            )
        : undefined,
    extraOrigins: MOBILE_AUTH_ORIGINS,
    androidAppCertFingerprints: env.passkeyAndroidCertFingerprints,
    beforeDeleteUser: async (userId) => {
      // First, so a provider failure aborts deletion before anything is destroyed.
      await billing?.cancelForDeletedUser(userId);
      await deleteAccountContent(
        {
          prisma,
          sandbox,
          home,
          jobs,
          artifacts,
          dataDir: env.dataDir,
          messagingInstallations,
          secrets,
        },
        userId,
      );
      await removePiUserSessions(env.dataDir, userId);
      await pushTokens
        .remove(userId)
        .catch((error) => getLogger().error("push token removal failed", error));
    },
    // The session change already happened, so a registration cleanup failure must not fail sign-out.
    afterDeleteSession: async (session) => {
      await pushTokens
        .endSession(session.userId, session.id)
        .catch((error) => getLogger().error("push token removal failed", error));
      await endUserDeviceSession(deviceSessions, session).catch((error) =>
        getLogger().error("user device revocation failed", error),
      );
    },
    afterReplaceSession: async (previous, session) => {
      await pushTokens
        .endSession(session.userId, previous.id, session.id)
        .catch((error) => getLogger().error("push token session update failed", error));
      await endUserDeviceSession(deviceSessions, previous, session).catch((error) =>
        getLogger().error("user device session update failed", error),
      );
    },
  });
  const oauthTokenUpgrade = auth
    .encryptStoredOAuthTokens()
    .catch((error) => getLogger().error("oauth token encryption upgrade failed", error));
  const mcpArgsMove = moveMcpArgsIntoSecrets(prisma, secrets, { signal: shutdown.signal })
    .then(({ moved }) => {
      if (moved) getLogger().info("mcp server arguments encrypted", { count: moved });
    })
    .catch((error) => {
      if (!shutdown.signal.aborted) getLogger().error("mcp server arguments move failed", error);
    });
  // One provider instance so emulator launches and polls share the same Map.
  const cloudAgent = createCloudAgentConnection({
    CLOUD_AGENT_PROVIDER: env.cloudAgentProvider,
    CURSOR_API_KEY: env.cursorApiKey,
    CLOUD_AGENT_SPACE_ID: env.cloudAgentSpaceId,
  });
  const meetings = meetingsOverride === undefined ? createMeetingConnection() : meetingsOverride;
  const paymentWallet = await createPaymentWalletProvider({
    PAYMENT_WALLET_PROVIDER: env.paymentWalletProvider,
    PAYMENT_WALLET_CLIENT_ID: env.paymentWalletClientId,
  });
  const executor = createRunExecutor({
    serverAIModels,
    authorizeWork: workspaceAuthority ? (scope) => workspaceAuthority.execution(scope) : undefined,
    billingEnabled: modelCreditsEnabled,
    maxUploadSizeBytes: env.maxUploadSizeBytes,
    mediaGeneration,
    contextStrategy,
    prisma,
    runtime,
    codexCatalog,
    sandbox,
    memory,
    memoryProviders,
    home,
    artifacts,
    connector: stack.connector,
    connectors: stack.connector,
    listConnectedPluginSlugs: async (userId, signal) => {
      const provider = await integrationSettings.resolve("composio");
      if (!provider) return [];
      return provider.listConnectedExternalIds({
        userId,
        spaceId: "",
        operationId: "connections.sync",
        traceId: "connections.sync",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
          : AbortSignal.timeout(15_000),
      });
    },
    listActivePluginConnectionRefs: async (userId, signal) => {
      const provider = await integrationSettings.resolve("composio");
      if (!provider) return undefined;
      return provider.listActiveConnectionRefs?.({
        userId,
        spaceId: "",
        operationId: "connections.sync",
        traceId: "connections.sync",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
          : AbortSignal.timeout(15_000),
      });
    },
    secrets: [
      env.deploymentModelKey ?? "",
      env.composioApiKey ?? "",
      env.cursorApiKey ?? "",
      process.env.TYPESAFE_API_KEY ?? "",
    ].filter(Boolean),
    secretStore: secrets,
    secretHttp: remoteConnectors,
    mcpAllowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
    deploymentModelKey: env.deploymentModelKey,
    deploymentModelConfigured: env.deploymentModelConfigured,
    dataDir: env.dataDir,
    notifications,
    jobs,
    events,
    onTicketChange: ticketChanges,
    ticketBoardEnabled,
    phoneCallsEnabled: env.phoneCallsEnabled,
    phoneCallRingSeconds: env.phoneCallRingSeconds,
    phoneCallCooldownMinutes: env.phoneCallCooldownMinutes,
    messaging: messaging ? createMessagingContextLoader(prisma, { messaging, jobs }) : undefined,
    web: createWebProvider(),
    cloudAgent,
    meetings,
    userDevices: userDevicesOverride ?? userDevices,
    paymentWallet,
    shutdownSignal: shutdown.signal,
    now,
  });

  const jobHandlers = createBackgroundJobHandlers({
    executor,
    prisma,
    sandbox,
    home,
    artifacts,
    jobs,
    events,
    // Every API container runs node as the same pid, and deploys run old and new side by side.
    workerId: `${hostname()}:${process.pid}`,
    runtime,
    notifications: notifications instanceof ExpoPushProvider ? notifications : undefined,
    secretStore: secrets,
    memoryProviders,
    deploymentModelKey: env.deploymentModelKey,
    deploymentModelConfigured: env.deploymentModelConfigured,
    messaging,
    cloudAgent,
    meetings,
    paymentWallet,
    mediaGeneration,
    maxUploadSizeBytes: env.maxUploadSizeBytes,
  });
  if (inMemoryJobs) {
    await inMemoryJobs.start(jobHandlers);
  }
  runs?.attach(jobHandlers);
  const reconciler = inMemoryJobs
    ? createJobReconciler({
        prisma,
        jobs,
        events,
        notifications,
        reconcileModelCredits: createModelCreditReconciler({
          prisma,
          lookup: deploymentModelUsageLookup(),
        }),
        reconcileCloudAgents: () => reconcileCloudAgents({ prisma, jobs, cloudAgent }),
        reconcileMeetings: () => reconcileMeetings({ prisma, jobs, meetings }),
        reconcilePurchases: () => reconcilePurchases({ prisma, jobs, paymentWallet }),
        reconcileMediaVideos: () => reconcileMediaVideos({ prisma, jobs, mediaGeneration }),
        reconcileComputerUpdates: () => reconcileComputerUpdates({ prisma, jobs }),
        reconcileComputerOrphans: () => reconcileComputerOrphans({ prisma, sandbox }),
        reconcileStrategicInitiatives: createStrategicInitiativeReconciler({
          prisma,
          jobs,
          billingEnabled: modelCreditsEnabled,
        }),
        reconcileSecurityEventRetention: createSecurityEventPruner(
          prisma,
          securityEventRetentionDays(),
        ),
        reconcileAuditLog: createAuditLogReconciler(prisma, auditLogConfig()),
        reconcileIdleComputers: createIdleComputerSweeper({ prisma, jobs }),
      })
    : undefined;
  reconciler?.start();
  const stopReferralEmails =
    email && env.welcomeEmailEnabled && billing?.referralsEnabled
      ? startHourlySweep(
          sendReferralEmails({
            prisma,
            email,
            appUrl: new URL("/app", env.webOrigin).href,
            origin: env.authUrl,
            secret: env.authSecret,
            onError: onEmailError,
          }),
          onEmailError,
        )
      : undefined;

  // Self-hosted deployments without billing keep every saved home.
  const stopHomeRetention =
    email && billingProvider && home instanceof ObjectAgentHomeStore
      ? startHourlySweep(
          homeRetentionSweep({
            prisma,
            email,
            appUrl: new URL("/app", env.webOrigin).href,
            onError: (error) => getLogger().error("saved home retention failed", error),
          }),
          (error) => getLogger().error("saved home retention failed", error),
        )
      : undefined;

  const stopOrganizationDeletions = startHourlySweep(
    finishStalledOrganizationDeletions({
      prisma,
      sandbox,
      home,
      jobs,
      artifacts,
      dataDir: env.dataDir,
      messagingInstallations,
      secrets,
      billing,
    }),
    (error) => getLogger().error("stalled organization deletion failed", error),
  );

  const serverUpdates = serverUpdateSetup
    ? serverUpdateSetup.delegatedAccountKey === null
      ? createPendingServerUpdates({
          prisma,
          ...serverUpdateSetup,
          delegatedAccountKey: null,
          issuer: accountsIssuer,
          currentRevision: env.gitSha ?? null,
        })
      : createServerUpdates({
          prisma,
          ...serverUpdateSetup,
          delegatedAccountKey: serverUpdateSetup.delegatedAccountKey,
          issuer: accountsIssuer,
          currentRevision: env.gitSha ?? null,
        })
    : undefined;
  serverUpdates?.start();

  let computerStreamHub: ComputerStreamHub | undefined;
  const router = createRouter({
    flushTeachingStream: (skillId) => computerStreamHub?.flushSkill(skillId) ?? Promise.resolve(),
    workspaceAuthority,
    serverAI,
    serverAIOAuth,
    serverAIModels,
    serverUpdates,
    speechSummary:
      env.voiceSummaryMinChars === undefined
        ? undefined
        : {
            minChars: env.voiceSummaryMinChars,
            summarize: createSpeechSummarizer({
              prisma,
              runtime,
              resolveModel: executor.resolveModel,
            }),
          },
    analytics,
    pluginRepoFetcher,
    pluginMarketplaceRead,
    publicPluginMarketplaceEnabled: env.publicPluginMarketplaceEnabled,
    cloudAgent,
    meetings,
    paymentWallet,
    codexCatalog,
    prisma,
    notifications,
    pushTokens,
    events,
    ticketChanges,
    boardEvents,
    rosterChanges: realtime.describe().capabilities.distributed
      ? createRosterChanges(realtime)
      : undefined,
    auth,
    jobs,
    sandbox,
    memory,
    memoryProviders,
    home,
    secrets,
    oauthLogins,
    mcpOAuth,
    mcp,
    connectors: stack.connector,
    remoteConnectors: discoveryRemote,
    modelConnectionFetch,
    // The scripted runtime never calls a provider, so neither does its connect.
    modelConnectionCheck: env.agentRuntime === "pi" ? verifyModelServesAgents : undefined,
    artifacts,
    email,
    onEmailError,
    dataDir: env.dataDir,
    billing,
    messagingInstallations,
    messaging: {
      enabled: Boolean(messaging),
      providers: messaging?.platforms().map((platform) => platform.provider) ?? [],
      addresses: Object.fromEntries(
        (messaging?.platforms() ?? []).flatMap((platform) =>
          platform.address ? [[platform.provider, platform.address]] : [],
        ),
      ),
      openSignup: env.messagingOpenSignup,
    },
    env: {
      phoneCallsEnabled: env.phoneCallsEnabled,
      phoneCallRingSeconds: env.phoneCallRingSeconds,
      ticketBoardEnabled,
      navLinks: env.navLinks,
      adminEmails: env.adminEmails,
      maxUploadSizeBytes: env.maxUploadSizeBytes,
      maxAttachmentsPerMessage: env.maxAttachmentsPerMessage,
      agentRuntime: env.agentRuntime,
      defaultProvider: env.defaultProvider,
      defaultModel: env.defaultModel,
      teamChatJudgeProvider: env.teamChatJudgeProvider,
      teamChatJudgeModel: env.teamChatJudgeModel,
      deploymentModelConfigured: env.deploymentModelConfigured,
      deploymentModelHostCredentials: env.deploymentModelHostCredentials,
      webOrigin: env.webOrigin,
      privacyPolicyUrl: env.privacyPolicyUrl,
      screenProxySecret: env.screenProxySecret,
      sandboxProvider: env.sandboxProvider,
      gitSha: env.gitSha,
      serverVersion: env.serverVersion,
      integrationsCatalogUrl: env.integrationsCatalogUrl,
      mcpAllowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
      desktopHostChoiceEnabled: Boolean(env.desktopStackToken) && !installation,
      mcpStdioEnabled: env.mcpStdioEnabled && !installation,
      mcpStdioAllowedCommands: env.mcpStdioAllowedCommands,
    },
  });
  const rpc = new RPCHandler(router, {
    clientInterceptors: [
      ({ path, next }) => {
        // oRPC supplies the matched procedure name, independent of user-controlled input.
        enrichLogContext({ "rpc.procedure": path.join(".") });
        return next();
      },
      onError((error, { path, signal }) => handleRpcError(error, path, signal)),
    ],
  });
  const app = new Hono();
  app.onError(databaseErrorHandler);
  const inFlight = trackInFlightRequests();
  app.use("*", inFlight.middleware);
  app.use("*", requestLogging(logger, { isExpectedError: isDatabaseUnavailable }));
  app.use("*", retryUnavailableRequests);
  app.use("*", clientIpMiddleware(clientIp, env.clientIpHeader));
  app.use(
    "*",
    cors({
      origin: (origin, c) => {
        // Anyone may submit a plugin from any site; the endpoint reads no cookies.
        if (c.req.path === PLUGIN_SUBMISSIONS_PATH) return "*";
        if (!origin) return env.webOrigin;
        return isTrustedOrigin(origin, env) ? origin : "";
      },
      credentials: true,
      exposeHeaders: [SERVER_BUILD_HEADER],
    }),
  );
  // Session and account replies must never be stored by a client or an HTTP cache.
  for (const path of ["/api/auth/*", "/rpc/*"]) {
    app.use(path, async (c, next) => {
      await next();
      c.header("cache-control", "no-store");
    });
  }
  const sessions = sessionRenewal(auth);
  app.use("*", sessions.middleware);
  app.use("*", async (c, next) => {
    if (
      !env.accountsEnabled ||
      c.req.path.startsWith("/rpc/") ||
      c.req.path.startsWith("/api/auth/native/") ||
      c.req.path === "/api/auth/sign-out"
    )
      return next();
    if (env.desktopAccountKey && !(await installation?.registered())) return next();
    if (!c.req.header("cookie") && !c.req.header("authorization")) return next();
    const session = await runAsSystem("workspace session", () => sessions.read(c.req.raw));
    if (session?.user && !(await workspaceSessionAllowed(session)))
      return c.json({ error: "Workspace access unavailable" }, 403);
    return next();
  });
  app.use(
    "/api/auth/native/*",
    nativeProtocolGuard(async () => Boolean(await installation?.registered())),
  );
  app.get("/api/auth/capabilities", (c) => {
    return c.json({
      protocol: SERVER_PROTOCOL_RANGE,
      aiConsent: true,
      accountsLogin: env.accountsEnabled || undefined,
      nativeRenderer: "bundled-v1",
      managedAccountKey: managedAccountKeyForRequest(
        env.desktopAccountKey,
        env.desktopStackToken,
        c.req.header("x-orkbot-desktop-stack-token"),
      ),
      sso: env.oidc
        ? { name: env.oidc.name, availability: auth.ssoAvailability() ?? "checking" }
        : null,
      passwordAuth: env.passwordAuth !== false,
      passwordReset: env.passwordAuth !== false && Boolean(email),
      resetUrl:
        env.passwordAuth !== false && email ? new URL("/reset-password", env.webOrigin).href : null,
      emailCode: auth.emailCodeSignIn,
      billing: Boolean(billing),
      passkeyRpId: auth.passkeyRpId,
      nativePasskeys: nativePasskeys(env, auth.passkeyRpId),
    } satisfies AuthCapabilities);
  });
  mountAppAssociation(app, env);
  if (localEmailEmulator && env.nodeEnv === "development") {
    app.get(
      "/api/dev/emails",
      () =>
        new Response(JSON.stringify(localEmailEmulator.sent), {
          headers: { "cache-control": "no-store", "content-type": "application/json" },
        }),
    );
  }
  app.route(
    "/",
    monitoringRoutes(
      env.browserMonitoring,
      fetch,
      async (request) => (await sessions.read(request))?.user.id,
    ),
  );
  app.route("/", cspReportRoutes(requestClientIp));
  app.route(
    "/",
    pluginSubmissionRoutes({
      prisma,
      email,
      adminEmails: env.adminEmails,
      webOrigin: env.webOrigin,
      clientIp: requestClientIp,
      onEmailError,
    }),
  );
  app.route("/", marketingEmailRoutes(prisma, env.authSecret));
  mountApiRequestBodyLimits(app);
  mountScreenTarget(app, prisma, env.screenProxySecret);
  mountScriptAssets(app);
  mountSharedPages(app, prisma, requestClientIp);
  const auditAuthResponse = createAuthResponseAudit();
  // Account and session tables, signup bootstrap and account deletion span tenants;
  // webhooks authenticate a bot or provider, then resolve the tenant from it.
  for (const [path, reason] of [
    ["/api/auth/*", "authentication"],
    ["/api/v1/bots/*", "bot webhook"],
    ["/api/v1/messaging/*", "messaging webhook"],
    ["/api/v1/phone/*", "messaging webhook"],
    ["/api/mcp/mail", "mail mcp endpoint"],
    ["/api/mcp/mail/*", "mail mcp endpoint"],
  ] as const) {
    app.use(path, (_c, next) => runAsSystem(reason, next));
  }
  mountAuthCallback(app, env.oidc?.redirectURI, env.authUrl);
  app.on(["GET", "POST"], "/api/auth/*", async (c) => {
    const path = new URL(c.req.url).pathname.replace("/api/auth", "");
    if (isBlockedAuthPath(path)) {
      return c.json({ error: "Not available in version 1" }, 404);
    }
    const ip = requestClientIp(c);
    const response = await auth.handler(withClientIp(emptyAuthBodyAsJson(c.req.raw), ip));
    await auditAuthResponse(path, ip, response);
    return response;
  });
  mountDesktopInstallation(app, {
    token: env.desktopStackToken,
    accountKey: env.desktopAccountKey,
    installation,
    authority: workspaceAuthority,
    delegate: (accountKey, fingerprint, expectedBindingVersion) =>
      setAIAdministrator(prisma, {
        accountKey,
        fingerprint,
        expectedBindingVersion,
        enabled: true,
      }),
  });
  mountLocalComputerHost(app, {
    token: env.desktopStackToken,
    sandboxProvider: env.sandboxProvider,
    hostAccessAllowed,
    prisma,
  });
  const requestSession = async (request: Request, readSession = sessions.read) => {
    // The bearer plugin turns a signed `Authorization: Bearer` into the session cookie.
    const session = await readSession(request);
    if (!session?.user) return null;
    const centralized = !!installation && (await installation.registered());
    const central = centralized
      ? await workspaceAuthority!.session(
          session.session.id,
          session.user.id,
          request.headers.get("x-orkbot-space-id"),
        )
      : null;
    if (centralized ? !central : !(await workspaceSessionAllowed(session))) return null;
    const actor = await actorFromMembership(
      requireMembership(
        prisma,
        session.user.id,
        central?.spaceId ?? request.headers.get("x-orkbot-space-id"),
        session.session.id,
      ),
    );
    return (
      actor && {
        actor: {
          ...actor,
          ...(central?.personalDeviceId ? { personalDeviceId: central.personalDeviceId } : {}),
        },
        sessionId: session.session.id,
        central,
      }
    );
  };
  const sessionActor = async (request: Request) => (await requestSession(request))?.actor ?? null;
  computerStreamHub = new ComputerStreamHub({
    prisma,
    events,
    jobs,
    sandbox,
    requestSession: async (request) => {
      const session = await requestSession(request);
      return session ? { actor: session.actor, central: session.central } : null;
    },
    workspaceAuthority,
    trustedOrigin: (origin) => isTrustedOrigin(origin, env),
  });
  app.use("/api/*", async (c, next) => {
    const session = await requestSession(c.req.raw);
    if (!session?.central) return next();
    const permission = await workspaceAuthority!.watchSession(session.central);
    if (permission.signal.aborted) {
      permission.dispose();
      return c.json({ error: "Forbidden" }, 403);
    }
    try {
      await next();
      c.res = authorizedResponse(c.res, {
        signal: AbortSignal.any([c.req.raw.signal, permission.signal]),
        dispose: permission.dispose,
      });
    } catch (error) {
      permission.dispose();
      throw error;
    }
  });
  if (userDeviceHub && userDevices) {
    mountUserDeviceRoutes(app, {
      prisma,
      hub: userDeviceHub,
      devices: userDevices,
      forwardSecret: userDeviceSecret,
      session: async (request) => {
        const found = await requestSession(request);
        return found ? { userId: found.actor.userId, sessionId: found.sessionId } : null;
      },
      trustedOrigin: (origin) => isTrustedOrigin(origin, env),
    });
  }
  if (messagingInstallations) {
    // Slack's registered redirect; the signed-in app finishes it so only the installer can.
    app.get("/api/v1/messaging/install/slack/callback", (c) => {
      const target = new URL("/messaging/slack/callback", env.webOrigin);
      target.search = new URL(c.req.url).search;
      return c.redirect(target.toString());
    });
  }
  app.use("/rpc/*", clientProtocolMiddleware());
  app.use(
    "/rpc/*",
    clientBuildMiddleware({
      webBuild: readDeployedWebBuild(new URL("../../web/dist/build-id", import.meta.url)),
      minimums: env.minimumClientBuilds ?? {},
    }),
  );
  const limitRpcBody = rpcBodyLimit(env.maxUploadSizeBytes);
  app.use("/rpc/*", async (c, next) => {
    const sessionStarted = performance.now();
    const session = await requestSession(c.req.raw).finally(() => {
      enrichLogContext({ "rpc.session_ms": Math.round(performance.now() - sessionStarted) });
    });
    const actor = session?.actor ?? null;
    const tooLarge = await limitRpcBody(c, actor !== null);
    if (tooLarge) return tooLarge;
    if (actor) {
      enrichLogContext({ "user.id": actor.userId, "space.id": actor.spaceId });
    }
    const permission = session?.central
      ? await workspaceAuthority!.watchSession(session.central)
      : undefined;
    let ownsResponse = false;
    if (permission?.signal.aborted) {
      permission.dispose();
      return c.json({ error: "Forbidden" }, 403);
    }
    try {
      const dispatchStarted = performance.now();
      const { matched, response } = await rpc
        .handle(c.req.raw, {
          prefix: "/rpc",
          context: {
            actor,
            sessionId: session?.sessionId,
            signal: permission
              ? AbortSignal.any([c.req.raw.signal, permission.signal])
              : c.req.raw.signal,
            // Same user in the same space, so leaving the space also ends a stream.
            // A database failure rejects this check; only a missing membership is unauthorized.
            stillAuthorized: async () => {
              const current = (await requestSession(c.req.raw, sessions.recheck))?.actor;
              return Boolean(
                actor && current?.userId === actor.userId && current.spaceId === actor.spaceId,
              );
            },
          },
        })
        .finally(() => {
          enrichLogContext({ "rpc.dispatch_ms": Math.round(performance.now() - dispatchStarted) });
        });
      if (matched) {
        const result = c.newResponse(response.body, response);
        if (!permission) return result;
        const guarded = authorizedResponse(result, {
          signal: AbortSignal.any([c.req.raw.signal, permission.signal]),
          dispose: permission.dispose,
        });
        ownsResponse = true;
        return guarded;
      }
      await next();
    } finally {
      if (!ownsResponse) permission?.dispose();
    }
  });
  mountAccountExportRoute(app, { prisma, auth, artifacts, home });
  mountAuditExportRoute(app, { prisma, sessionActor });
  mountVoiceHttpRoutes(app, { prisma, secrets, env }, async (c) => {
    const actor = await sessionActor(c.req.raw);
    if (actor) enrichLogContext({ "user.id": actor.userId, "space.id": actor.spaceId });
    return actor;
  });
  mountAccountImportRoute(
    app,
    {
      prisma,
      sandbox,
      home,
      jobs,
      artifacts,
      dataDir: env.dataDir,
      messagingInstallations,
      maxArtifactBytes: env.maxUploadSizeBytes,
    },
    sessionActor,
  );
  mountMeetingWebhook(app, { prisma, jobs, meetings });
  mountWebhookHttpRoutes(app, { prisma, secrets, events, jobs });
  mountMailMcpHttpRoutes(app, {
    prisma,
    secrets,
    allowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
  });
  if (billing && billingProvider) {
    mountBillingRoutes(app, {
      billing,
      provider: billingProvider,
      webOrigin: env.webOrigin,
      authenticate: sessionActor,
    });
  }
  // Shared with stop so a shutdown during retry delays does not restart polling.
  let messagingStopped = false;
  let stopInstalledBridges: (() => Promise<void>) | undefined;
  let clearMessagingRetryDelay: (() => void) | undefined;
  let messagingInitTask: Promise<void> | undefined;
  let clearTeamChatRetryDelay: (() => void) | undefined;
  let teamChatInitTask: Promise<void> | undefined;
  let teamChatBridge: TeamChatBridge | undefined;
  /** Constructed even before start() succeeds so stop() can cancel in-flight startup. */
  let teamChatBridgeInstance: TeamChatBridge | undefined;
  const pendingTeamChatInbound = new PendingTeamChatInbound();
  const receipts = messaging ? createMessagingReceipts(messaging) : undefined;
  if (messaging) {
    const inboundDeps = {
      prisma,
      events,
      jobs,
      sandbox,
      provision: (request, policyEnv) => provisionMessagingIdentity(prisma, request, policyEnv),
      openSignup: env.messagingOpenSignup,
      signupPolicy: {
        signupsEnabled: env.signupsEnabled,
        signupAllowlist: env.signupAllowlist,
      },
      acknowledge: receipts?.acknowledge,
      storeAttachment: ({ spaceId, userId, ...input }) =>
        storeInboundAttachment(
          { prisma, artifacts, maxUploadSizeBytes: env.maxUploadSizeBytes },
          { spaceId, userId },
          input,
        ),
      transcribe: ({ spaceId, userId, audio, mimeType, signal }) =>
        transcribeInboundVoice(
          {
            prisma,
            secrets,
            env: { mcpAllowPrivateEndpoint: env.mcpAllowPrivateEndpoint },
          },
          { spaceId, userId },
          { audio, mimeType, signal },
        ),
    } satisfies Parameters<typeof createMessagingInboundHandler>[0];
    const inbound = createMessagingInboundHandler(inboundDeps);
    const handleTeamChatInbound = async (
      bridge: TeamChatBridge,
      event: Parameters<typeof wakeMessageRoutines>[2],
    ) => {
      const mapped = toTeamChatInbound(event);
      if (!mapped) {
        await inbound(event);
        return;
      }
      const canWake = await teamChatSenderCanWakeMessageRoutines(inboundDeps, event);
      if (!canWake) {
        await bridge.receive(mapped);
        return;
      }

      // Persist a non-reconcilable row until routine routing owns or releases
      // the message, so the timer cannot start a second TeamChat run.
      const target = await bridge.receive(mapped, { queueAgent: false });
      if (!target.deferred) return;
      const leaseHeartbeat = await bridge.startDeferredReservationHeartbeat(
        target.externalMessageId,
      );
      let woken = false;
      bridge.markRoutineWakeInFlight(target.externalMessageId);
      try {
        const wakePromise = wakeMessageRoutines(inboundDeps, target, event, {
          // Must match TeamChatBridge ExternalConversation / recovery provider.
          deliveryProvider: bridge.providerId,
          externalMessageId: target.externalMessageId,
        });
        try {
          woken = await Promise.race([wakePromise, leaseHeartbeat.lost]);
        } catch (error) {
          if (isDeferredReservationLost(error)) {
            // Lease loss must not start a fallback agent beside an in-flight
            // wake: re-hold exclusive ownership while awaiting that wake, then
            // resolve from its settled result.
            let hold: { stop: () => void } | undefined;
            try {
              hold = await bridge.startDeferredReservationHeartbeat(target.externalMessageId);
            } catch {
              // Row already left deferred; wake CAS / resolve decide the winner.
            }
            try {
              try {
                woken = await wakePromise;
              } catch (wakeError) {
                const released = await bridge.resolveDeferredMessage(
                  target.externalMessageId,
                  "agent",
                  mapped.kind,
                );
                if (!released) {
                  throw new Error("Team chat deferred message ownership conflict", {
                    cause: wakeError,
                  });
                }
                await bridge.reconcileOnce();
                getLogger().error(
                  "team chat routine wake failed after deferred lease loss",
                  wakeError,
                );
                return;
              }
            } finally {
              hold?.stop();
            }
          } else {
            await bridge.resolveDeferredMessage(target.externalMessageId, "agent", mapped.kind);
            await bridge.reconcileOnce();
            throw error;
          }
        }
        const resolved = await bridge.resolveDeferredMessage(
          target.externalMessageId,
          woken ? "routine" : "agent",
          mapped.kind,
        );
        if (!resolved) {
          throw new Error("Team chat deferred message ownership conflict");
        }
        if (!woken) await bridge.reconcileOnce();
      } finally {
        bridge.clearRoutineWakeInFlight(target.externalMessageId);
        leaseHeartbeat.stop();
      }
    };
    const flushPendingTeamChatInbound = (bridge: TeamChatBridge) => {
      pendingTeamChatInbound.flush((event) => handleTeamChatInbound(bridge, event));
    };
    const makeTeamChatBridge = (
      botId: string,
      installation?: { id: string; workspaceId: string },
    ) => {
      const judge =
        env.teamChatJudgeProvider && env.teamChatJudgeModel
          ? new ModelTeamChatEngagementJudge({
              serverAIModels,
              prisma,
              runtime,
              secrets,
              deploymentProvider: env.defaultProvider,
              deploymentModel: env.defaultModel,
              deploymentModelKey: env.deploymentModelKey,
              allowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
              providerOverride: env.teamChatJudgeProvider,
              modelOverride: env.teamChatJudgeModel,
            })
          : new ModelTeamChatEngagementJudge({
              serverAIModels,
              prisma,
              runtime,
              secrets,
              deploymentProvider: env.defaultProvider,
              deploymentModel: env.defaultModel,
              deploymentModelKey: env.deploymentModelKey,
              allowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
            });
      const bridge = new TeamChatBridge({
        prisma,
        events,
        jobs,
        send: createMessagingTeamChatSender(messaging),
        fetchThreadHistory: createMessagingTeamChatHistory(messaging),
        storeAttachment: ({ spaceId, userId, ...input }) =>
          storeInboundAttachment(
            { prisma, artifacts, maxUploadSizeBytes: env.maxUploadSizeBytes },
            { spaceId, userId },
            input,
          ),
        providerId: "slack",
        botId,
        workspaceId: installation?.workspaceId,
        conversationPrefix: installation ? `slack~${installation.id}:` : undefined,
        onUnavailable: installation
          ? () => {
              installedBridges.delete(installation.id);
            }
          : undefined,
        isAvailable: installation
          ? async () => Boolean(await messagingInstallations?.isActive(installation.id))
          : undefined,
        judge,
        acknowledge: receipts?.acknowledge,
      });
      return bridge;
    };
    const installedBridges = new Map<
      string,
      { bridge: TeamChatBridge; pending: Promise<TeamChatBridge> }
    >();
    const installedRetries = new TeamChatStartupRetries((error) =>
      getLogger().error("installed team chat restore failed; retrying", error),
    );
    const retryInstalledBridge = (installation: {
      id: string;
      botId: string;
      workspaceId: string;
    }) => {
      installedRetries.schedule(installation.id, () =>
        runAsSystem("retry installed team chat", async () => {
          if (messagingStopped) return;
          const active = await messagingInstallations?.isActive(installation.id);
          if (!active || messagingStopped) return;
          await installedBridge(installation);
        }),
      );
    };
    const installedBridge = (installation: { id: string; botId: string; workspaceId: string }) => {
      const existing = installedBridges.get(installation.id);
      if (existing) return existing.pending;
      const bridge = makeTeamChatBridge(installation.botId, installation);
      const pending = bridge
        .start()
        .then(() => {
          installedRetries.succeeded(installation.id);
          return bridge;
        })
        .catch(async (error) => {
          installedBridges.delete(installation.id);
          await bridge.stop();
          retryInstalledBridge(installation);
          throw error;
        });
      installedBridges.set(installation.id, { bridge, pending });
      return pending;
    };
    if (messagingInstallations) {
      await Promise.all(
        (await messagingInstallations.targets()).map((installation) =>
          runAsSystem("resume installed team chat", () => installedBridge(installation)).catch(
            (error) => {
              getLogger().error("installed team chat could not resume", error);
            },
          ),
        ),
      );
    }
    stopInstalledBridges = async () => {
      installedRetries.stop();
      // Stop first so an in-flight start() is cancelled, then bound the wait
      // as the static bridge does.
      await Promise.all(
        [...installedBridges.values()].map(({ bridge, pending }) =>
          settleWithTimeout(
            bridge
              .stop()
              .catch(() => undefined)
              .then(() => pending.catch(() => undefined)),
            TEAM_CHAT_STARTUP_SHUTDOWN_MS,
          ),
        ),
      );
    };
    if (env.teamChatBotId) {
      const bridge = makeTeamChatBridge(env.teamChatBotId);
      teamChatBridgeInstance = bridge;
      try {
        await bridge.start();
        teamChatBridge = bridge;
      } catch (error) {
        getLogger().error("team chat bridge failed to start; retrying", error);
        teamChatInitTask = (async () => {
          let delayMs = 2_000;
          while (!messagingStopped) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, delayMs);
              clearTeamChatRetryDelay = () => {
                clearTimeout(timer);
                clearTeamChatRetryDelay = undefined;
                resolve();
              };
            });
            clearTeamChatRetryDelay = undefined;
            if (messagingStopped) return;
            try {
              await bridge.start();
              if (messagingStopped) {
                await bridge.stop();
                return;
              }
              teamChatBridge = bridge;
              flushPendingTeamChatInbound(bridge);
              return;
            } catch (retryError) {
              if (
                retryError instanceof Error &&
                retryError.message === "Team chat bridge start cancelled"
              ) {
                return;
              }
              getLogger().error("team chat bridge failed to start; retrying", retryError);
              delayMs = Math.min(delayMs * 5, 30_000);
            }
          }
        })();
      }
    }
    const handleInbound = async (event: MessagingInboundEvent) => {
      if (event.type !== "message") {
        await applyMessagingOutboundStatus(prisma, event);
        return;
      }
      if (event.installationBotId && !event.isDirect) {
        if (!event.installationId || !event.workspaceId) return;
        const installation = {
          id: event.installationId,
          botId: event.installationBotId,
          workspaceId: event.workspaceId,
        };
        await handleTeamChatInbound(await installedBridge(installation), event);
        return;
      }
      if (!event.installationBotId && prefersTeamChatSurface(event, env.teamChatBotId)) {
        const bridge = teamChatBridge;
        if (bridge) {
          await handleTeamChatInbound(bridge, event);
          return;
        }
        // Bridge is still starting (or retrying). Do not fall through to the
        // personal-line inbound path — that bypasses externalMessage ownership
        // and can wake routines for unlinked TeamChat senders.
        if (teamChatInitTask) {
          const pending = pendingTeamChatInbound.enqueue(event);
          if (!pending) {
            throw new Error("Team chat inbound buffer is full");
          }
          await pending;
          return;
        }
        throw new Error("Team chat bridge is unavailable");
      }
      await inbound(event);
    };
    messaging.onInbound((event) => runAsSystem("messaging inbound", () => handleInbound(event)));
    mountMessagingWebhookRoutes(app, { messaging });
    // Start polling adapters now rather than on the first webhook or send; a second poller
    // elsewhere would fight this one for Telegram's single getUpdates slot. Bounded retries
    // cover transient startup failures, otherwise polling-only bots stay dark.
    messagingInitTask = (async () => {
      const delayMs = [0, 2_000, 10_000];
      for (let attempt = 0; attempt < delayMs.length; attempt += 1) {
        if (messagingStopped) return;
        if (delayMs[attempt]! > 0) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, delayMs[attempt]);
            clearMessagingRetryDelay = () => {
              clearTimeout(timer);
              clearMessagingRetryDelay = undefined;
              resolve();
            };
          });
          clearMessagingRetryDelay = undefined;
        }
        if (messagingStopped) return;
        try {
          await messaging.initialize?.();
          return;
        } catch (error) {
          getLogger().error(
            attempt === delayMs.length - 1
              ? "messaging surface initialize failed"
              : "messaging surface initialize failed; retrying",
            error,
          );
        }
      }
    })();
  }

  app.route(
    "/",
    healthRoutes(
      () => ({
        runtime: env.agentRuntime,
        sandbox: env.sandboxProvider,
        messaging: Boolean(messaging),
        email: email?.describe().id ?? null,
        billing: billingProvider?.describe().id ?? null,
        jobs: jobKind,
        realtime: realtime.describe().id,
        secrets: secrets.describe(),
        degraded: secrets.describe().capabilities.degraded ?? false,
        revision: env.gitSha ?? null,
      }),
      // The statement timeout ends a stuck probe on the server too, freeing its connection.
      () =>
        prisma.$transaction([
          prisma.$executeRaw`SET LOCAL statement_timeout = 1500`,
          prisma.$queryRaw`SELECT 1`,
        ]),
      async () => ({ integrations: await stack.connector.configuredProviders() }),
    ),
  );

  const stopServerClaim =
    env.accountsEnabled && env.bootstrapSecret && !env.desktopAccountKey
      ? startServerClaimWorker(prisma, {
          issuer: accountsIssuer,
          origin: env.webOrigin,
          bootstrapSecret: env.bootstrapSecret,
          observe: createServerObserver(env.dataDir),
        })
      : undefined;
  const stopWorkspaceAuthority =
    installation && workspaceAuthority
      ? startWorkspaceAuthority(
          installation,
          workspaceAuthority,
          (error) => logger.error("Workspace authority synchronization failed", error),
          realtime,
          env.autoDirectRoute && !env.desktopAccountKey && env.webOrigin.startsWith("https://")
            ? env.webOrigin
            : undefined,
          !env.desktopAccountKey,
        )
      : undefined;
  if (stopWorkspaceAuthority && "ready" in stopWorkspaceAuthority) {
    let authorityWarmupTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      stopWorkspaceAuthority.ready,
      new Promise<void>((resolve) => {
        authorityWarmupTimer = setTimeout(resolve, 5_000);
        authorityWarmupTimer.unref?.();
      }),
    ]).finally(() => clearTimeout(authorityWarmupTimer));
  }
  const stopWorkspaceLifecycle =
    installation && workspaceAuthority && !env.desktopAccountKey
      ? startWorkspaceLifecycle(
          {
            installation,
            prisma,
            sandbox,
            home,
            jobs,
            artifacts,
            dataDir: env.dataDir,
            secrets,
            messagingInstallations,
          },
          (error) => logger.error("Workspace lifecycle operation failed", error),
        )
      : undefined;
  const installationTransport = installation
    ? new InstallationTransport({
        origin: env.webOrigin,
        identity: () => installation.transportIdentity(),
        listener: installationHttpListener(env.webOrigin, app.fetch),
        upgrade: (request, socket, head) => {
          if (computerStreamHub?.accepts(request)) {
            computerStreamHub.handleUpgrade(request, socket, head);
          } else {
            socket.destroy();
          }
        },
      })
    : undefined;
  const stopInstallationRelay =
    installation && workspaceAuthority && installationTransport
      ? startInstallationRelay({
          prisma,
          installation,
          authority: workspaceAuthority,
          transport: installationTransport,
          onError: (error) => logger.error("Installation relay unavailable", error),
        })
      : undefined;
  return {
    app,
    prisma,
    jobs,
    sandbox,
    composio: stack.composio,
    connectors: stack.connector,
    messaging,
    email,
    notifications,
    executor,
    runtime,
    awaitIdle: inMemoryJobs ? () => inMemoryJobs.awaitIdle() : undefined,
    backgroundFailures: inMemoryJobs ? () => inMemoryJobs.failureCounts() : undefined,
    handleUpgrade: (request, socket, head) => {
      if (installationTransport?.accepts(request))
        installationTransport.handleUpgrade(request, socket, head);
      else if (computerStreamHub?.accepts(request))
        computerStreamHub.handleUpgrade(request, socket, head);
      else if (userDeviceHub) userDeviceHub.handleUpgrade(request, socket, head);
      else socket.destroy();
    },
    stop: async () => {
      // Handlers still running would otherwise query the pool after it ends.
      const requestsSettled = settleWithTimeout(inFlight.settled(), REQUEST_DRAIN_MS);
      // Signal shutdown before disposing authority watches, which also abort their signals.
      shutdown.abort();
      await computerStreamHub?.close();
      installationTransport?.close();
      await stopInstallationRelay?.();
      await stopServerClaim?.();
      await settleWithTimeout(stopWorkspaceLifecycle?.(), REQUEST_DRAIN_MS);
      await stopWorkspaceAuthority?.();
      serverAI?.dispose();
      // Abort in-flight continueRun boot waits before draining jobs so stop() cannot sit
      // on waitForComputerReady for the full boot-wait window during shared Postgres journeys.
      auth.disposeOidcDiscovery();
      const serverUpdatesStopped = serverUpdates?.stop();
      // Aborted runs hand themselves back while realtime is still open to announce them.
      const runsStopped = runs?.stop();
      await userDeviceHub?.close();
      oauthLogins.abortAll();
      serverAIOAuth?.dispose();
      messagingStopped = true;
      clearMessagingRetryDelay?.();
      clearTeamChatRetryDelay?.();
      receipts?.stop();
      pendingTeamChatInbound.reject(new Error("Team chat bridge stopped before startup"));
      // Cancel in-flight start() before awaiting the retry task so stop() cannot
      // sit on DB/reconcile work that bridge.start() is still running.
      await settleWithTimeout(
        teamChatBridgeInstance ? teamChatBridgeInstance.stop().catch(() => undefined) : undefined,
        TEAM_CHAT_STARTUP_SHUTDOWN_MS,
      );
      await messagingInitTask?.catch(() => undefined);
      await settleWithTimeout(teamChatInitTask, TEAM_CHAT_STARTUP_SHUTDOWN_MS);
      await messaging?.shutdown?.();
      await teamChatBridge?.stop();
      await stopInstalledBridges?.();
      await stopReferralEmails?.();
      await stopHomeRetention?.();
      await stopOrganizationDeletions();
      await reconciler?.stop();
      await serverUpdatesStopped;
      await oauthTokenUpgrade;
      await mcpArgsMove;
      await runsStopped;
      await requestsSettled;
      await email?.drain?.();
      await jobs.close();
      await secrets.close();
      await realtime.close();
      await mcp.close();
      await installed.close();
      await prisma.$disconnect().catch(() => undefined);
      await created.pool?.end().catch(() => undefined);
      await ownedJobPool?.end().catch(() => undefined);
      await analytics?.flush();
      await logger.flush({ timeoutMs: 2_000 });
    },
  };
}

export function isTrustedOrigin(
  origin: string,
  env: Pick<AppEnv, "webOrigin" | "apiUrl" | "authUrl">,
) {
  if (!origin) return true;
  if (origin.startsWith("orkbot://")) return true;
  const allowed = new Set(
    [env.webOrigin, env.apiUrl, env.authUrl, ...MOBILE_AUTH_ORIGINS].flatMap(originVariants),
  );
  return allowed.has(origin);
}

function originVariants(origin: string): string[] {
  if (!origin || origin === "orkbot://") return [];
  const variants = [origin, ...loopbackTwinOrigins(origin)];
  try {
    const url = new URL(origin);
    if (url.protocol === "http:" || url.protocol === "https:") {
      variants.push(url.origin);
    }
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      const v6 = new URL(origin);
      v6.hostname = "[::1]";
      variants.push(v6.origin);
    }
  } catch {
    return variants;
  }
  return variants;
}

/**
 * No membership is no actor, which the RPC layer answers as 401. A database
 * failure, including the deployment-settings lookup, must stay a server error
 * so a blip does not look like a rejected session.
 */
export async function actorFromMembership(membership: Promise<Actor>): Promise<Actor | null> {
  try {
    return await membership;
  } catch (error) {
    if (error instanceof IsolationError) return null;
    throw error;
  }
}

/**
 * Some clients POST auth actions with an empty body (older phone sign-out, the web deletion code);
 * Better Auth rejects that before the endpoint runs.
 */
function emptyAuthBodyAsJson(request: Request) {
  if (
    request.method !== "POST" ||
    request.headers.get("content-length") !== "0" ||
    request.headers.has("transfer-encoding")
  ) {
    return request;
  }
  const headers = new Headers(request.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  return new Request(request, { headers, body: "{}" });
}

/**
 * Non-ORPCError failures are flattened into an opaque "Internal server error", so this log is
 * the only record of what broke. The cause chain matters: undici and most SDKs report a bare
 * "fetch failed" and keep the host and errno one level down.
 */
export function handleRpcError(
  error: unknown,
  path: readonly string[],
  signal?: AbortSignal,
): void {
  if (isDatabaseUnavailable(error)) {
    databaseOperationFailed(error);
    markExpectedFailure();
    throw new ORPCError("SERVICE_UNAVAILABLE", {
      message: "Database temporarily unavailable",
      cause: error,
    });
  }
  // A missing or foreign resource is the caller's mistake (a stale client, a deleted bot),
  // not a server failure, so it is a warning rather than an error report.
  if (error instanceof IsolationError) {
    getLogger().warn(`rpc ${path.join("/")} not found`, { "error.stack": error.stack });
    throw new ORPCError("NOT_FOUND", { message: error.message, cause: error });
  }
  if (error instanceof SpaceDeletionInProgressError) {
    throw new ORPCError("CONFLICT", { message: error.message, cause: error });
  }
  // The user's own voice account refused the request: theirs to fix.
  if (error instanceof VoiceAccountError) {
    getLogger().warn(`rpc ${path.join("/")} voice provider account rejected the request`, {
      reason: error.code ?? error.message,
    });
    throw new ORPCError(error.code ?? "FORBIDDEN", {
      status: voiceAccountErrorStatus(error.code),
      message: error.message,
      cause: error,
    });
  }
  // The computer provider did not start the computer in time, or could not be reached: an outage
  // on its side the user can retry, not a server failure.
  if (error instanceof SandboxUnavailableError || error instanceof SandboxUnresponsiveError) {
    const unavailable =
      error instanceof SandboxUnavailableError
        ? error
        : new SandboxUnavailableError({ cause: error });
    getLogger().warn(`rpc ${path.join("/")} computer unavailable`, {
      reason: unavailable.cause instanceof Error ? unavailable.cause.message : undefined,
    });
    markExpectedFailure();
    throw new ORPCError("SERVICE_UNAVAILABLE", { message: unavailable.message, cause: error });
  }
  // A provider kept another transaction busy past the wait; nothing failed, so the caller retries.
  if (error instanceof ProviderTransactionBusyError) {
    getLogger().warn(`rpc ${path.join("/")} provider transaction busy`);
    markExpectedFailure();
    throw new ORPCError("SERVICE_UNAVAILABLE", { message: error.message, cause: error });
  }
  if (error instanceof SandboxRateLimitError) {
    getLogger().warn(`rpc ${path.join("/")} computer rate limited`, {
      reason: error.cause instanceof Error ? error.cause.message : undefined,
    });
    throw new ORPCError("TOO_MANY_REQUESTS", { message: error.message, cause: error });
  }
  // The organization spent this period's computer allowance; its message says so.
  if (error instanceof SandboxAllowanceUsedError) {
    getLogger().warn(`rpc ${path.join("/")} computer allowance used up`);
    throw new ORPCError("FORBIDDEN", { message: error.message, cause: error });
  }
  // A retry cannot fix a damaged computer; its message tells the user to Recover it.
  if (error instanceof SandboxDamagedError) {
    getLogger().warn(`rpc ${path.join("/")} computer damaged`);
    throw new ORPCError("CONFLICT", { message: error.message, cause: error });
  }
  // The client went away mid-request, so whatever failed next has no one waiting for it.
  if (signal?.aborted && !(error instanceof ORPCError)) {
    getLogger().warn(`rpc ${path.join("/")} client disconnected`, {
      reason: error instanceof Error ? error.message : String(error),
    });
    markExpectedFailure();
    return;
  }
  logUnexpectedRpcError(error, path);
}

export function logUnexpectedRpcError(error: unknown, path: readonly string[]): void {
  // A procedure's own 5xx (a store it depends on is down) would otherwise reach the collector
  // only as an anonymous failed request; report it under the procedure with its cause.
  if (error instanceof ORPCError && error.status < 500) return;
  const where = `rpc ${path.join("/")} failed`;
  getLogger().error(where, error);
}
