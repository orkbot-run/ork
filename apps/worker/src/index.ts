// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache-2.0 worker composition is preserved. Shared resource wiring is an Ork addition.
// Ork deferred messaging SDK loading is PolyForm-covered.
// Ork adds optional durable messaging progress admission.

import { hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { JobPublisher, JobWorkerHost } from "@orkbot/adapter-kit";
import {
  ComposioConnector,
  IntegrationProviderSettings,
  unwrapEnvFromKeyManager,
} from "@orkbot/adapters";
import { InstallationClient } from "@orkbot/auth/installation-client";
import { FilePersonalRevocations } from "@orkbot/auth/personal-revocations";
import { WorkspaceAuthority } from "@orkbot/auth/workspace-authority";
import { startWorkspaceAuthority } from "@orkbot/auth/workspace-authority-service";
import { phoneCallSettings } from "@orkbot/core";
import { loadRootEnv } from "@orkbot/core/node/load-root-env";
import { stopOnShutdownSignals } from "@orkbot/core/node/shutdown-signals";
import { startWorkerHealth, watchEventLoopStalls } from "./health.js";
import { createWorkerSecretStore } from "./secret-store.js";
import {
  createWorkerShutdown,
  DEFAULT_RUN_DRAIN_MS,
  WORKER_SHUTDOWN_IO_MS,
  waitForWorkerShutdownIo,
} from "./shutdown.js";

loadRootEnv();
await unwrapEnvFromKeyManager();

import {
  apnsVoipConfig,
  auditLogConfig,
  ChatSdkMessagingSurface,
  contentKeyProviderFromEnv,
  createApnsVoipProvider,
  createAuditLogReconciler,
  createBackgroundJobHandlers,
  createCloudAgentConnection,
  createConnectorStack,
  createDeadJobPruner,
  createIdleComputerSweeper,
  createJobReconciler,
  createMeetingConnection,
  createMessagingContextLoader,
  createModelCreditReconciler,
  createPaymentWalletProvider,
  createPostgresReconciliationLeadership,
  createProductAnalytics,
  createReservedGraphileJobWorkerHost,
  createRoutineRetryNoticeReconciler,
  createRunExecutor,
  createRunResources,
  createRunSecretWriter,
  createStrategicInitiativeReconciler,
  createTicketChangeNotifier,
  createWebProvider,
  databaseCapacityBackoffMs,
  deploymentModelUsageLookup,
  ExpoPushProvider,
  GraphileJobPublisher,
  homeStorageSweeper,
  InMemoryJobQueue,
  InstalledConnectorProvider,
  installedMessaging,
  isComposioEnabled,
  isMessagingSurfaceEnabled,
  isPipedreamEnabled,
  MailMcpConnector,
  ManagedIntegrationConnector,
  McpConnector,
  McpOAuthBroker,
  mcpDiscoveryLimitsFromEnv,
  mcpStdioOptionsFromEnv,
  messagingEnvFromProcess,
  messagingPlatformsFromEnv,
  PipedreamConnector,
  PostgresRealtimeFanout,
  PrismaPushTokenStore,
  pipedreamConfigFromEnv,
  RunJobPublisher,
  RunStarter,
  RunWorkerHost,
  reconcileCloudAgents,
  reconcileComputerOrphans,
  reconcileComputerUpdates,
  reconcileMediaVideos,
  reconcileMeetings,
  reconcilePurchases,
  resolveDeploymentModel,
  resolvePiSessionRoot,
  resolveSandboxProvider,
  ServerAICatalog,
  ServerAIModels,
  sandboxProviderOptionsFromEnv,
  shutdownPiTelemetry,
  UserDevices,
  userDeviceForwardSecret,
  withRunWorker,
  withSecretPersistence,
} from "@orkbot/adapters";
import { resolveEncryptionKey, resolveSupervisorToken, uploadSizeFromEnv } from "@orkbot/core";
import {
  createBoardEvents,
  createDb,
  createSecurityEventPruner,
  createThreadEvents,
  describeRowSecurity,
  installAuditEventStore,
  installSecurityEventStore,
  isPoolCheckoutTimeout,
  isTooManyDatabaseConnections,
  parsePositiveInteger,
  pushSessionExpiresAt,
  rowSecurityWarning,
  runAsSystem,
  securityEventRetentionDays,
  verifyContentKeys,
} from "@orkbot/db";
import { SERVICE_NAMES } from "@orkbot/logging";
import { createRootLogger } from "@orkbot/logging/axiom";

const logger = await createRootLogger(SERVICE_NAMES.worker);

async function main() {
  const discoveryLimits = mcpDiscoveryLimitsFromEnv(process.env);
  const stopStallWatch = watchEventLoopStalls();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const poolMax = parsePositiveInteger(process.env.DB_POOL_MAX, 8);
  // Three queue listeners and reconciliation leadership hold connections. Leave
  // room for job queries and transactions instead of starting a stalled worker.
  if (process.env.WAKEUP_DRIVER !== "memory" && poolMax < 6)
    throw new Error("DB_POOL_MAX must be at least 6 for the Graphile worker");
  // Prisma, queue publishing, the three queue listeners and reconciliation
  // leadership share one bounded pool rather than opening a pool per component.
  // A larger max competes for Postgres max_connections (53300).
  const created = createDb(databaseUrl, {
    poolMax,
    applicationName: "orkbot-worker",
    queryTimeoutMs: 5_000,
    keyProvider: contentKeyProviderFromEnv(),
  });
  const { pool } = created;
  let { prisma } = created;
  const rowSecurity = rowSecurityWarning(await describeRowSecurity(prisma));
  if (rowSecurity) logger.warn(rowSecurity);
  const realtime = new PostgresRealtimeFanout({
    connectionString: process.env.REALTIME_DATABASE_URL ?? databaseUrl,
    publisher: pool,
  });
  const secrets = await createWorkerSecretStore(process.env, realtime);
  if (secrets.describe().capabilities.degraded)
    logger.warn("Secret storage degraded; encrypted credentials remain available");
  prisma = withSecretPersistence(prisma, secrets);
  installSecurityEventStore(prisma);
  installAuditEventStore(prisma);
  const accountsIssuer = process.env.ACCOUNTS_ISSUER ?? "https://api.ork.run";
  if (process.env.NODE_ENV === "production" && accountsIssuer !== "https://api.ork.run")
    throw new Error("Unsupported production Accounts issuer");
  const installation =
    process.env.AUTH_ACCOUNTS_ENABLED === "true"
      ? new InstallationClient(prisma, {
          issuer: accountsIssuer,
          encryptionKey: resolveEncryptionKey(process.env),
        })
      : undefined;
  const workspaceAuthority = installation
    ? new WorkspaceAuthority(
        prisma,
        installation,
        accountsIssuer,
        realtime,
        new FilePersonalRevocations(
          join(process.env.DATA_DIR ?? "./data", "identity", "personal-revocations"),
        ),
      )
    : undefined;
  const hostAccessAllowed = installation
    ? async () => !(await installation.registered())
    : undefined;
  const stopWorkspaceAuthority =
    installation && workspaceAuthority
      ? startWorkspaceAuthority(
          installation,
          workspaceAuthority,
          (error) => logger.error("Workspace authority synchronization failed", error),
          realtime,
        )
      : undefined;
  const serverAI = workspaceAuthority
    ? new ServerAICatalog({
        prisma,
        secrets,
        realtime,
        principal: async () => null,
        authorizeWork: (actor) =>
          workspaceAuthority.work(actor.spaceId, actor.userId, actor.membershipVersion),
      })
    : undefined;
  const serverAIModels = serverAI
    ? new ServerAIModels({
        prisma,
        secrets,
        catalog: serverAI,
        allowPrivateEndpoint: process.env.MCP_ALLOW_PRIVATE_ENDPOINT === "true",
      })
    : undefined;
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
  const ticketBoardEnabled = process.env.TICKET_BOARD_ENABLED === "true";
  const boardEvents = createBoardEvents(realtime);
  const dataDir = process.env.DATA_DIR ?? "./data";
  // Same resolver the API uses, so both processes agree on provider, model and key.
  const { key: deploymentModelKey, configured: deploymentModelConfigured } =
    resolveDeploymentModel();
  const sandboxProvider = resolveSandboxProvider(process.env);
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
    dataDir,
    runtimeKind: process.env.AGENT_RUNTIME ?? "pi",
    sessionRoot: resolvePiSessionRoot(dataDir),
    sandboxKind: sandboxProvider,
    sandboxOptions: {
      ...sandboxProviderOptionsFromEnv(process.env),
      hostAccessAllowed,
      supervisorUrl: process.env.SANDBOX_SUPERVISOR_URL ?? "http://127.0.0.1:7091",
      supervisorToken:
        sandboxProvider === "docker" ? resolveSupervisorToken(process.env) : undefined,
    },
  });
  const allowPrivateEndpoint = process.env.MCP_ALLOW_PRIVATE_ENDPOINT === "true";
  const mcpOAuth = new McpOAuthBroker(prisma, secrets, {}, allowPrivateEndpoint);
  const mcpStdio = {
    stdioEnabled: process.env.MCP_STDIO_ENABLED === "true" && !installation,
    allowedCommands: (process.env.MCP_STDIO_ALLOWED_COMMANDS ?? "")
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean),
  };
  const mcp = new McpConnector(
    prisma,
    secrets,
    {
      ...mcpStdio,
      ...mcpStdioOptionsFromEnv(process.env),
      discoveryLimits,
      events,
      allowPrivateEndpoint,
    },
    mcpOAuth,
  );
  const pipedreamConfig = pipedreamConfigFromEnv({
    pipedreamClientId: process.env.PIPEDREAM_CLIENT_ID,
    pipedreamClientSecret: process.env.PIPEDREAM_CLIENT_SECRET,
    pipedreamProjectId: process.env.PIPEDREAM_PROJECT_ID,
    pipedreamEnvironment: process.env.PIPEDREAM_ENVIRONMENT,
    encryptionKey: resolveEncryptionKey(process.env),
  });
  const pipedream = isPipedreamEnabled(pipedreamConfig)
    ? new PipedreamConnector(pipedreamConfig, { discoveryLimits })
    : undefined;
  // Never poll inbound here: Telegram allows a single getUpdates consumer,
  // and that is the API process, which owns the inbound sink.
  const messagingPlatforms = await messagingPlatformsFromEnv({
    ...messagingEnvFromProcess(process.env),
    ...(process.env.SLACK_CLIENT_ID ? { slackBotToken: undefined } : {}),
  });
  const legacyMessaging = isMessagingSurfaceEnabled(messagingPlatforms, {
    deploymentModelConfigured,
    openSignup: process.env.MESSAGING_OPEN_SIGNUP === "true",
  })
    ? new ChatSdkMessagingSurface(messagingPlatforms)
    : undefined;
  const integrationSettings = new IntegrationProviderSettings(
    prisma,
    secrets,
    resolveEncryptionKey(process.env),
    {
      composio: isComposioEnabled(process.env.COMPOSIO_API_KEY)
        ? new ComposioConnector({ apiKey: process.env.COMPOSIO_API_KEY })
        : undefined,
      pipedream,
    },
  );
  const installedConnectors = new InstalledConnectorProvider(
    prisma,
    secrets,
    { discoveryLimits },
    allowPrivateEndpoint,
  );
  const stack = createConnectorStack(undefined, [
    installedConnectors,
    ...integrationSettings.providers(),
    mcp,
    new MailMcpConnector(prisma, secrets, { allowPrivateEndpoint }),
    ...(installation ? [new ManagedIntegrationConnector(prisma, installation)] : []),
  ]);
  integrationSettings.warmDirectories();
  void home.removeStaleStaging().catch((error) => logger.error("home staging cleanup", error));
  const shutdown = new AbortController();
  const runAdmission = process.env.RUN_DRAIN_ENABLED === "true" ? new AbortController() : undefined;
  const runDrainMs = runAdmission
    ? parsePositiveInteger(process.env.RUN_DRAIN_MS, DEFAULT_RUN_DRAIN_MS)
    : undefined;
  const inMemoryJobs =
    process.env.WAKEUP_DRIVER === "memory"
      ? new InMemoryJobQueue({ stopExistingOnly: Boolean(runAdmission) })
      : undefined;
  const runs = new RunStarter(realtime, { signal: runAdmission?.signal ?? shutdown.signal });
  const jobs: JobPublisher =
    inMemoryJobs ?? new RunJobPublisher(prisma, new GraphileJobPublisher(pool, prisma), runs);
  const { messaging } = installedMessaging(
    prisma,
    secrets,
    {
      slackClientId: process.env.SLACK_CLIENT_ID,
      slackClientSecret: process.env.SLACK_CLIENT_SECRET,
      slackSigningSecret: process.env.SLACK_SIGNING_SECRET,
      apiUrl: process.env.API_URL,
    },
    legacyMessaging,
    jobs,
  );
  const ticketChanges = createTicketChangeNotifier({
    boardEvents,
    jobs,
    prisma,
    ticketBoardEnabled,
  });
  // One provider instance so emulator launches and polls share the same Map.
  const cloudAgent = createCloudAgentConnection();
  const meetings = createMeetingConnection();
  const paymentWallet = await createPaymentWalletProvider();
  const maxUploadSizeBytes = uploadSizeFromEnv(process.env);
  // Shared with the reconciler so a stuck wait uses the same push path as a finish notice.
  const pushTokens = new PrismaPushTokenStore(prisma, resolveEncryptionKey(process.env));
  const notifications = new ExpoPushProvider(pushTokens, {
    sessionExpiresAt: (sessionId) => pushSessionExpiresAt(prisma, sessionId),
    jobs,
    accessToken: process.env.EXPO_ACCESS_TOKEN,
    voip: await createApnsVoipProvider(apnsVoipConfig(process.env)),
  });
  const executor = createRunExecutor({
    serverAIModels,
    authorizeWork: workspaceAuthority ? (scope) => workspaceAuthority.execution(scope) : undefined,
    maxUploadSizeBytes,
    mediaGeneration,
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
      deploymentModelKey ?? "",
      process.env.COMPOSIO_API_KEY ?? "",
      process.env.CURSOR_API_KEY ?? "",
      process.env.TYPESAFE_API_KEY ?? "",
    ].filter(Boolean),
    secretStore: secrets,
    mcpAllowPrivateEndpoint: process.env.MCP_ALLOW_PRIVATE_ENDPOINT === "true",
    deploymentModelKey,
    deploymentModelConfigured,
    dataDir,
    notifications,
    jobs,
    events,
    onTicketChange: ticketChanges,
    ticketBoardEnabled,
    ...phoneCallSettings(process.env),
    messaging: messaging ? createMessagingContextLoader(prisma, { messaging, jobs }) : undefined,
    web: createWebProvider(),
    cloudAgent,
    meetings,
    // Device sockets live in an API process; the worker forwards to whichever one holds it.
    userDevices:
      process.env.USER_DEVICES_ENABLED === "false"
        ? undefined
        : new UserDevices({
            prisma,
            forwardSecret: userDeviceForwardSecret(resolveEncryptionKey(process.env)),
            allowHostAccess: hostAccessAllowed,
          }),
    paymentWallet,
    shutdownSignal: shutdown.signal,
    runAdmissionSignal: runAdmission?.signal,
  });

  const jobHost: JobWorkerHost =
    inMemoryJobs ??
    withRunWorker(
      new RunWorkerHost(prisma, realtime, runs, {
        pool,
        shutdownIoTimeoutMs: runAdmission ? WORKER_SHUTDOWN_IO_MS : undefined,
      }),
      createReservedGraphileJobWorkerHost(pool, {
        concurrency: parsePositiveInteger(process.env.GRAPHILE_WORKER_CONCURRENCY, 4),
        idleStopTimeoutMs: runAdmission ? WORKER_SHUTDOWN_IO_MS : undefined,
      }),
      { abandonStartupOnStop: Boolean(runAdmission) },
    );

  const jobHandlers = createBackgroundJobHandlers({
    executor,
    prisma,
    sandbox,
    home,
    artifacts,
    jobs,
    events,
    // Deploys run the old and new worker side by side, and every container runs node as the same pid.
    workerId: `${hostname()}:${process.pid}`,
    runtime,
    secretStore: secrets,
    memoryProviders,
    deploymentModelKey,
    deploymentModelConfigured,
    messaging,
    cloudAgent,
    meetings,
    paymentWallet,
    notifications,
    mediaGeneration,
    maxUploadSizeBytes,
  });
  const reconciler = createJobReconciler(
    {
      prisma,
      jobs,
      events,
      notifications,
      leadership: createPostgresReconciliationLeadership(pool),
      reconcileModelCredits: createModelCreditReconciler({
        prisma,
        lookup: deploymentModelUsageLookup(),
      }),
      reconcileStrategicInitiatives: createStrategicInitiativeReconciler({ prisma, jobs }),
      reconcileCloudAgents: () => reconcileCloudAgents({ prisma, jobs, cloudAgent }),
      reconcileMeetings: () => reconcileMeetings({ prisma, jobs, meetings }),
      reconcilePurchases: () => reconcilePurchases({ prisma, jobs, paymentWallet }),
      reconcileMediaVideos: () => reconcileMediaVideos({ prisma, jobs, mediaGeneration }),
      reconcileComputerUpdates: () => reconcileComputerUpdates({ prisma, jobs }),
      reconcileComputerOrphans: () => reconcileComputerOrphans({ prisma, sandbox }),
      reconcileRoutineRetryNotices: inMemoryJobs
        ? undefined
        : createRoutineRetryNoticeReconciler(pool, (runId) =>
            executor.notifyRoutineRetryAttemptsExhausted(runId),
          ),
      reconcileSecurityEventRetention: createSecurityEventPruner(
        prisma,
        securityEventRetentionDays(),
      ),
      reconcileAuditLog: createAuditLogReconciler(prisma, auditLogConfig()),
      reconcileHomeStorage: homeStorageSweeper(home),
      reconcileIdleComputers: createIdleComputerSweeper({ prisma, jobs }),
      reconcileDeadJobs: inMemoryJobs ? undefined : createDeadJobPruner(pool),
    },
    { stopPendingPass: Boolean(runAdmission) },
  );
  let stopHealth: (() => Promise<void>) | undefined;
  let stopping = false;
  const shutdownTimedOut = (step: string) =>
    logger.warn("worker.shutdown_io_timed_out", {
      "shutdown.step": step,
    });
  const stop = createWorkerShutdown({
    shutdown,
    runDrainMs,
    onRunDrainTimeout: () =>
      logger.warn("worker.run_drain_timed_out", {
        "runs.active": runs.activeRuns,
        "run.drain_ms": runDrainMs,
      }),
    async stopWork() {
      stopping = true;
      if (!runAdmission) {
        await stopWorkspaceAuthority?.();
        serverAI?.dispose();
        stopStallWatch();
        await stopHealth?.();
        await reconciler.stop();
        await jobHost.stop();
        return;
      }
      runAdmission.abort();
      stopStallWatch();
      // Close both admission paths before waiting on readiness or reconciliation I/O.
      const stoppedJobs = jobHost.stop();
      const stoppedServices = waitForWorkerShutdownIo(
        Promise.all([stopHealth?.(), reconciler.stop()]),
        () => shutdownTimedOut("health_and_reconciliation"),
      );
      const results = await Promise.allSettled([stoppedJobs, stoppedServices]);
      const failed = results.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
    },
    async closeResources() {
      let step = "providers";
      const close = async () => {
        // The workspace authority can revoke an in-flight turn. Keep it alive during drain.
        if (runAdmission) {
          await stopWorkspaceAuthority?.();
          serverAI?.dispose();
        }
        await jobs.close();
        await secrets.close();
        await realtime.close();
        await mcp.close();
        await installedConnectors.close();
        step = "postgres_pool";
        await prisma.$disconnect().catch(() => undefined);
        await pool.end().catch(() => undefined);
      };
      if (runAdmission) await waitForWorkerShutdownIo(close(), () => shutdownTimedOut(step));
      else await close();
    },
    async flush() {
      const flush = async () => {
        await analytics?.flush();
        await shutdownPiTelemetry();
        await logger.flush({ timeoutMs: 2_000 });
      };
      if (runAdmission) await waitForWorkerShutdownIo(flush(), () => shutdownTimedOut("telemetry"));
      else await flush();
    },
  });
  // Exit rather than wait on a hung job that was handed back, which another worker now retries.
  // process.exitCode keeps a crash that arrives while draining from exiting as a clean stop.
  stopOnShutdownSignals(() =>
    stop(true).then(
      () => process.exit(),
      async (error) => {
        logger.error("worker shutdown failed", error);
        await logger.flush({ timeoutMs: 2_000 });
        process.exit(1);
      },
    ),
  );
  // graphile-worker fires completeJob()/failJobs() without awaiting them. When
  // pool.connect() then hits Postgres 53300 or a saturated pool's checkout timeout,
  // that rejection is unhandled. Exiting on 53300 is a crash loop: Docker restarts
  // the process before Postgres has reaped the old backends. Exiting on a checkout
  // timeout aborts every active run over one transient stall. Stay up on those
  // rejections only — do not resume after uncaughtException (Node leaves the
  // process in an undefined state).
  process.on("uncaughtException", (error) => {
    logger.error("uncaughtException", error);
    process.exitCode = 1;
    void stop().finally(() => process.exit(1));
  });
  process.on("unhandledRejection", (reason) => {
    logger.error("unhandledRejection", reason);
    if (isTooManyDatabaseConnections(reason) || isPoolCheckoutTimeout(reason)) return;
    process.exitCode = 1;
    void stop().finally(() => process.exit(1));
  });

  // Direct runs may already be active while the scheduler waits for capacity.
  // Keep retrying without exiting; the handlers above drain them on shutdown.
  for (let attempt = 0; !stopping; attempt += 1) {
    try {
      await jobHost.start(jobHandlers);
      break;
    } catch (error) {
      if (stopping) return;
      if (!isTooManyDatabaseConnections(error)) {
        await stop();
        throw error;
      }
      logger.error("worker job host start waiting on database capacity", error);
      await sleep(databaseCapacityBackoffMs(attempt), undefined, {
        signal: runAdmission?.signal ?? shutdown.signal,
      }).catch(() => undefined);
    }
  }
  if (stopping) return;
  reconciler.start();
  stopHealth = startWorkerHealth(reconciler.lastCompletedAt);

  logger.info("worker ready", { degraded: secrets.describe().capabilities.degraded ?? false });
}

// The worker only does cross-tenant work: job dispatch, reconcilers, leadership and
// realtime, all keyed by ids rather than a signed-in user. This is its one
// row-level security bypass; jobs re-enter it explicitly (see wakeup.ts).
runAsSystem("worker process", main).catch(async (error) => {
  logger.error("worker startup failed", error);
  await logger.flush({ timeoutMs: 2_000 });
  // jobHost.start retries 53300 without bound above, so a saturated Postgres at
  // that step does not reach here. Other startup failures still exit.
  process.exit(1);
});
