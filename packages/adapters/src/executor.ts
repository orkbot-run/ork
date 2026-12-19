// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Modified by Ork contributors for coordinated OAuth refreshes, Space work admission and producer lifetimes. See LICENSE.md.
// Modified by Ork contributors for startup account refusal handling; see LICENSE.md.
// Ork measures per-attempt setup latency and loads skill bodies only on selection.

import type { AgentRunRequest, ComputerRef, SemanticMemoryProvider } from "@orkbot/adapter-kit";
import {
  DEFAULT_CONTEXT_STRATEGY,
  isModelCredentialRejected,
  runContinueJob,
  SandboxAccountError,
  SandboxUnavailableError,
  SandboxUnresponsiveError,
} from "@orkbot/adapter-kit";
import type { MessageBlock, ModelRoleChoice, RunStatus } from "@orkbot/contracts";
import {
  disabledBuiltinToolSet,
  LEGACY_ROUTINE_CHECKLIST_EVENT_TYPE,
  ROUTINE_CHECKLIST_EVENT_TYPE,
  ROUTINE_CHECKLIST_META_KIND,
  routineChecklistFromEvent,
  ThinkingLevelSchema,
} from "@orkbot/contracts";
import {
  assertTransition,
  botMessageAllowsSilence,
  expandSkillReferencesInPrompt,
  formatSkillRunPrompt,
  formatSkillsCatalogInstruction,
  isBackgroundRunTrigger,
  isCallClientNonce,
  isMessagingChannelRun,
  isOwnerStartedRun,
  isTerminal,
  MISSING_MODEL_RUN_ERROR,
  MODEL_ACCESS_REQUIRED_RUN_ERROR,
  messageReasoningThinkingLevel,
  messagingChannelId,
  messagingChannelPrivacyBlock,
  messagingDmSurfaceNote,
  nextFence,
  nonOwnerChatPrivacyBlock,
  parseMessageReasoningPreset,
  projectRunRoutineName,
  promptInvokesSkill,
  redactSecrets,
  renderBotDirectory,
  userRunError,
  userTurnMessageForRun,
} from "@orkbot/core";
import type { ThreadEvents } from "@orkbot/db";
import {
  availableInSpace,
  declareRunReaderVersion,
  effectiveMemoryScope,
  isDatabaseUnavailable,
  isPartialReplyClientNonce,
  isSharedSpace,
  isTooManyDatabaseConnections,
  loadRunHistoryMessages,
  loadRunTurnCheckpoint,
  lockSpaceForWork,
  parseComputerMode,
  RunHistoryWriteError,
  readRunTimingFields,
  recordUsage,
  runAsSystem,
  settleReleasedTakeoverCards,
  spaceHasModelAccess,
  teamChatRunFromOwner,
} from "@orkbot/db";
import { enrichLogContext, getLogger } from "@orkbot/logging";
import { sanitizedError } from "@orkbot/logging/monitoring";
import { formatAgentEnvironmentInstruction } from "./agent-environment.js";
import { createApprovedEffectReplayQueue } from "./approval-effect.js";
import { PARTIAL_REPLY_NOTE } from "./automated-messages.js";
import { delegatedFilesInstruction, loadDelegatedFileSource } from "./bot-message-files.js";
import {
  isNonInteractiveBotMessageChain,
  loadBotMessageContext,
  peerRunHistory,
} from "./bot-messages.js";
import {
  commandCredentialRedactions,
  loadBotCommandEnvironment,
  loadLoginPasswordRedactions,
  loadRunCodeRedactions,
  loadRunLoginRedactions,
} from "./bot-secrets.js";
import { createBrowserProvider } from "./browser-provider-factory.js";
import { partitionTools } from "./builtin-tool-bridge.js";
import { agentConnectionTools, builtinAgentTools } from "./builtin-tools.js";
import { cloudAgentsEnabled } from "./cloud-agent-factory.js";
import { mergeConnectedPlugins, needsLivePluginSync } from "./composio-connector.js";
import { diskNoteInstruction, recordComputerDisk } from "./computer-disk.js";
import { scheduleComputerSleep } from "./computer-idle.js";
import type { ComputerExecutionLease } from "./computer-lifecycle.js";
import {
  acquireComputerExecutionLease,
  acquireDedicatedScreenLeaseFence,
  ComputerBusyError,
  provisionComputer,
  releaseComputerExecutionLease,
  renewComputerExecutionLease,
  screenLeaseIdForRun,
} from "./computer-lifecycle.js";
import {
  computerCheckpointResolver,
  isLostPinnedModel,
  PINNED_COMPUTER_MODEL_LOST_RUN_ERROR,
  resolveComputerRunModel,
} from "./computer-model-settings.js";
import { teamBotWorkspaceDirectory } from "./computer-support.js";
import { checkpointRunComputerWorkspace } from "./computer-workspace.js";
import {
  connectedContext,
  loadLivePluginSlugs,
  persistLivePluginConnections,
  selectRunConnections,
} from "./connection-context.js";
import { formatChatLanguageInstruction, formatCurrentTimeInstruction } from "./current-time.js";
import { resolveDeploymentModel } from "./deployment-model.js";
import type { ExecutorDeps } from "./executor-deps.js";
import type { FleetRun } from "./fleet-tools.js";
import { loadBotGroupDirectory, loadGroupContext } from "./group-handoff.js";
import {
  formatCompactedSummary,
  formatRecalledMemory,
  historyWindowSize,
  LEGACY_HISTORY_WINDOW_SIZE,
  MAX_RECALLED_MEMORIES,
  selectCompactedHistory,
} from "./history-compaction.js";
import {
  historySpeaker,
  loadThreadSpeakers,
  neutralizeSpeakerLabels,
  USER_SPEAKER,
} from "./history-speakers.js";
import { createMediaGenerationProvider } from "./media-generation-factory.js";
import { meetingAvailability } from "./meeting-service.js";
import { loadAgentMemoryContext } from "./memory-context.js";
import { HostedModelCreditsRequiredError } from "./model-credit-observer.js";
import {
  effectiveModelRole,
  resolveMemberMainModel,
  selectConfiguredModel,
} from "./model-roles.js";
import {
  findConnectedModelCredential,
  PINNED_PROVIDER_NOT_CONNECTED,
  pinnedModelCredentialError,
  runModelChoice,
} from "./model-selection.js";
import { modelAcceptsImageInput } from "./model-vision.js";
import { usesNativeShell } from "./native-shell.js";
import { paymentWalletConnected } from "./payment-wallets.js";
import { isRetiredModelCredentialError } from "./pi-oauth.js";
import { restoreComputerModels } from "./pi-runtime-computer-mode.js";
import { loadPurchaseRedactions } from "./purchase-service.js";
import { loadReplyContext, messageToAgentHistoryText } from "./reply-context.js";
import { backOffRoutineAfterAccountError } from "./routine-backoff.js";
import { redactRoutineChecklist } from "./routine-checklist.js";
import {
  isScheduledRoutineRun,
  liveScheduledRoutine,
  lockRunConversation,
  mayClaimScheduledRoutine,
} from "./routine-conversation.js";
import { lateRoutineRunDueAt, lateRoutineRunInstruction } from "./routine-lateness.js";
import { lazyRunComputer } from "./run-computer.js";
import type {
  RunComputerUseState,
  RunContext,
  RunLeaseState,
  RunningHelper,
  RunState,
} from "./run-context.js";
import { restoreTurnCheckpointEffects, settleRunningHelpers } from "./run-context.js";
import {
  recoverRunFromDatabaseOutage,
  recoverRunSetupFromDatabaseOutage,
} from "./run-database-recovery.js";
import { APPROVED_EFFECT_REPLAY_ORDER, buildApprovalContinuation } from "./run-effects.js";
import {
  BOT_DIRECTORY_LIMIT,
  connectedIntegrationsLine,
  currentTurnMemoryBlock,
  dockerComputerToolInstruction,
  persistentComputerInstruction,
  runIdentityInstruction,
  threadContextForRun,
  userTurnInstructions,
  voiceCallInstruction,
} from "./run-instructions.js";
import {
  computerRetryDelay,
  createRunWorkspaceCheckpoint,
  failRunBeforeTurn,
  mayOpenModelStream,
  providerOutageRetryDelay,
  RUN_SETUP_FAILURE_LIMIT,
  renewRunLease,
  requeueComputerRun,
  requeueRunAfterShutdown,
  setupFailureStreak,
  startNextWaitingRun,
  writeComputerRunRequeue,
} from "./run-lifecycle.js";
import { withRunLease } from "./run-messages.js";
import {
  isTerminalModelSetupError,
  modelCreditBillingEnabled,
  resolveConnectedModelKey,
  resolveConnectedRunModel,
  resolvedModelRunFields,
  resolveModelKey,
  resolveRunModel,
  runtimeFallbackModel,
} from "./run-model.js";
import { createReplyState } from "./run-progress.js";
import {
  DELEGATED_EMPTY_NOTICE,
  GROUP_UNADDRESSED_REPLY_GUIDANCE,
  runAllowsSilentEmpty,
  runReplyGuidance,
} from "./run-replies.js";
import {
  notifyRoutineRetryAttemptsExhausted,
  retryRoutineRun,
  wakeRoutine,
} from "./run-routines.js";
import {
  BUILTIN_AGENT_TOOL_NAMES,
  followUpsOffered,
  offeredFleetTools,
  selectBuiltinToolsForRun,
} from "./run-tool-selection.js";
import { applyTool } from "./run-tools.js";
import { historyMyChatsAllowed } from "./run-tools-memory.js";
import type { UserComputerState } from "./run-tools-user-computer.js";
import { USER_COMPUTER_SHELL_TOOL, userComputerOwner } from "./run-tools-user-computer.js";
import { createRunTrustLoaders } from "./run-trust.js";
import { completeRun, consumeRunEvents, failRun, handoffEndedTurn } from "./run-turn.js";
import {
  claimRunSteering,
  loadCurrentTurnImages,
  missingTurnImagesInstruction,
  RECENT_TURN_IMAGE_TURNS,
  withRecentTurnImages,
} from "./run-turn-images.js";
import { loadAgentScratchpadContext } from "./scratchpad-context.js";
import { inferScript } from "./scripted-runtime.js";
import {
  builtinAgentSkillCatalog,
  listAgentSkillCatalog,
  loadReferencedAgentSkills,
} from "./skill-tools.js";
import {
  filterStrategicInitiativeTools,
  isStrategicInitiativeRun,
} from "./strategic-initiative.js";
import {
  continueRunClaimFence,
  refreshTakeoverContinuePlan,
  takeoverCheckpointOf,
  takeoverContinuePlan,
} from "./takeover-resume.js";
import { TASK_CATALOG_GUIDANCE } from "./task-catalog.js";
import { parsePlaybook } from "./teaching-session.js";
import {
  createEarlierFileQueue,
  currentTurnFilesInstruction,
  listCurrentTurnFiles,
  listRecentThreadFiles,
  materializeCurrentTurnFiles,
  materializeEarlierFiles,
  materializeRecentThreadFiles,
  recentThreadFilesInstruction,
} from "./thread-artifacts.js";
import { loadAgentTicketContext } from "./ticket-context.js";
import { appendToolCompletionAudit } from "./tool-completion-audit.js";
import { toolResultFingerprint } from "./tool-loop.js";
import { restoreTurnCheckpoint } from "./turn-checkpoint.js";
import { userDeviceScreenAvailable } from "./user-device-capabilities.js";
import { createWebProvider } from "./web-provider-factory.js";
import { findWorkspaceModelPolicy, resolveWorkspaceModel } from "./workspace-model-policy.js";
import { retireWorkspaceRun } from "./workspace-run-retirement.js";

/** Same reach as the MCP connector: usable servers assigned to the bot or shared with every bot. */
async function verbatimMcpServersForRun(
  prisma: ExecutorDeps["prisma"],
  scope: { botId: string; spaceId: string; userId: string; sharedWorkspace?: boolean },
) {
  if (!prisma.mcpServer?.findMany) return undefined;
  const servers = await prisma.mcpServer.findMany({
    where: {
      verbatimResults: true,
      enabled: true,
      ...availableInSpace(scope),
      AND: [{ OR: [{ allBots: true }, { assignments: { some: { botId: scope.botId } } }] }],
    },
    select: { id: true, slug: true },
  });
  if (!servers?.length) return undefined;
  return { ids: servers.map((server) => server.id), slugs: servers.map((server) => server.slug) };
}

class WorkspaceExecutionDeniedError extends Error {
  constructor() {
    super("Workspace access expired or was revoked.");
  }
}

export function createRunExecutor(executorDeps: ExecutorDeps) {
  const contextStrategy = executorDeps.contextStrategy ?? DEFAULT_CONTEXT_STRATEGY;
  const web = executorDeps.web ?? createWebProvider();
  const mediaGeneration = executorDeps.mediaGeneration ?? createMediaGenerationProvider();
  const browser =
    executorDeps.browser ?? createBrowserProvider(undefined, { sandbox: executorDeps.sandbox });
  const cloudAgent = executorDeps.cloudAgent;
  const resolveConnectedModel = resolveConnectedRunModel.bind(undefined, executorDeps);

  // Run-scoped connector state (installed MCP sessions) outlives one attempt
  // but not its run, so the session side owns the lifetime: the connector ends
  // it when this worker observes the run's end, and bounds the rest itself.
  const endRunConnectorState = (runId: string) => executorDeps.connector?.endRun?.(runId);
  // Every terminal outcome funnels through finalizeRun — completion, failure,
  // the tool-loop stop and pre-turn failures — but only the attempt that still
  // owns the run finalizes it. A fenced-out attempt must not end the run's
  // state while a newer attempt of this run still needs it; whether it may end
  // it depends on the run row, not on this attempt. A rejected finalizeRun left
  // the run unfinished, so its state survives the retry.
  const events: ThreadEvents = {
    ...executorDeps.events,
    finalizeRun: async (input) => {
      const result = await executorDeps.events.finalizeRun(input);
      if (result || (await runEndedForThisWorker(executorDeps.prisma, input))) {
        endRunConnectorState(input.runId);
      }
      return result;
    },
  };
  const baseDeps: ExecutorDeps = { ...executorDeps, events };
  const executor = {
    resolveConnectedModel,
    contextStrategy,
    resolveModel: resolveRunModel.bind(undefined, baseDeps),
    wakeRoutine: wakeRoutine.bind(undefined, baseDeps),
    notifyRoutineRetryAttemptsExhausted: notifyRoutineRetryAttemptsExhausted.bind(
      undefined,
      baseDeps,
    ),
    retryRoutineRun: retryRoutineRun.bind(undefined, baseDeps),

    async continueRun(
      runId: string,
      workerId: string,
      onRunStarted: (() => void) | undefined,
      recovery: { runId: string; workerId: string; fence: number | undefined; deadline: number },
    ) {
      let deps = baseDeps;
      // A stopping process must not claim work it cannot finish. The row stays
      // queued or expired for a worker that is still running.
      if (deps.shutdownSignal?.aborted || deps.runAdmissionSignal?.aborted) return;
      const persistedRun = await deps.prisma.run.findUnique({
        where: { id: runId },
        include: { thread: { select: { parentThreadId: true } } },
      });
      if (!persistedRun) return;
      if (deps.runAdmissionSignal?.aborted) return;
      // Existing readers know and hide the ticket trigger. A parent relation, created only by
      // helper admission, distinguishes this run for the new reader.
      const run =
        persistedRun.trigger === "tickets" && persistedRun.thread?.parentThreadId
          ? { ...persistedRun, trigger: "background_helper" }
          : persistedRun;
      // Logs and security events raised by this run's tools name its account and space.
      enrichLogContext({
        "run.id": runId,
        "bot.id": run.botId,
        "thread.id": run.threadId,
        "space.id": run.spaceId,
        ...(run.userId ? { "user.id": run.userId } : {}),
      });
      if (isTerminal(run.status as RunStatus)) {
        // Finalized elsewhere (cancelled while waiting, another worker): this
        // worker's run-scoped state for it may end now; until a next touch, the
        // connector's own idle bound holds it.
        endRunConnectorState(runId);
        return;
      }
      let { resumeCheckpoint, heldForTakeover, takeoverResume } = takeoverContinuePlan(run);

      const fence = nextFence(run.leaseFence);
      const now = new Date();
      const scheduledRoutine = isScheduledRoutineRun(run);
      const leased = await deps.prisma.$transaction(async (tx) => {
        // Keep the accepted run unchanged while deletion is pending. A thrown guard leaves
        // both the durable run and its retryable job available if deletion is cancelled.
        await lockSpaceForWork(tx, run.spaceId);
        await declareRunReaderVersion(tx);
        await lockRunConversation(tx, run);
        deps.runAdmissionSignal?.throwIfAborted();
        const claimTime = new Date();
        if (
          scheduledRoutine &&
          run.status === "queued" &&
          !(await mayClaimScheduledRoutine(tx, run, claimTime))
        ) {
          // The queued row remains runnable. Completion wakes it and reconciliation repairs
          // a missed wakeup without publishing a delayed job that could overwrite a fresh one.
          return { count: 0 };
        }
        recovery.fence = fence;
        const result = await tx.run.updateMany({
          where: {
            id: runId,
            ...continueRunClaimFence(run),
            leaseFence: run.leaseFence,
            ...(run.status === "queued" && !scheduledRoutine
              ? { thread: { runs: { none: liveScheduledRoutine(run.botId, claimTime) } } }
              : {}),
            AND: [{ OR: [{ wakeAt: null }, { wakeAt: { lte: claimTime } }] }],
            OR: [
              { status: { in: ["queued", "waiting_input", "waiting_takeover"] } },
              {
                status: { in: ["leased", "running"] },
                leaseExpiresAt: { lte: claimTime },
              },
            ],
          },
          data: {
            status: "leased",
            leaseOwner: workerId,
            leaseFence: fence,
            leaseExpiresAt: new Date(Date.now() + 5 * 60_000),
            error: null,
            checkpoint: null,
            wakeAt: null,
          },
        });
        // The update can wait for a row lock. Roll it back if draining began meanwhile.
        deps.runAdmissionSignal?.throwIfAborted();
        return result;
      });
      if (leased.count !== 1) return;

      const current = await deps.prisma.run.findUniqueOrThrow({
        where: { id: runId },
        include: {
          routine: {
            select: {
              id: true,
              name: true,
              userId: true,
              spaceId: true,
              botId: true,
              threadId: true,
            },
          },
        },
      });
      if (
        current.status === "queued" ||
        current.status === "leased" ||
        current.status === "waiting_input" ||
        current.status === "waiting_takeover"
      ) {
        assertTransition(current.status as RunStatus, "running");
      }
      const started = await deps.prisma.run.updateMany({
        where: {
          id: runId,
          status: "leased",
          leaseOwner: workerId,
          leaseFence: fence,
        },
        data: { status: "running" },
      });
      if (started.count !== 1) return;
      const leaseTarget = await deps.prisma.bot.findUniqueOrThrow({
        where: { id: run.botId },
        select: {
          computerId: true,
          computerSwitching: true,
          computer: { select: { scope: true } },
        },
      });
      if (!leaseTarget.computerId && run.trigger !== "background_helper")
        throw new Error("Bot has no computer");
      if (leaseTarget.computerSwitching && run.trigger !== "background_helper") {
        await requeueComputerRun(deps, runId, workerId, fence, resumeCheckpoint, heldForTakeover);
        return;
      }
      if (takeoverResume) {
        try {
          await settleReleasedTakeoverCards(
            deps.prisma,
            {
              spaceId: run.spaceId,
              threadId: run.threadId,
              botId: run.botId,
              runId,
              reason: takeoverResume.checkpoint,
              lease: { owner: workerId, fence },
            },
            (threadId, seq) => deps.events.notify(threadId, seq),
          );
        } catch (error) {
          // A newer claim owns the run and its takeover cards.
          if (error instanceof RunHistoryWriteError) return;
          throw error;
        }
      }
      let computerLease: ComputerExecutionLease | null = null;
      try {
        if (run.trigger !== "background_helper") {
          if (!leaseTarget.computerId) throw new Error("Bot has no computer");
          computerLease = await acquireComputerExecutionLease(deps.prisma, {
            computerId: leaseTarget.computerId,
            runId,
            botId: run.botId,
            workerId,
            runFence: fence,
          });
          if (!computerLease && leaseTarget.computer?.scope === "dedicated") {
            computerLease = await acquireDedicatedScreenLeaseFence(deps.prisma, {
              computerId: leaseTarget.computerId,
              runId,
              botId: run.botId,
              workerId,
              runFence: fence,
            });
          }
        }
      } catch (error) {
        if (!(error instanceof ComputerBusyError)) throw error;
        if (!leaseTarget.computerId) throw error;
        // Maintenance or suspension sends no release, so only a held lease waits for one.
        const heldByAnotherRun = await deps.prisma.computerExecutionLease.findFirst({
          where: {
            computerId: leaseTarget.computerId,
            botId: run.botId,
            runId: { not: runId },
            expiresAt: { gt: new Date() },
          },
          select: { id: true },
        });
        await requeueComputerRun(
          deps,
          runId,
          workerId,
          fence,
          resumeCheckpoint,
          heldForTakeover,
          Boolean(heldByAnotherRun),
        );
        return;
      }
      let attempt: { id: string };
      const setupStarted = performance.now();
      // Resumed attempts keep the first start, so lateness reflects when the run began.
      const executionStartedAt = current.startedAt ?? new Date();
      // Classified with the first start, so a retry, resume or later schedule edit keeps it.
      let firstLateSince: Date | undefined;
      if (!current.startedAt && run.trigger === "routine" && run.routineId && run.clientNonce) {
        try {
          const routine = await deps.prisma.routine.findUnique({
            where: { id: run.routineId },
            select: { crons: true, timezone: true },
          });
          if (routine) firstLateSince = lateRoutineRunDueAt(run, routine, executionStartedAt);
        } catch {
          // Lateness is optional context; a lookup failure must not prevent a run.
        }
      }
      try {
        // Acquiring the computer can requeue a busy run. Count that wait as queue
        // time, and only stamp execution once this attempt can use its computer.
        const executionStarted = await deps.prisma.run.updateMany({
          where: { id: runId, status: "running", leaseOwner: workerId, leaseFence: fence },
          data: { startedAt: executionStartedAt, lateSince: firstLateSince },
        });
        if (executionStarted.count !== 1) {
          await releaseComputerExecutionLease(deps.prisma, computerLease).catch(() => undefined);
          return;
        }
        getLogger().info("run.execution_started", {
          ...(await readRunTimingFields(deps.prisma, runId)),
        });
        attempt = await deps.prisma.attempt.create({
          data: { runId, fence, status: "running" },
        });
      } catch (error) {
        await releaseComputerExecutionLease(deps.prisma, computerLease).catch(() => undefined);
        throw error;
      }

      // A newer claim of this run now rejects this attempt's history writes.
      deps = withRunLease(deps, runId, { owner: workerId, fence });
      const lease: RunLeaseState = {
        valid: true,
        completed: false,
        lastCheckAt: 0,
        retainComputer: false,
        databaseDeadline: now.getTime() + 5 * 60_000 - 10_000,
      };
      const computerUse: RunComputerUseState = {
        reason: "none",
        tool: undefined,
        screenRelease: undefined,
      };
      recovery.deadline = lease.databaseDeadline!;
      const runAbortController = new AbortController();
      let workPermission: { signal: AbortSignal; dispose(): void } | null | undefined;
      const workScope = {
        spaceId: run.spaceId,
        userId: run.userId,
        workspaceId: run.centralWorkspaceId,
        membershipVersion: run.workspaceMembershipVersion,
        ...(run.personalDeviceId !== undefined ? { personalDeviceId: run.personalDeviceId } : {}),
      };
      let observedWorkRevocation = false;
      const onWorkRevoked = () => {
        if (!deps.shutdownSignal?.aborted) observedWorkRevocation = true;
        runAbortController.abort(new WorkspaceExecutionDeniedError());
      };
      const runningHelpers = new Map<string, RunningHelper>();
      const settleHelpers = () => settleRunningHelpers(deps, run, runningHelpers);

      let detachShutdown: (() => void) | undefined;
      let expiryTimer: ReturnType<typeof setTimeout> | undefined;
      const watchLeaseExpiry = () => {
        clearTimeout(expiryTimer);
        expiryTimer = setTimeout(
          () => {
            if (lease.completed) return;
            lease.valid = false;
            runAbortController.abort();
          },
          Math.max(0, lease.databaseDeadline! - Date.now()),
        );
        expiryTimer.unref?.();
      };
      watchLeaseExpiry();
      const heartbeat = setInterval(() => {
        if (lease.completed) return;
        const renewalStartedAt = Date.now();
        void Promise.all([
          renewRunLease(deps, runId, workerId, fence),
          renewComputerExecutionLease(deps.prisma, computerLease),
        ])
          .then(([runRenewed, computerRenewed]) => {
            if (lease.completed) return;
            if (!runRenewed || !computerRenewed) {
              lease.valid = false;
              runAbortController?.abort();
            } else {
              lease.databaseDeadline = renewalStartedAt + 5 * 60_000 - 10_000;
              recovery.deadline = lease.databaseDeadline;
              watchLeaseExpiry();
            }
          })
          .catch((error) => {
            if (lease.completed) return;
            if (isDatabaseUnavailable(error) && Date.now() < lease.databaseDeadline!) return;
            lease.valid = false;
            runAbortController?.abort();
          });
      }, 60_000);
      heartbeat.unref?.();
      const stopHeartbeatAfterCompletion = () => {
        lease.completed = true;
        clearInterval(heartbeat);
        clearTimeout(expiryTimer);
      };

      const runSecrets = [...deps.secrets];
      let dispatchHandedOff = false;
      try {
        workPermission = await deps.authorizeWork?.(workScope);
        if (
          workPermission === null ||
          (run.centralWorkspaceId &&
            (!workPermission || !run.workspaceMembershipVersion || !deps.serverAIModels))
        ) {
          if (!deps.shutdownSignal?.aborted) observedWorkRevocation = true;
          throw new WorkspaceExecutionDeniedError();
        }
        workPermission?.signal.addEventListener("abort", onWorkRevoked, { once: true });
        if (workPermission?.signal.aborted) {
          if (!deps.shutdownSignal?.aborted) observedWorkRevocation = true;
          throw new WorkspaceExecutionDeniedError();
        }
        // Durable run ownership and its heartbeat now carry recovery. Model,
        // integration and computer setup must not occupy a queue dispatch slot.
        onRunStarted?.();
        dispatchHandedOff = Boolean(onRunStarted);
        // A saved computer turn owns both identities. Resolve them before consulting
        // today's main selection, whose connection may have changed while paused.
        let turnCheckpoint: string | undefined;
        let checkpointLoadError: Error | undefined;
        try {
          turnCheckpoint = await loadRunTurnCheckpoint(deps.prisma, run);
        } catch (error) {
          checkpointLoadError =
            error instanceof Error ? error : new Error("Unsupported turn checkpoint");
        }
        const storedTurnCheckpoint = Boolean(turnCheckpoint);
        let workspaceModelError: string | undefined;
        const bot = await deps.prisma.bot.findUniqueOrThrow({
          where: { id: run.botId },
          include: { computer: true },
        });
        const modelChoice = runModelChoice(run, bot);
        const workspaceSelection =
          modelChoice.modelProvider && modelChoice.modelId
            ? {
                provider: modelChoice.modelProvider,
                modelId: modelChoice.modelId,
                connectionId: modelChoice.modelConnectionId ?? undefined,
              }
            : undefined;
        const workspaceModel = await resolveWorkspaceModel(
          deps,
          run.spaceId,
          run,
          workspaceSelection,
        ).catch(() => {
          workspaceModelError =
            "The workspace model connection is unavailable. Ask the workspace owner to check it.";
          return null;
        });
        if (workspaceModel && modelChoice.thinkingLevel) {
          workspaceModel.model.thinkingLevel = ThinkingLevelSchema.parse(modelChoice.thinkingLevel);
        }
        const resolveCheckpointModel = (
          provider: string,
          id: string,
          connectionId?: string,
          effort?: string,
        ) =>
          resolveConnectedModel(
            run,
            provider,
            id,
            (values) => runSecrets.push(...values),
            true,
            effort ?? null,
            connectionId,
          );
        const checkpointIdentity = { provider: run.modelProvider ?? "", id: run.modelId ?? "" };
        const checkpointModelResolver = computerCheckpointResolver(
          turnCheckpoint,
          checkpointIdentity,
          resolveCheckpointModel,
        );
        const savedComputerMode = checkpointModelResolver
          ? restoreTurnCheckpoint(turnCheckpoint!, checkpointIdentity).computerMode
          : undefined;
        let pinnedComputerModels: Awaited<ReturnType<typeof restoreComputerModels>> | undefined;
        let pinnedComputerFailure: string | undefined;
        if (savedComputerMode && !workspaceModelError) {
          try {
            pinnedComputerModels = await restoreComputerModels(
              { resolveFallbackModel: checkpointModelResolver },
              savedComputerMode,
            );
          } catch (error) {
            if (workspaceModel) {
              // Resuming may not restore a different or personal model under this policy.
              pinnedComputerFailure = "This paused run uses a different model. Start a new run.";
            } else {
              // A paused turn whose model or account is gone cannot resume; retrying will not help.
              if (!isLostPinnedModel(error)) throw error;
              pinnedComputerFailure = PINNED_COMPUTER_MODEL_LOST_RUN_ERROR;
            }
          }
        }
        const [messagingSource, sharedWorkspace] = await Promise.all([
          run.trigger === "messaging" && run.sourceMessageId
            ? deps.prisma.message.findUnique({
                where: { id: run.sourceMessageId },
                select: { blocks: true, clientNonce: true },
              })
            : Promise.resolve(null),
          isSharedSpace(deps.prisma, run.spaceId),
        ]);
        const sourceBlocks = messagingSource?.blocks as MessageBlock[] | undefined;
        const channelId = messagingChannelId(sourceBlocks);
        const messagingChannelRun = isMessagingChannelRun(run.trigger, sourceBlocks);
        const [
          thread,
          historyRows,
          peerMessage,
          task,
          storedConnections,
          main,
          settings,
          configuredMemory,
          savedSkills,
          agentSkills,
          initialBotCommandEnvironment,
          savedLoginPasswordRedactions,
          purchaseRedactions,
          runLoginRedactions,
          runCodeRedactions,
        ] = await Promise.all([
          deps.prisma.thread.findUniqueOrThrow({ where: { id: run.threadId } }),
          loadRunHistoryMessages(deps.prisma, run, LEGACY_HISTORY_WINDOW_SIZE, channelId),
          run.trigger === "bot_message"
            ? loadBotMessageContext(deps.prisma, run.sourceMessageId, {
                includeDelegationBatch: true,
              })
            : Promise.resolve(undefined),
          deps.prisma.task.findUniqueOrThrow({ where: { id: run.taskId } }),
          deps.prisma.connection.findMany({
            where: { userId: run.userId, spaceId: run.spaceId },
            select: {
              id: true,
              connectorId: true,
              provider: true,
              providerRef: true,
              createdAt: true,
              updatedAt: true,
              displayName: true,
              status: true,
            },
          }),
          pinnedComputerModels || workspaceModel || workspaceModelError
            ? Promise.resolve(null)
            : resolveMemberMainModel(deps, run),
          deps.prisma.deploymentSettings.findUnique({
            where: { id: "default" },
          }),
          run.trigger === "background_helper"
            ? Promise.resolve(null)
            : deps.memoryProviders.resolve(run.spaceId),
          deps.prisma.taughtSkill.findMany({
            where: { botId: run.botId, spaceId: run.spaceId, status: "saved" },
          }),
          messagingChannelRun
            ? Promise.resolve(builtinAgentSkillCatalog())
            : listAgentSkillCatalog(deps.prisma, {
                spaceId: run.spaceId,
                userId: run.userId,
                ...(sharedWorkspace ? { sharedWorkspace: true } : {}),
              }),
          loadBotCommandEnvironment(deps.prisma, deps.secretStore, run),
          loadLoginPasswordRedactions(deps.prisma, deps.secretStore, run),
          deps.paymentWallet ? loadPurchaseRedactions(deps, run) : [],
          loadRunLoginRedactions(deps.prisma, deps.secretStore, run, run.id),
          loadRunCodeRedactions(deps.prisma, deps.secretStore, run, run.id),
        ]);
        // Read the request from the saved task on every attempt. Steering does not
        // change the model configuration of a turn already in progress.
        const reasoningPreset =
          run.trigger === "user" ? parseMessageReasoningPreset(task.prompt) : null;
        const taskText = reasoningPreset?.text ?? task.prompt;
        const messages = peerRunHistory(historyRows, peerMessage?.sourceSeq);
        // Team chat reaches people besides the owner, so their runs get a group channel's limits.
        const teamChatConversationId =
          run.trigger === "messaging" ? thread.externalConversationId : null;
        const nonOwnerChatRun =
          messagingChannelRun ||
          (teamChatConversationId
            ? !(await teamChatRunFromOwner(deps.prisma, {
                externalConversationId: teamChatConversationId,
                sourceClientNonce: messagingSource?.clientNonce,
              }))
            : false);
        const historySearchBeforeSeq =
          contextStrategy !== "current" && run.sourceMessageId
            ? (messages.find((message) => message.id === run.sourceMessageId)?.seq ??
              (
                await deps.prisma.message.findUnique({
                  where: { id: run.sourceMessageId, threadId: thread.id },
                  select: { seq: true },
                })
              )?.seq ??
              thread.nextMessageSeq)
            : thread.nextMessageSeq;
        // Encoded forms too: read_file redacts with these values before any shell command runs.
        runSecrets.push(...commandCredentialRedactions(initialBotCommandEnvironment));
        // A login filled in an earlier run may still be on its page, and anything this run reads
        // or is given may contain it, so every run hides its saved passwords before the model runs.
        runSecrets.push(
          ...savedLoginPasswordRedactions,
          ...purchaseRedactions,
          ...runLoginRedactions,
          ...runCodeRedactions,
        );
        const agentEnvironmentInstruction = formatAgentEnvironmentInstruction(
          initialBotCommandEnvironment,
        );
        // modelPinned distinguishes the captured choice from an attempt's recorded model.
        const hasModelOverride = Boolean(modelChoice.modelProvider && modelChoice.modelId);
        const overrideCredential =
          !workspaceModel &&
          !workspaceModelError &&
          !pinnedComputerModels &&
          hasModelOverride &&
          modelChoice.modelProvider
            ? await findConnectedModelCredential(
                deps.prisma,
                deps.secretStore,
                run,
                modelChoice.modelProvider,
                modelChoice.modelId,
                { credentialId: modelChoice.modelConnectionId ?? undefined },
              )
            : null;
        const attemptSignal = runAbortController.signal;
        const productionController = new AbortController();
        if (!lease.valid) runAbortController.abort();
        if (deps.shutdownSignal?.aborted) runAbortController.abort(deps.shutdownSignal.reason);
        const onShutdown = () => runAbortController?.abort(deps.shutdownSignal?.reason);
        deps.shutdownSignal?.addEventListener("abort", onShutdown);
        detachShutdown = () => deps.shutdownSignal?.removeEventListener("abort", onShutdown);
        const composioRows =
          run.trigger === "background_helper"
            ? []
            : storedConnections.filter((connection) => connection.connectorId === "composio");
        if (needsLivePluginSync(composioRows)) {
          const [listing, activeRefs] = await Promise.all([
            loadLivePluginSlugs(deps.listConnectedPluginSlugs, run.userId, attemptSignal),
            Promise.resolve()
              .then(() => deps.listActivePluginConnectionRefs?.(run.userId, attemptSignal))
              .catch(() => {
                getLogger().warn(
                  "Active connection lookup failed; pending authorizations retained",
                );
                return null;
              }),
          ]);
          if (listing.ok || Array.isArray(activeRefs)) {
            await persistLivePluginConnections(
              deps.prisma,
              run,
              composioRows,
              listing.ok ? listing.slugs : [],
              activeRefs,
            ).catch(() => undefined);
          }
        }
        // Only the rows actually persisted as connected may contribute account refs.
        const connectedComposio = mergeConnectedPlugins(
          composioRows.filter((row) => row.status === "connected"),
          [],
        );
        const connectedPlugins = selectRunConnections(storedConnections, []);
        const restrictToOrgMail =
          sharedWorkspace &&
          (run.trigger === "routine" ||
            run.trigger === "messaging" ||
            run.trigger === "tickets" ||
            run.trigger === "background_helper" ||
            (run.trigger === "bot_message" &&
              (await isNonInteractiveBotMessageChain(deps.prisma, run.sourceMessageId))));
        const context = {
          operationId: runId,
          traceId: runId,
          spaceId: run.spaceId,
          userId: run.userId,
          ...(sharedWorkspace ? { sharedWorkspace: true } : {}),
          ...(restrictToOrgMail ? { mailScope: "organization" as const } : {}),
          botId: bot.id,
          runId,
          screenLeaseId: screenLeaseIdForRun(computerLease, runId, fence),
          signal: AbortSignal.any([attemptSignal, productionController.signal]),
          ...connectedContext(connectedPlugins),
          connectedProviders: connectedComposio.map((row) => row.provider),
        };
        const memoryScope = configuredMemory
          ? effectiveMemoryScope(bot.memoryScope, configuredMemory.defaultScope)
          : null;
        const semanticMemory: SemanticMemoryProvider | null = configuredMemory?.provider ?? null;

        await deps.events.append({
          spaceId: run.spaceId,
          threadId: thread.id,
          botId: bot.id,
          type: "run.started",
          runId,
          payload: {
            trigger: run.trigger === "background_helper" ? "tickets" : run.trigger,
            sourceMessageId: run.sourceMessageId ?? undefined,
            routineId: current.routineId,
            routineName: projectRunRoutineName(current, current.routine, thread),
          },
        });

        let connectorDiscoveryMs: number | undefined;
        const connectorDiscoveryStarted = performance.now();
        const discoveredPromise =
          deps.connector && run.trigger !== "created" && run.trigger !== "background_helper"
            ? deps.connector.discoverTools(context).then((tools) => {
                connectorDiscoveryMs = Math.round(performance.now() - connectorDiscoveryStarted);
                return tools;
              })
            : Promise.resolve([]);
        // Group threads only: who wrote each message, so the model can tell the bots and the
        // user apart. Direct chats stay plain user/assistant turns.
        const speakers = await loadThreadSpeakers(
          deps.prisma,
          thread,
          { spaceId: run.spaceId, bot },
          messages,
          { sharedWorkspace },
        );
        const threadContext = threadContextForRun(
          run.trigger,
          {
            messages: [...messages].reverse().map((m) => {
              const speaker = historySpeaker(speakers, m);
              // In a group, turns from several speakers are joined, so no line may pose as a label.
              const text = speakers
                ? neutralizeSpeakerLabels(messageToAgentHistoryText(m))
                : messageToAgentHistoryText(m);
              return {
                id: m.id,
                createdAt: m.createdAt?.toISOString(),
                seq: m.seq,
                role: (m.role === "user" ? "user" : m.role === "system" ? "system" : "assistant") as
                  | "user"
                  | "assistant"
                  | "system",
                ...(speaker ? { speaker } : {}),
                waiting: m.steeringMessages.length > 0,
                content: isPartialReplyClientNonce(m.clientNonce)
                  ? `${text}\n\n${PARTIAL_REPLY_NOTE}`
                  : text,
              };
            }),
            summary: thread.historyCompactionSummary,
            historyCompactedUpToSeq: thread.historyCompactedUpToSeq,
          },
          nonOwnerChatRun,
          run.sourceMessageId,
        );
        const compactedHistory = selectCompactedHistory({
          messages: threadContext.messages,
          summary: threadContext.summary,
          historyCompactedUpToSeq: threadContext.historyCompactedUpToSeq,
        });
        let history = compactedHistory.history.map(({ id, role, content, createdAt, speaker }) => ({
          id,
          createdAt,
          role,
          content,
          ...(speaker ? { speaker } : {}),
        }));
        const historyMessages = messages
          .filter((message) => message.steeringMessages.length === 0)
          .map((message) => ({
            id: message.id,
            role: message.role,
            runId: message.runId,
            blocks: message.blocks as MessageBlock[],
          }));
        const currentTurnMessage =
          run.trigger === "bot_message" || run.trigger === "follow_up"
            ? await loadDelegatedFileSource(deps.prisma, run)
            : userTurnMessageForRun(
                run.trigger,
                runId,
                historyMessages,
                run.sourceMessageId,
                bot.id,
              );
        const turnBlocks = currentTurnMessage?.blocks;
        // A run owns its source message and steering bound to it, including waiting-input
        // replies. message.runId alone is display linkage: a send during background work
        // points at that run but waits for its continuation. Read independently of history.
        const currentRunImageMessages = await deps.prisma.message.findMany({
          where: {
            threadId: thread.id,
            OR: [
              ...(run.sourceMessageId ? [{ id: run.sourceMessageId }] : []),
              { steeringMessages: { some: { runId, botId: run.botId } } },
            ],
            role: "user",
            blocks: { array_contains: [{ kind: "image" }] },
          },
          select: { id: true, blocks: true },
          orderBy: { seq: "asc" },
        });
        // The content extension decrypts imageHandling after filtering on plain kind.
        const confirmedRunImages = currentRunImageMessages.flatMap((message) =>
          (message.blocks as MessageBlock[]).filter(
            (block) => block.kind === "image" && block.imageHandling === "confirm",
          ),
        );
        const currentRunRequiresImageInput = confirmedRunImages.length > 0;
        // The send decided whether the message named this member; one it named nobody for
        // reached every member, and each may end its turn without a reply.
        const groupReplyOptional =
          Boolean(thread.groupId) && run.trigger === "user" && run.groupReplyOptional;
        const allowSilentPeerMessage = botMessageAllowsSilence(
          peerMessage?.intent,
          peerMessage?.repliesToRequest,
        );
        const allowSilentEmptyRun =
          allowSilentPeerMessage || messagingChannelRun || runAllowsSilentEmpty(run.trigger);
        const emptyResponseText = peerMessage
          ? peerMessage.intent === "result" ||
            peerMessage.intent === "status" ||
            peerMessage.intent === "question" ||
            peerMessage.repliesToRequest
            ? `Update from ${peerMessage.fromBotName}: ${peerMessage.text}`
            : DELEGATED_EMPTY_NOTICE
          : undefined;
        const recallPromise =
          threadContext.includeSemanticRecall &&
          semanticMemory &&
          memoryScope &&
          thread.historyCompactedUpToSeq != null
            ? semanticMemory.recall(
                {
                  query: taskText,
                  scope: memoryScope,
                  botId: bot.id,
                  historyGeneration: thread.historyCompactionGeneration,
                  limit: MAX_RECALLED_MEMORIES,
                },
                context,
              )
            : Promise.resolve(null);
        const contextLoadStarted = performance.now();
        const [
          discovered,
          currentTurnImages,
          memoryContext,
          scratchpadContext,
          ticketContext,
          recalled,
        ] = await Promise.all([
          discoveredPromise,
          loadCurrentTurnImages(deps, turnBlocks, context),
          nonOwnerChatRun
            ? Promise.resolve("")
            : loadAgentMemoryContext(deps.memory, bot.id, context),
          nonOwnerChatRun
            ? Promise.resolve("")
            : loadAgentScratchpadContext(deps, {
                spaceId: run.spaceId,
                botId: bot.id,
              }),
          nonOwnerChatRun || !deps.ticketBoardEnabled
            ? Promise.resolve(undefined)
            : loadAgentTicketContext(deps, {
                spaceId: run.spaceId,
                text: taskText,
              }),
          recallPromise,
        ]);
        const contextLoadMs = Math.round(performance.now() - contextLoadStarted);
        const semanticMemoryEnabled = Boolean(semanticMemory) && !nonOwnerChatRun;
        let recalledMemory = "";
        let recallSucceeded = false;
        if (recalled) {
          if (recalled.ok && recalled.value.length > 0) {
            recallSucceeded = true;
            recalledMemory = formatRecalledMemory(recalled.value);
          } else if (!recalled.ok) {
            getLogger().error("semantic memory recall failed", recalled.error);
          }
        }
        if (!compactedHistory.usedLocalSummary) {
          history = history.slice(
            -historyWindowSize({
              semanticMemoryEnabled: semanticMemoryEnabled && !thread.historyCompactionSummary,
              compacted: thread.historyCompactedUpToSeq != null,
              recallSucceeded,
            }),
          );
        }
        const runDeployment =
          !run.centralWorkspaceId && deps.deploymentModelConfigured
            ? resolveDeploymentModel()
            : null;
        const runtimeFallback = runtimeFallbackModel(deps.runtime);
        const pinError =
          !workspaceModel &&
          !workspaceModelError &&
          !pinnedComputerModels &&
          run.modelPinned &&
          !(
            (await modelCreditBillingEnabled(deps)) &&
            modelChoice.modelProvider === runDeployment?.provider
          )
            ? pinnedModelCredentialError(modelChoice, overrideCredential)
            : undefined;
        const selected = workspaceModel
          ? {
              provider: workspaceModel.model.provider,
              id: workspaceModel.model.id,
              thinkingLevel: workspaceModel.model.thinkingLevel,
              credential: null,
            }
          : pinnedComputerModels
            ? {
                provider: pinnedComputerModels.main.provider,
                id: pinnedComputerModels.main.id,
                thinkingLevel: pinnedComputerModels.main.thinkingLevel,
                credential: null,
              }
            : selectConfiguredModel({
                override: modelChoice,
                overrideCredential,
                main,
                hostedProvider:
                  !run.centralWorkspaceId && (await modelCreditBillingEnabled(deps))
                    ? resolveDeploymentModel().provider
                    : undefined,
                defaults: run.centralWorkspaceId ? {} : { settings, deployment: runDeployment },
              });
        const selectedProvider = selected.provider ?? runtimeFallback?.provider;
        const selectedModelId = selected.id ?? runtimeFallback?.id;
        // A missing or refused connection of the user's own fails every scheduled run alike.
        const failRunBeforeModel = async (message: string, accountFailure = false) => {
          const failed = await failRunBeforeTurn(
            deps,
            run,
            bot.name,
            { attemptId: attempt.id, workerId, fence },
            message,
          );
          if (failed && accountFailure && run.trigger === "routine" && run.routineId) {
            await backOffRoutineAfterAccountError(deps, run.routineId);
          }
        };
        if (workspaceModelError) {
          await failRunBeforeModel(workspaceModelError, true);
          return;
        }
        if (pinnedComputerFailure) {
          await failRunBeforeModel(pinnedComputerFailure, true);
          return;
        }
        if (pinError) {
          await failRunBeforeModel(pinError, pinError === PINNED_PROVIDER_NOT_CONNECTED);
          return;
        }
        if (
          !workspaceModel &&
          !pinnedComputerModels &&
          run.modelPinned &&
          (selected.provider !== modelChoice.modelProvider || selected.id !== modelChoice.modelId)
        ) {
          await failRunBeforeModel(PINNED_PROVIDER_NOT_CONNECTED, true);
          return;
        }
        const modelAccessDenied = async () =>
          !workspaceModel &&
          (await modelCreditBillingEnabled(deps)) &&
          !(await spaceHasModelAccess(deps.prisma, run.spaceId));
        const scripted = deps.runtime.describe().capabilities.scripted;
        let backupChoices: Promise<ModelRoleChoice[]> | undefined;
        const loadBackups = () =>
          (backupChoices ??= scripted
            ? Promise.resolve([])
            : workspaceModel && deps.serverAIModels && run.centralWorkspaceId
              ? deps.serverAIModels.fallbacks(run).then((rows) => rows ?? [])
              : workspaceModel
                ? Promise.resolve([])
                : effectiveModelRole(deps.prisma, run, "main", {
                    settings,
                    deployment: runDeployment,
                  }).then(
                    (role) => role.backups,
                    (error: unknown) => {
                      getLogger().warn("Backup models could not be loaded", { runId, error });
                      return [];
                    },
                  ));
        // Backups that could not start here are not offered again once the model runs.
        const backupsUnavailable = new Set<ModelRoleChoice>();
        // A main model with no connection, or whose provider refused its sign-in, runs on the
        // first backup that starts. A pinned run asked for its model and keeps it.
        const startOnBackup = async () => {
          if (run.modelPinned) return undefined;
          for (const choice of await loadBackups()) {
            try {
              const backup = await resolveConnectedModelKey(
                deps,
                run,
                choice.provider,
                choice.modelId,
                (values) => runSecrets.push(...values),
                true,
                choice.credentialId,
              );
              getLogger().warn("model.primary_unavailable.backup_used", {
                runId,
                "model.provider": choice.provider,
                "model.id": choice.modelId,
              });
              return {
                provider: choice.provider,
                id: choice.modelId,
                credential: backup.credential,
                thinkingLevel: (choice.thinkingLevel ??
                  null) as AgentRunRequest["model"]["thinkingLevel"],
                resolved: backup.resolved,
              };
            } catch {
              // Resolver errors can carry credential details, so only the outcome is kept.
              backupsUnavailable.add(choice);
            }
          }
          return undefined;
        };
        let start: Awaited<ReturnType<typeof startOnBackup>>;
        let primaryFailure = { message: MISSING_MODEL_RUN_ERROR, accountFailure: true };
        let retryPrimary: unknown;
        if (selectedProvider && selectedModelId) {
          if (await modelAccessDenied()) {
            await failRunBeforeModel(MODEL_ACCESS_REQUIRED_RUN_ERROR, true);
            return;
          }
          try {
            start = {
              provider: selectedProvider,
              id: selectedModelId,
              credential: selected.credential,
              thinkingLevel: selected.thinkingLevel,
              resolved: workspaceModel
                ? {
                    ...workspaceModel.model,
                    apiKey: workspaceModel.model.apiKey,
                    callObserver: undefined,
                    oauth: undefined,
                    redact: workspaceModel.redact,
                  }
                : pinnedComputerModels
                  ? {
                      ...pinnedComputerModels.main,
                      apiKey: pinnedComputerModels.main.apiKey,
                      callObserver: pinnedComputerModels.main.callObserver,
                      oauth: pinnedComputerModels.main.oauth?.credential,
                      persistOAuth: pinnedComputerModels.main.oauth?.persist,
                      refreshOAuth: pinnedComputerModels.main.oauth?.refresh,
                      retireOAuth: pinnedComputerModels.main.oauth?.retire,
                      redact: [],
                    }
                  : await resolveModelKey(
                      deps,
                      run.userId,
                      run.spaceId,
                      selected.credential,
                      selectedProvider,
                      selectedModelId,
                      (values) => runSecrets.push(...values),
                      {
                        requireStoredSecret:
                          Boolean(run.centralWorkspaceId) &&
                          !deps.runtime.describe().capabilities.scripted,
                      },
                    ),
            };
          } catch (error) {
            // An incompatible saved model or a dead (already retired) credential is a
            // configuration error: record it on the run rather than retrying setup.
            const terminal = isTerminalModelSetupError(error);
            if (!terminal && !isModelCredentialRejected(error)) throw error;
            primaryFailure = {
              message: error instanceof Error ? error.message : "Connect the provider again.",
              accountFailure:
                error instanceof HostedModelCreditsRequiredError ||
                isRetiredModelCredentialError(error),
            };
            if (!terminal) retryPrimary = error;
          }
        } else if (await modelAccessDenied()) {
          await failRunBeforeModel(MISSING_MODEL_RUN_ERROR, true);
          return;
        }
        start ??= await startOnBackup();
        if (!start) {
          if (retryPrimary) throw retryPrimary;
          await failRunBeforeModel(primaryFailure.message, primaryFailure.accountFailure);
          return;
        }
        const {
          provider: runModelProvider,
          id: runModelId,
          credential,
          thinkingLevel,
          resolved,
        } = start;
        runSecrets.push(...resolved.redact);
        // A pin stays as it was created. Unpinned runs still record the model they
        // used; modelPinned is what keeps that record from becoming the next choice.
        if (!run.modelPinned || workspaceModel) {
          await deps.prisma.run.updateMany({
            where: { id: runId, status: "running", leaseOwner: workerId, leaseFence: fence },
            data: { modelProvider: runModelProvider, modelId: runModelId },
          });
        }

        const storedComputer = bot.computer;
        if (!storedComputer && run.trigger !== "background_helper")
          throw new Error("Bot has no computer");
        const requireStoredComputer = () => {
          if (!storedComputer) throw new Error("This run has no computer");
          return storedComputer;
        };
        const computerMode = storedComputer ? parseComputerMode(storedComputer.scope) : "dedicated";
        const artifacts = deps.artifacts;
        const recentFilesInput = {
          context,
          computerMode,
          skipMessageId: currentTurnMessage?.id,
          maxTurns: RECENT_TURN_IMAGE_TURNS,
        };
        // Files from earlier messages that history tools surfaced this run.
        const earlierFiles = createEarlierFileQueue();
        const runComputer = lazyRunComputer(
          async () => {
            getLogger().info("computer.requested");
            const stored = requireStoredComputer();
            const computer = await provisionComputer(deps, stored.id, context, "bot");
            await deps.events
              .append({
                spaceId: run.spaceId,
                threadId: thread.id,
                botId: bot.id,
                type: "computer.status",
                payload: { status: "running" },
              })
              .catch(() => undefined);
            earlierFiles.computerStarted();
            computerUse.screenRelease = { computer, context, keepWarm: false };
            recordComputerDisk(deps, stored.id, computer, context);
            scheduleComputerSleep(deps.jobs, stored.id);
            // Earlier attachments wait for the computer's first use; every start copies them
            // again, so they need no checkpoint, and each copy logs and skips its own failure.
            if (artifacts) {
              await materializeRecentThreadFiles({ ...deps, artifacts }, history, historyMessages, {
                ...recentFilesInput,
                computer: async () => computer,
              });
            }
            return computer;
          },
          () => runAbortController?.abort(),
        );
        const computerKind =
          storedComputer && run.trigger !== "background_helper"
            ? ((await deps.sandbox.provisionKind?.(storedComputer.homeKey)) ?? storedComputer.kind)
            : undefined;
        const workspaceCheckpoint = createRunWorkspaceCheckpoint(
          async () => {
            if (!runComputer.ready) return;
            await checkpointRunComputerWorkspace(deps, requireStoredComputer(), runComputer.ready, {
              ...context,
              signal: attemptSignal,
            });
          },
          storedComputer
            ? { id: storedComputer.id, kind: computerKind ?? storedComputer.kind }
            : null,
          attemptSignal,
        );
        const pendingTurnFiles: MessageBlock[][] = [turnBlocks ?? []];
        let copyingTurnFiles = Promise.resolve();
        // Serialize copies before each tool, including attachments received while a boot is in flight.
        const getRunComputer = async (reason: "tool" | "takeover" | "script", tool?: string) => {
          if (computerUse.reason === "none") {
            computerUse.reason = reason;
            computerUse.tool = tool && BUILTIN_AGENT_TOOL_NAMES.has(tool) ? tool : undefined;
          }
          return getLogger().withContext(
            {
              reason: computerUse.reason,
              tool: computerUse.tool,
              trigger: run.trigger,
              "run.id": runId,
              "computer.id": storedComputer?.id,
            },
            async () => {
              const computer = await runComputer.get();
              copyingTurnFiles = copyingTurnFiles
                .catch(() => undefined)
                .then(async () => {
                  while (artifacts && pendingTurnFiles.length) {
                    const files = await materializeCurrentTurnFiles(
                      { ...deps, artifacts },
                      pendingTurnFiles[0],
                      {
                        context,
                        computer: async () => computer,
                        computerMode,
                        markWorkspaceDirty: workspaceCheckpoint.markDirty,
                      },
                    );
                    workspaceCheckpoint.markFiles(files);
                    pendingTurnFiles.shift();
                  }
                  const earlier = earlierFiles.take();
                  if (artifacts && earlier.length) {
                    earlierFiles.copiedTo(
                      earlier,
                      // Saved with the run's checkpoint, so a resumed attempt still has them.
                      await materializeEarlierFiles({ ...deps, artifacts }, earlier, {
                        context,
                        computer: async () => computer,
                        computerMode,
                        markWorkspaceDirty: workspaceCheckpoint.markDirty,
                      }),
                    );
                  }
                });
              await copyingTurnFiles;
              return computer;
            },
          );
        };
        let currentTurnFiles: Awaited<ReturnType<typeof listCurrentTurnFiles>> = [];
        let recentThreadFiles: Awaited<ReturnType<typeof listRecentThreadFiles>> = [];
        try {
          if (artifacts) {
            [currentTurnFiles, recentThreadFiles] = await Promise.all([
              listCurrentTurnFiles(deps, turnBlocks, context),
              listRecentThreadFiles(deps, history, historyMessages, recentFilesInput),
            ]);
          }
        } catch (error) {
          await workspaceCheckpoint.flush().catch(() => undefined);
          throw error;
        }
        const attachedFilesPrompt = [
          currentTurnFilesInstruction(currentTurnFiles),
          recentThreadFilesInstruction(recentThreadFiles),
          storedComputer && run.trigger !== "background_helper"
            ? await delegatedFilesInstruction(deps, run, storedComputer, turnBlocks)
            : undefined,
        ]
          .filter(Boolean)
          .join("\n\n");
        const graphical = Boolean(
          storedComputer &&
            run.trigger !== "background_helper" &&
            computerKind !== "desktop" &&
            deps.sandbox.describe().capabilities.graphical,
        );
        // Gate on the pair written to the run row above; re-deriving it would drop the
        // deployment fallback and gate a vision-capable default as text-only.
        const modelSeesImages = modelAcceptsImageInput(
          runModelProvider,
          runModelId,
          resolved.acceptsImages,
        );

        const paymentWallet = run.trigger === "background_helper" ? undefined : deps.paymentWallet;
        const [groupContext, hasMessagingIdentity, paymentWalletEnabled] = await Promise.all([
          thread.groupId
            ? loadGroupContext(deps.prisma, thread.groupId, { id: bot.id, name: bot.name })
            : undefined,
          deps.messaging && run.trigger !== "background_helper"
            ? deps.messaging.hasIdentity(bot.id)
            : false,
          paymentWallet
            ? paymentWalletConnected(
                { prisma: deps.prisma, secretStore: deps.secretStore, paymentWallet },
                run.userId,
              )
            : false,
        ]);
        const messagingContext =
          [
            hasMessagingIdentity ? messagingDmSurfaceNote() : null,
            messagingChannelRun
              ? messagingChannelPrivacyBlock()
              : nonOwnerChatRun
                ? nonOwnerChatPrivacyBlock()
                : null,
          ]
            .filter(Boolean)
            .join("\n\n") || undefined;
        if (heldForTakeover) {
          const held = await deps.prisma.run.findUnique({
            where: { id: runId },
            select: { status: true, checkpoint: true },
          });
          if (held) {
            ({ resumeCheckpoint, heldForTakeover, takeoverResume } = refreshTakeoverContinuePlan(
              { resumeCheckpoint, heldForTakeover, takeoverResume },
              held,
            ));
          }
        }
        const mainRunModel: AgentRunRequest["model"] = workspaceModel?.model ??
          pinnedComputerModels?.main ?? {
            provider: runModelProvider,
            id: runModelId,
            ...(credential ? { connectionId: credential.id } : {}),
            ...resolvedModelRunFields(resolved),
            thinkingLevel:
              (reasoningPreset && !storedTurnCheckpoint && !run.modelPinned
                ? messageReasoningThinkingLevel(reasoningPreset.preset)
                : null) ??
              thinkingLevel ??
              resolved.thinkingLevel ??
              null,
          };
        // Saved identities win on resume, including when the setting was cleared meanwhile.
        const computerModel =
          pinnedComputerModels?.computer ??
          // A paused turn resumes with the models it started with, even one saved before this setting.
          (workspaceModel || scripted || storedTurnCheckpoint || !graphical
            ? undefined
            : await resolveComputerRunModel(
                {
                  prisma: deps.prisma,
                  resolve: resolveCheckpointModel,
                  connectionFor: async (provider, modelId) =>
                    (
                      await findConnectedModelCredential(
                        deps.prisma,
                        deps.secretStore,
                        run,
                        provider,
                        modelId,
                      )
                    )?.id,
                },
                { userId: run.userId, spaceId: run.spaceId },
                mainRunModel,
              ));
        const sourceMessage =
          (run.trigger === "user" || run.trigger === "follow_up") && run.sourceMessageId
            ? await deps.prisma.message.findUnique({
                where: { id: run.sourceMessageId },
                select: {
                  clientNonce: true,
                  role: true,
                  blocks: true,
                  threadId: true,
                  senderUserId: true,
                  senderUser: { select: { name: true, email: true } },
                },
              })
            : null;
        // Calls carry no schema flag: the sending client encodes them in the clientNonce.
        const sourceClientNonce = sourceMessage?.clientNonce ?? null;
        // A follow-up can be queued by a bot (group handoffs); only the user's own counts.
        const ownerStartedRun = isOwnerStartedRun(run.trigger, sourceMessage?.role === "user");
        // A hang-up run has no source message: its own nonce carries the call it closes.
        const callEndRun = run.trigger === "call_end";
        const callClientNonceForRun = callEndRun ? run.clientNonce : sourceClientNonce;
        const voiceCall = callEndRun || isCallClientNonce(sourceClientNonce);
        const acceptsImages =
          deps.runtime.describe().capabilities.scripted ||
          modelSeesImages ||
          Boolean(computerModel || checkpointModelResolver);
        const graphicalToolsAllowed = graphical && acceptsImages && !heldForTakeover;
        const pageBrowserAllowed =
          graphical && browser.describe().capabilities.page && !heldForTakeover;
        const computerScreenshotAllowed =
          graphical &&
          !heldForTakeover &&
          Boolean(deps.artifacts) &&
          !isBackgroundRunTrigger(run.trigger);
        const disabledBuiltinTools = disabledBuiltinToolSet(bot.disabledBuiltinTools);
        const userComputerOwnerId =
          run.centralWorkspaceId || thread.groupId || thread.externalConversationId
            ? undefined
            : userComputerOwner({
                trigger: run.trigger,
                sourceRole: sourceMessage?.role,
                messagingChannelRun: nonOwnerChatRun,
                runUserId: run.userId,
                botUserId: bot.userId,
              });
        let userComputer: UserComputerState;
        let userComputerDevice: string | undefined;
        let userComputerScreenDevice: string | undefined;
        let userComputerScreen = false;
        if (
          userComputerOwnerId &&
          deps.userDevices &&
          !disabledBuiltinTools.has(USER_COMPUTER_SHELL_TOOL)
        ) {
          const device = await deps.userDevices.connected(userComputerOwnerId).catch(() => null);
          if (device) {
            userComputer = "connected";
            userComputerDevice = device.deviceId;
            if (
              await userDeviceScreenAvailable(
                deps.userDevices,
                userComputerOwnerId,
                device.deviceId,
                bot.id,
                context.signal,
              )
            )
              userComputerScreenDevice = device.deviceId;
            // Keep explicit screen tools available for other online devices. Probe their
            // exact screen capability on use, outside the model's startup path.
            userComputerScreen =
              Boolean(userComputerScreenDevice) ||
              (await deps.userDevices.list(userComputerOwnerId).catch(() => [])).some(
                (other) => other.connected && other.deviceId !== device.deviceId,
              );
          } else userComputer = "offline";
        }
        const canPostToGroup =
          !nonOwnerChatRun &&
          run.trigger !== "created" &&
          !isBackgroundRunTrigger(run.trigger) &&
          !disabledBuiltinTools.has("post_to_group");
        const [teammates, groupDirectory] = await Promise.all([
          thread.groupId
            ? []
            : deps.prisma.bot.findMany({
                where: {
                  spaceId: run.spaceId,
                  ...(sharedWorkspace ? {} : { userId: run.userId }),
                  archivedAt: null,
                  id: { not: bot.id },
                  thread: { isNot: null },
                },
                select: { id: true, name: true, description: true },
                orderBy: { createdAt: "asc" },
                take: BOT_DIRECTORY_LIMIT,
              }),
          !thread.groupId || canPostToGroup
            ? loadBotGroupDirectory(
                deps.prisma,
                {
                  ...run,
                  ...(sharedWorkspace ? { sharedWorkspace: true } : {}),
                },
                {
                  currentGroupId: thread.groupId,
                  canPost: canPostToGroup,
                },
              )
            : undefined,
        ]);
        const builtins = [
          ...selectBuiltinToolsForRun({
            ticketBoardEnabled: deps.ticketBoardEnabled,
            phoneCallsEnabled: deps.phoneCallsEnabled,
            historyRetrievalEnabled: contextStrategy !== "current",
            graphicalToolsAllowed,
            pageBrowserAllowed,
            computerScreenshotAllowed,
            groupId: thread.groupId,
            hasOtherGroups: Boolean(groupDirectory),
            trigger: run.trigger,
            semanticMemoryEnabled,
            semanticMemoryForgets: Boolean(semanticMemory?.forget),
            mediaImagesEnabled: Boolean(deps.artifacts && mediaGeneration?.capabilities.images),
            mediaVideoEnabled: Boolean(deps.artifacts && mediaGeneration?.capabilities.video),
            cloudAgentEnabled: cloudAgentsEnabled(cloudAgent, run.spaceId),
            meetingsEnabled: meetingAvailability(deps.meetings, run.spaceId).enabled,
            paymentWalletEnabled,
            messagingChannelRun: nonOwnerChatRun,
            voiceCall,
            // Every member already got a message that names nobody, so a handoff only repeats it.
            disabledBuiltinTools: groupReplyOptional
              ? [...(bot.disabledBuiltinTools ?? []), "handoff_to_bot"]
              : bot.disabledBuiltinTools,
            fleetManagement: bot.fleetManagement,
            followUpFromUser: sourceMessage?.role === "user",
            userComputer: userComputer === "connected",
            userComputerList: Boolean(userComputerOwnerId && deps.userDevices),
            userComputerScreen,
          }),
          // Cross-owner agent connections only exist for chat-linked bots.
          ...(hasMessagingIdentity &&
          bot.crossSpaceCommunication === true &&
          !isBackgroundRunTrigger(run.trigger) &&
          run.trigger !== "created"
            ? agentConnectionTools.filter((tool) => !disabledBuiltinTools.has(tool.name))
            : []),
        ];
        const strategicBuiltins = filterStrategicInitiativeTools(builtins, {
          trigger: run.trigger,
          clientNonce: run.clientNonce,
        });
        const exposedConnectorTools =
          run.trigger === "background_helper"
            ? []
            : discovered.filter(
                (tool) => !builtinAgentTools.some((builtin) => builtin.name === tool.name),
              );
        const strategicConnectorTools = filterStrategicInitiativeTools(exposedConnectorTools, {
          trigger: run.trigger,
          clientNonce: run.clientNonce,
        });
        const connectorTools = new Map(
          strategicConnectorTools.map((tool) => [tool.name, tool] as const),
        );
        const trustLoaders = createRunTrustLoaders(deps, {
          run,
          runId,
          botId: bot.id,
          taskPrompt: taskText,
          ownerStartedRun,
          messagingChannelRun: nonOwnerChatRun,
          sourceMessage,
          connectedPlugins,
        });
        // Outbound destinations this run may reach without asking. See outboundSiteGate and
        // connectorReadRequiresApproval; approvals from earlier attempts are read back from effects.
        const searchResultUrls = new Set<string>();
        const initiallyTainted =
          !ownerStartedRun || Boolean(turnCheckpoint) || Boolean(checkpointLoadError);
        // The creation intro only asks what the bot is for (see selectBuiltinToolsForRun),
        // so it gets no connector tools either.
        const tools =
          run.trigger === "created"
            ? strategicBuiltins
            : [...strategicBuiltins, ...strategicConnectorTools];
        const taskCatalogInstruction = tools.some((tool) => tool.name === "task_catalog")
          ? TASK_CATALOG_GUIDANCE
          : undefined;
        const approvedEffects = await deps.prisma.externalEffect.findMany({
          where: { runId, status: "approved" },
          orderBy: APPROVED_EFFECT_REPLAY_ORDER,
          select: { kind: true, request: true, idempotencyKey: true },
        });
        const approvedEffectReplays = createApprovedEffectReplayQueue(approvedEffects);
        const baseComputerInstruction = persistentComputerInstruction({
          heldForTakeover,
          graphicalToolsAllowed,
          graphical,
          disabled: disabledBuiltinTools,
        });
        const dockerToolInstruction = computerKind
          ? dockerComputerToolInstruction(computerKind, disabledBuiltinTools)
          : undefined;
        const hostEnvironment =
          storedComputer && computerKind && usesNativeShell(computerKind)
            ? await deps.sandbox
                .environment?.(
                  {
                    id: storedComputer.providerRef ?? storedComputer.id,
                    botId: storedComputer.homeKey,
                    kind: computerKind as ComputerRef["kind"],
                    providerRef: storedComputer.providerRef ?? "",
                  },
                  {
                    ...context,
                    signal: AbortSignal.any([context.signal, AbortSignal.timeout(2000)]),
                  },
                )
                .catch(() => undefined)
            : undefined;
        const hostShell = hostEnvironment
          ? `Home: ${JSON.stringify(hostEnvironment.home)}. Shell: ${JSON.stringify(hostEnvironment.shell)}. The shell tool executes commands with that shell. Use its native syntax, paths and installed tools; do not assume Linux or bash.`
          : undefined;
        const hostInstruction = !hostEnvironment
          ? undefined
          : computerKind === "wuying"
            ? `Commands run on a Windows cloud computer. ${hostShell} Files outside the bot workspace can be accessed through commands. The screen shows the Windows desktop; use the graphical tools for apps without a command line.`
            : `Commands run on the user's ${hostEnvironment.platform} computer with their account permissions. ${hostShell} Local files outside the bot workspace can be accessed through commands. App launching is available through OS commands; graphical screen control is unavailable.`;
        const computerInstruction =
          run.trigger === "background_helper"
            ? "You are a background helper working on a task from the parent bot, not a human. Return your result to the parent. You cannot use a computer or contact other agents."
            : [
                "Use the computer only when the task needs files, commands, a browser, or an installed application. Answer directly from the conversation when sufficient; use connected tools for app data. A website with no connected app is still yours to use in the computer's browser, now and in scheduled routines, so a missing connection alone is never a reason to decline. Do not inspect the computer just to prepare for an unrelated task. If what you are about to buy, send or submit differs from what the user confirmed, such as a changed item or total, show the difference and confirm again first.",
                hostInstruction
                  ? `${baseComputerInstruction} ${hostInstruction}`
                  : dockerToolInstruction
                    ? `${baseComputerInstruction} ${dockerToolInstruction}`
                    : baseComputerInstruction,
                storedComputer && run.trigger !== "background_helper"
                  ? diskNoteInstruction(storedComputer)
                  : undefined,
              ]
                .filter(Boolean)
                .join(" ");
        const workspaceInstruction =
          run.trigger === "background_helper"
            ? ""
            : computerMode === "team"
              ? `Your Team Computer home is ${teamBotWorkspaceDirectory(bot.id)}. Relative file paths and shell working directories start there. From the shell, put intentionally shared work under ../../shared/. Other bots' folders are under ../; treat them as their working areas.`
              : "This entire computer workspace is your private home. Relative file paths and shell working directories start at its root.";

        const reply = await createReplyState(deps, run, runSecrets);
        const script = scripted ? inferScript(taskText, takeoverResume?.checkpoint) : undefined;
        const state: RunState = {
          lease,
          computerUse,
          runningHelpers,
          reply,
          approval: { pausePending: false, request: undefined },
          effects: {
            counts: new Map(),
            occurrences: [],
            restoredPending: undefined,
            consumedIds: new Set(),
            pendingTurnCheckpoints: new Map(),
            storedTurnCheckpoint,
          },
          screen: { lastFrameId: undefined, unchangedVisualStreak: { count: 0 } },
          toolCallStreak: { key: undefined, count: 0 },
          overLimitActionCalls: 0,
          toolResults: new Map(),
          tainted: initiallyTainted,
          ownerSettingsRefused: false,
          // A resumed turn replaces this with the baseline its saved prompt was built from.
          ownInstructionsBaseline: bot.instructions ?? "",
          earlierAttempt: undefined,
          walletHosts: new Set(),
          handedOff: false,
          terminalCheckpointComplete: false,
        };
        const { effects } = state;
        /** Fleet tools take every scope from the run, never from arguments. */
        const fleetRun: FleetRun = {
          spaceId: run.spaceId,
          userId: run.userId,
          ...(sharedWorkspace ? { sharedWorkspace: true } : {}),
          botId: bot.id,
          groupId: thread.groupId ?? null,
          threadId: thread.id,
          runId,
        };

        const ctx: RunContext = {
          deps,
          providers: { web, mediaGeneration, browser, cloudAgent },
          run,
          runId,
          workerId,
          fence,
          attempt,
          bot,
          thread,
          task,
          context,
          abortController: runAbortController,
          stopProduction: () => productionController.abort(),
          fleetRun,
          secrets: runSecrets,
          source: {
            ownerStartedRun,
            messagingChannelRun: nonOwnerChatRun,
            channelId,
            historySearchBeforeSeq,
            myChatsAllowed: historyMyChatsAllowed(
              run,
              sourceMessage,
              nonOwnerChatRun ||
                Boolean(
                  channelId ||
                    thread.externalConversationId ||
                    messagingChannelId(sourceMessage?.blocks as MessageBlock[] | undefined),
                ),
            ),
            voiceCall,
            callEndRun,
            callClientNonce: callClientNonceForRun,
            peerMessage,
            userComputerOwner: userComputerOwnerId,
            userComputerDevice,
            userComputerScreenDevice,
          },
          computer: {
            get stored() {
              return requireStoredComputer();
            },
            kind: computerKind,
            mode: computerMode,
            lease: computerLease,
            lazy: runComputer,
            get: getRunComputer,
            copyEarlierFiles: earlierFiles.add,
            checkpoint: workspaceCheckpoint,
            hostEnvironment,
            graphical,
            graphicalToolsAllowed,
            pageBrowserAllowed,
            screenshotAllowed: computerScreenshotAllowed,
            acceptsImages,
            heldForTakeover,
          },
          tools: {
            offered: tools,
            builtins: strategicBuiltins,
            connector: connectorTools,
            disabled: disabledBuiltinTools,
            connectedPlugins,
            approvedReplays: approvedEffectReplays,
          },
          trust: { ...trustLoaders, searchResultUrls },
          memory: { semantic: semanticMemory, scope: memoryScope },
          scripted,
          script,
          allowSilentEmptyRun,
          groupReplyOptional,
          emptyResponseText,
          state,
          settleRunningHelpers: settleHelpers,
          stopHeartbeatAfterCompletion,
        };
        const pluginLine = connectedIntegrationsLine({
          connectedPlugins,
          connectorTools: strategicConnectorTools,
        });
        const runSavedSkills = nonOwnerChatRun ? [] : savedSkills;
        const runAgentSkills = nonOwnerChatRun ? builtinAgentSkillCatalog() : agentSkills;
        const taughtSkillIndex = runSavedSkills.slice(0, 20);
        const taughtSkillsLine =
          taughtSkillIndex.length > 0
            ? `Saved taught skills:\n${taughtSkillIndex
                .map((skill) => {
                  const playbook = parsePlaybook(skill.playbook);
                  const name = skill.name || skill.goal.slice(0, 80);
                  return `- ${name}: ${playbook.whenToUse || skill.goal}`;
                })
                .join(
                  "\n",
                )}\nWhen the user asks to run a taught skill by name, follow that skill's playbook exactly. The full playbook is included in the user task when they invoke it.`
            : undefined;
        const agentSkillsLine = formatSkillsCatalogInstruction(runAgentSkills);
        const missingImagesInstruction = missingTurnImagesInstruction(
          turnBlocks,
          currentTurnImages,
        );
        const taskWithFiles = [taskText, attachedFilesPrompt, missingImagesInstruction]
          .filter(Boolean)
          .join("\n\n");
        const [referencedSkills, replyContext, user, spaceOrg] = await Promise.all([
          loadReferencedAgentSkills(
            deps.prisma,
            {
              spaceId: run.spaceId,
              userId: run.userId,
              ...(sharedWorkspace ? { sharedWorkspace: true } : {}),
            },
            taskWithFiles,
            runAgentSkills,
          ),
          loadReplyContext(deps.prisma, thread.id, run.sourceMessageId),
          Promise.resolve()
            .then(() =>
              deps.prisma.user.findUnique({
                where: { id: run.userId },
                select: { timezone: true, locale: true },
              }),
            )
            .catch(() => undefined),
          Promise.resolve()
            .then(() =>
              runAsSystem("load organization default chat language", () =>
                deps.prisma.space.findUnique({
                  where: { id: run.spaceId },
                  select: { organization: { select: { defaultChatLanguage: true } } },
                }),
              ),
            )
            .catch(() => undefined),
        ]);
        const taskPrompt = expandSkillReferencesInPrompt(taskWithFiles, referencedSkills);
        const invokedSkill = runSavedSkills.find((skill) =>
          promptInvokesSkill(taskPrompt, skill.name || skill.goal),
        );
        const basePrompt = invokedSkill
          ? `${formatSkillRunPrompt(
              invokedSkill.name || invokedSkill.goal.slice(0, 80),
              parsePlaybook(invokedSkill.playbook),
            )}\n\n${taskPrompt}`
          : taskPrompt;
        if (turnCheckpoint) {
          turnCheckpoint = restoreTurnCheckpointEffects(
            ctx,
            turnCheckpoint,
            {
              provider: runModelProvider,
              id: runModelId,
            },
            savedComputerMode?.mode,
          );
          if (checkpointModelResolver && !turnCheckpoint)
            throw new Error(
              "Pinned computer mode checkpoint cannot resume with the available tools",
            );
        }
        const approvalContinuation = turnCheckpoint
          ? undefined
          : buildApprovalContinuation(
              approvedEffects,
              (request) => redactSecrets(JSON.stringify(request), runSecrets),
              {
                exposedToolNames: new Set(partitionTools(tools).listed.map((tool) => tool.name)),
              },
            );
        let lateRoutineNote: string | undefined;
        const lateSince = current.lateSince ?? firstLateSince;
        if (lateSince && run.routineId) {
          try {
            const routine = await deps.prisma.routine.findUnique({
              where: { id: run.routineId },
              select: { timezone: true },
            });
            if (routine)
              lateRoutineNote = lateRoutineRunInstruction(
                lateSince,
                executionStartedAt,
                routine.timezone,
              );
          } catch {
            // Lateness is optional context; a lookup failure must not prevent a run.
          }
        }
        const prompt = [
          replyContext,
          run.trigger === "reaction" && replyContext ? undefined : basePrompt,
          peerMessage?.delegationBatchPrompt,
          takeoverResume?.promptNote,
          approvalContinuation,
          // A hang-up turn is read, not heard: no spoken-reply constraint.
          voiceCall && !callEndRun ? voiceCallInstruction(disabledBuiltinTools) : undefined,
          // Per-turn, not in the system prompt: the timestamp changes every call and would break the cacheable prefix.
          formatCurrentTimeInstruction(deps.now?.() ?? new Date(), user?.timezone),
          formatChatLanguageInstruction({
            organizationDefaultLanguage: spaceOrg?.organization?.defaultChatLanguage,
            userLocale: user?.locale,
          }),
          lateRoutineNote,
        ]
          .filter(Boolean)
          .join("\n\n");
        const historicalContext: AgentRunRequest["history"] = [];
        if (compactedHistory.usedLocalSummary && compactedHistory.summary) {
          historicalContext.push({
            role: "user",
            content: redactSecrets(
              formatCompactedSummary(compactedHistory.summary, thread.historyCompactedUpToSeq!),
              runSecrets,
            ),
          });
        }
        if (recalledMemory) {
          historicalContext.push({
            role: "user",
            content: redactSecrets(recalledMemory, runSecrets),
          });
        }
        const modelImageBudget =
          resolved.maxImagesPerPrompt === undefined
            ? undefined
            : Math.max(0, resolved.maxImagesPerPrompt - (currentTurnImages?.length ?? 0));
        // A text-only model keeps the [image:] marker. Putting image parts in
        // history makes the provider reject a follow-up that used to be text.
        const historyWithImages = modelSeesImages
          ? await withRecentTurnImages(deps, history, historyMessages, context, {
              skipMessageId: currentTurnMessage?.id,
              maxImages: modelImageBudget,
            })
          : history;
        const runtimeHistory = [...historicalContext, ...historyWithImages];
        const botDirectory =
          [renderBotDirectory(teammates), groupDirectory].filter(Boolean).join("\n\n") || undefined;

        if (heldForTakeover) {
          const releasedCheckpoint = takeoverCheckpointOf(
            (
              await deps.prisma.run.findUnique({
                where: { id: runId },
                select: { checkpoint: true },
              })
            )?.checkpoint,
          );
          if (releasedCheckpoint) {
            await requeueComputerRun(deps, runId, workerId, fence, releasedCheckpoint, false);
            return;
          }
        }

        const [verbatimMcpServers, configuredBackups] = await Promise.all([
          verbatimMcpServersForRun(deps.prisma, {
            botId: bot.id,
            spaceId: run.spaceId,
            userId: run.userId,
            ...(sharedWorkspace ? { sharedWorkspace: true } : {}),
          }),
          loadBackups(),
        ]);
        // Stop during setup must not still open the model. A reclaimed lease can
        // leave status "running" under a new owner, and the stream loop only
        // notices cancellation after the provider request has started.
        const beforeModel = await deps.prisma.run.findUnique({
          where: { id: runId },
          select: { status: true, leaseOwner: true, leaseFence: true },
        });
        if (
          !mayOpenModelStream(
            beforeModel,
            workerId,
            fence,
            !lease.valid || Boolean(runAbortController?.signal.aborted),
          )
        ) {
          return;
        }

        // Policy changes take effect before the next model call, including queued runs.
        // A running stream is not interrupted, but stale setup must not start a new one.
        const currentPolicy = run.centralWorkspaceId
          ? null
          : await findWorkspaceModelPolicy(deps.prisma, run.spaceId);
        if (
          run.centralWorkspaceId &&
          !workspaceModel &&
          deps.serverAIModels &&
          (await deps.serverAIModels.personalModelsAllowed(run)) === false
        ) {
          await failRunBeforeModel("The workspace model changed. Start the run again.");
          return;
        }
        if (
          !run.centralWorkspaceId &&
          (currentPolicy?.secretId ?? null) !== (workspaceModel?.secretId ?? null)
        ) {
          await failRunBeforeModel("The workspace model changed. Start the run again.");
          return;
        }

        // The running model is not its own backup, unless another account serves it.
        const fallbackModels = configuredBackups.filter(
          (candidate) =>
            !backupsUnavailable.has(candidate) &&
            (candidate.provider !== runModelProvider ||
              candidate.modelId !== runModelId ||
              (candidate.credentialId !== undefined &&
                candidate.credentialId !== mainRunModel.connectionId)),
        );
        const fallbackKey = (provider: string, modelId: string, credentialId?: string | null) =>
          JSON.stringify([provider, modelId, credentialId ?? null]);
        const fallbackModelKeys = new Set(
          fallbackModels.map((candidate) =>
            fallbackKey(candidate.provider, candidate.modelId, candidate.credentialId),
          ),
        );
        const fallbackModelIds = new Set(
          fallbackModels.map((candidate) => fallbackKey(candidate.provider, candidate.modelId)),
        );
        // Provider kind and model id only: custom endpoints are identified by kind, never host.
        const activeModel = { "model.provider": runModelProvider, "model.id": runModelId };
        // Shutdown must not finalize the attempt. The finally block queues the run
        // when this worker still owns it.
        const interruptedByShutdown = async () => {
          if (!deps.shutdownSignal?.aborted) return false;
          if (!ctx.state.terminalCheckpointComplete) {
            await ctx.computer.checkpoint.flush().catch(() => undefined);
          }
          return true;
        };

        try {
          if (checkpointLoadError) throw checkpointLoadError;
          // A new lease on a fresh run cannot have a saved checklist yet.
          const routineChecklistEvent =
            run.routineId && (run.leaseFence > 0 || turnCheckpoint)
              ? await deps.prisma.event.findFirst({
                  where: {
                    runId,
                    threadId: thread.id,
                    spaceId: run.spaceId,
                    type: {
                      in: [ROUTINE_CHECKLIST_EVENT_TYPE, LEGACY_ROUTINE_CHECKLIST_EVENT_TYPE],
                    },
                  },
                  orderBy: { seq: "desc" },
                  select: { payload: true },
                })
              : null;
          getLogger().info("run.model_dispatched", {
            "run.setup_ms": Math.round(performance.now() - setupStarted),
            "run.context_wait_ms": contextLoadMs,
            ...(connectorDiscoveryMs === undefined
              ? {}
              : { "run.connector_discovery_ms": connectorDiscoveryMs }),
          });
          const turnMemoryInPrompt =
            !scripted && (run.trigger === "user" || run.trigger === "follow_up");
          const redactedMemoryContext = memoryContext
            ? redactSecrets(memoryContext, runSecrets)
            : undefined;
          const redactedScratchpadContext = scratchpadContext
            ? redactSecrets(scratchpadContext, runSecrets)
            : undefined;
          const turnMemory = turnMemoryInPrompt
            ? currentTurnMemoryBlock(redactedMemoryContext, redactedScratchpadContext)
            : undefined;
          const runtimeEvents = deps.runtime.run(
            {
              botId: bot.id,
              verbatimMcpServers,
              threadId: thread.id,
              runId,
              routineId: run.routineId,
              routineChecklist: routineChecklistFromEvent(routineChecklistEvent?.payload),
              onRoutineChecklist: run.routineId
                ? async (checklist) => {
                    await deps.events.append({
                      spaceId: run.spaceId,
                      threadId: thread.id,
                      botId: bot.id,
                      runId,
                      type: ROUTINE_CHECKLIST_EVENT_TYPE,
                      lease: { owner: workerId, fence },
                      payload: {
                        kind: ROUTINE_CHECKLIST_META_KIND,
                        checklist: redactRoutineChecklist(checklist, runSecrets),
                      },
                    });
                  }
                : undefined,
              sourceMessageId: run.sourceMessageId,
              onUsage: async (event) => {
                await recordUsage(deps.prisma, event, {
                  spaceId: run.spaceId,
                  botId: bot.id,
                  userId: run.userId,
                  runId,
                  parentRunId:
                    run.trigger === "background_helper" ? (thread.parentRunId ?? runId) : runId,
                  ...(run.trigger === "background_helper"
                    ? { operationKind: "subagent" as const }
                    : {}),
                  operationId: runId,
                });
              },
              // Only the active runtime prompt receives the snapshot. History comes from stored chat.
              prompt: turnMemory ? `${prompt}\n\n${turnMemory}` : prompt,
              ...(speakers &&
              (run.trigger === "user" ||
                (run.trigger === "follow_up" && sourceMessage?.role === "user"))
                ? {
                    promptSpeaker:
                      (sourceMessage ? historySpeaker(speakers, sourceMessage) : undefined) ??
                      USER_SPEAKER,
                  }
                : {}),
              // Keep an explicit executor override, but let the runtime select
              // cache-aware context for connections declaring a cache window.
              contextStrategy: deps.contextStrategy,
              instructions: userTurnInstructions({
                botInstructions: runIdentityInstruction(bot, run.trigger),
                groupContext: groupReplyOptional
                  ? [groupContext, GROUP_UNADDRESSED_REPLY_GUIDANCE].filter(Boolean).join("\n")
                  : groupContext,
                messagingContext,
                redactedMemoryContext,
                redactedScratchpadContext,
                turnMemoryInPrompt,
                redactedTicketContext: ticketContext
                  ? redactSecrets(ticketContext, runSecrets)
                  : undefined,
                hasHistoricalContext: historicalContext.length > 0,
                historyRetrievalEnabled: contextStrategy !== "current",
                computerInstruction,
                pageBrowserAllowed,
                computerScreenshotAllowed,
                taskCatalogInstruction,
                workspaceInstruction,
                agentEnvironmentInstruction,
                botDirectory,
                pluginLine,
                agentSkillsLine,
                taughtSkillsLine,
                replyGuidance: runReplyGuidance(run.trigger, run.replyMode),
                disabledBuiltinTools: isStrategicInitiativeRun(run)
                  ? new Set(
                      builtinAgentTools
                        .map((tool) => tool.name)
                        .filter((name) => !strategicBuiltins.some((tool) => tool.name === name)),
                    )
                  : disabledBuiltinTools,
                offeredFleetTools: offeredFleetTools(strategicBuiltins),
                followUpsOffered: followUpsOffered(strategicBuiltins, ownerStartedRun),
                userComputer,
                userComputerScreenAvailable: userComputerScreen,
              })
                .filter((instruction): instruction is string => Boolean(instruction))
                .join("\n\n"),
              history: runtimeHistory,
              currentTurnImages,
              currentRunRequiresImageInput,
              currentTurnImageFileFallback: Boolean(
                currentTurnImages?.length &&
                  currentTurnFiles.length &&
                  !turnBlocks?.some(
                    (block) => block.kind === "image" && block.imageHandling === "confirm",
                  ),
              ),
              tools,
              model: mainRunModel,
              computerModel,
              fallbackModels: fallbackModels.map(({ provider, modelId, credentialId }) => ({
                provider,
                id: modelId,
                ...(credentialId ? { connectionId: credentialId } : {}),
              })),
              resolveFallbackModel:
                checkpointModelResolver || fallbackModelKeys.size
                  ? async (provider, modelId, connectionId) => {
                      if (checkpointModelResolver?.has(provider, modelId, connectionId))
                        return checkpointModelResolver(provider, modelId, connectionId);
                      const key = fallbackKey(provider, modelId, connectionId);
                      if (!fallbackModelKeys.has(key))
                        throw new Error("Backup model is not selected");
                      return resolveConnectedModel(
                        run,
                        provider,
                        modelId,
                        (values) => runSecrets.push(...values),
                        true,
                        fallbackModels.find(
                          (candidate) =>
                            fallbackKey(
                              candidate.provider,
                              candidate.modelId,
                              candidate.credentialId,
                            ) === key,
                        )?.thinkingLevel ?? null,
                        connectionId,
                      );
                    }
                  : undefined,
              onModelChange: async (provider, modelId, computerMode) => {
                const roleModel =
                  [mainRunModel, computerModel].some(
                    (model) => model?.provider === provider && model.id === modelId,
                  ) || checkpointModelResolver?.hasModel(provider, modelId);
                if (!roleModel && !fallbackModelIds.has(fallbackKey(provider, modelId))) {
                  throw new Error("Model is not selected");
                }
                // The run's model is what retries and pins rerun; computer mode is a detour from it.
                if (!computerMode) {
                  const updated = await deps.prisma.run.updateMany({
                    where: {
                      id: runId,
                      status: "running",
                      leaseOwner: workerId,
                      leaseFence: fence,
                    },
                    data: { modelProvider: provider, modelId },
                  });
                  if (updated.count !== 1) {
                    throw new Error("Run lease was lost before the backup model could be used");
                  }
                }
                activeModel["model.provider"] = provider;
                activeModel["model.id"] = modelId;
              },
              resumeFromCheckpoint: takeoverResume?.checkpoint,
              turnCheckpoint,
              onCheckpoint: async (capture, executionId) => {
                effects.pendingTurnCheckpoints.set(executionId, capture);
              },
              resumeToolResult: {
                content: [{ type: "text", text: takeoverResume?.promptNote ?? taskPrompt }],
              },
              script,
              allowSilentEmpty: allowSilentEmptyRun,
              emptyResponseText,
              redactToolText: (text) => redactSecrets(text, runSecrets),
              executeTool: scripted
                ? undefined
                : (name, args, executionId, route, observer) =>
                    applyTool(ctx, name, args, executionId, route, observer),
              resolveModel: scripted
                ? undefined
                : (provider, modelId) =>
                    resolveConnectedModel(run, provider, modelId, (values) =>
                      runSecrets.push(...values),
                    ),
              onToolCompleted: (completion) => {
                if (effects.restoredPending?.executionId === completion.executionId)
                  effects.restoredPending = undefined;
                if (!completion.paused)
                  effects.pendingTurnCheckpoints.delete(completion.executionId);
                const audited = appendToolCompletionAudit(
                  deps,
                  {
                    spaceId: run.spaceId,
                    threadId: thread.id,
                    botId: bot.id,
                    runId,
                  },
                  completion,
                  runSecrets,
                );
                state.toolResults.set(
                  completion.executionId,
                  toolResultFingerprint(completion.result, completion.error),
                );
                return audited;
              },
              claimSteering: (seenIds) =>
                claimRunSteering(
                  deps,
                  {
                    threadId: thread.id,
                    botId: bot.id,
                    runId,
                    leaseOwner: workerId,
                    leaseFence: fence,
                  },
                  seenIds,
                  context,
                  pendingTurnFiles,
                  {
                    messageId: currentTurnMessage?.id,
                    hasImages: Boolean(currentTurnImages?.length),
                  },
                ),
            },
            context,
          );
          if (await consumeRunEvents(ctx, runtimeEvents)) return;
          if (await interruptedByShutdown()) return;
          if (workPermission?.signal.aborted) return;
          await completeRun(ctx);
        } catch (turnError) {
          if (await interruptedByShutdown()) return;
          if (workPermission?.signal.aborted) return;
          if (await recoverRunFromDatabaseOutage(ctx, turnError)) return;
          let caughtError = turnError;
          if (handoffEndedTurn(state, caughtError)) {
            try {
              await completeRun(ctx);
              return;
            } catch (completionError) {
              caughtError = completionError;
            }
          }
          await failRun(ctx, caughtError, {
            ownCredential: resolved.ownCredential,
            active: activeModel,
          });
        }
      } catch (setupError) {
        // An abort while stopping is not a setup failure, and must not spend the
        // retry budget that eventually fails the run.
        if (deps.shutdownSignal?.aborted) return;
        if (isDatabaseUnavailable(setupError)) {
          lease.retainComputer = true;
          throw setupError;
        }
        const computerAccountRefused = setupError instanceof SandboxAccountError;
        const workspaceRefused = setupError instanceof WorkspaceExecutionDeniedError;
        if (workspaceRefused) return;
        const computerBusy = setupError instanceof ComputerBusyError;
        const retryForever = computerBusy || isTooManyDatabaseConnections(setupError);
        const setupMessage = redactSecrets(userRunError(setupError), runSecrets);
        const reportedSetupError = sanitizedError(setupError, (text) =>
          redactSecrets(text, runSecrets),
        );
        // An outage at the computer provider is retried like any setup failure, but is not a
        // Ork bug to report.
        const providerOutage =
          setupError instanceof SandboxUnavailableError ||
          setupError instanceof SandboxUnresponsiveError;
        // A lost lease aborted setup on purpose; whatever that interrupted is not a failure.
        if (providerOutage || computerAccountRefused || !lease.valid) {
          getLogger().warn("run setup failed", { error: reportedSetupError });
        } else if (!computerBusy) {
          getLogger().error("run setup failed", reportedSetupError);
        }
        if (computerAccountRefused && !lease.valid) return;
        const priorFailures =
          retryForever || computerAccountRefused ? 0 : await setupFailureStreak(deps.prisma, runId);
        // The job reconciler re-enqueues a queued run whose job ran out of attempts, so a
        // setup that fails every time would retry forever. End the run instead.
        if (
          computerAccountRefused ||
          (!retryForever && priorFailures >= RUN_SETUP_FAILURE_LIMIT - 1)
        ) {
          const bot = await deps.prisma.bot.findUnique({
            where: { id: run.botId },
            select: { name: true },
          });
          const failed = await failRunBeforeTurn(
            deps,
            run,
            bot?.name ?? "",
            { attemptId: attempt.id, workerId, fence },
            setupMessage,
          );
          if (failed && computerAccountRefused && run.trigger === "routine" && run.routineId) {
            await backOffRoutineAfterAccountError(deps, run.routineId);
          }
          return;
        }
        const retryDelay = providerOutage
          ? providerOutageRetryDelay(priorFailures)
          : computerRetryDelay(fence);
        // One instant for the run and its wake-up job, so neither runs before the other.
        const retryAt = new Date(Date.now() + retryDelay);
        const released = await writeComputerRunRequeue(
          deps,
          runId,
          workerId,
          fence,
          resumeCheckpoint,
          heldForTakeover,
          retryForever ? null : "Run setup failed; retrying",
          retryAt,
        );
        if (released) {
          await deps.prisma.attempt.update({
            where: { id: attempt.id },
            data: {
              status: "setup_failed",
              error: retryForever ? null : "Run setup failed; retrying",
              finishedAt: new Date(),
            },
          });
          if (retryForever || dispatchHandedOff) {
            await deps.jobs.enqueue({
              ...runContinueJob(runId),
              availableAt: retryAt,
            });
            return;
          }
          throw new Error("Run setup failed; retrying", { cause: reportedSetupError });
        }
      } finally {
        workPermission?.signal.removeEventListener("abort", onWorkRevoked);
        workPermission?.dispose();
        getLogger().info("run.computer", {
          "run.id": runId,
          trigger: run.trigger,
          reason: computerUse.reason,
          tool: computerUse.tool,
          ready: Boolean(computerUse.screenRelease),
        });
        detachShutdown?.();
        clearInterval(heartbeat);
        clearTimeout(expiryTimer);
        if (
          (run.centralWorkspaceId || workPermission === null) &&
          !lease.completed &&
          (!deps.shutdownSignal?.aborted || observedWorkRevocation)
        ) {
          try {
            let revoked = !workPermission || workPermission.signal.aborted;
            // Tenant RLS can hide the run before this process receives its projection update.
            if (!revoked && !deps.shutdownSignal?.aborted && deps.authorizeWork) {
              const current = await deps.authorizeWork(workScope);
              try {
                revoked = !current || current.signal.aborted;
              } finally {
                current?.dispose();
              }
            }
            if (revoked) {
              runAbortController.abort(new WorkspaceExecutionDeniedError());
              await retireWorkspaceRun(deps, run, { owner: workerId, fence });
            }
          } catch (error) {
            getLogger().error(
              "workspace run retirement",
              sanitizedError(error, (text) => redactSecrets(text, runSecrets)),
            );
          }
        }
        // This attempt stopped working on the run. Whether it paused, lost the
        // lease, was invalidated by the heartbeat or never finalised, the run
        // row decides whether this worker's run-scoped state may end: a
        // terminal run, or one another worker owns, never resumes here, while a
        // paused or requeued run keeps its sessions for its next attempt. A
        // successful finalisation already ended the state, and the terminal row
        // this reads then only repeats that.
        if (await runEndedForThisWorker(deps.prisma, { runId, leaseOwner: workerId })) {
          endRunConnectorState(runId);
        }
        if (!lease.retainComputer) {
          if (computerUse.screenRelease) {
            const releaseContext = computerUse.screenRelease.keepWarm
              ? { ...computerUse.screenRelease.context, keepScreenWarm: true }
              : computerUse.screenRelease.context;
            await deps.sandbox
              .releaseScreen?.(computerUse.screenRelease.computer, releaseContext)
              .catch(() => undefined);
          }
          await releaseComputerExecutionLease(deps.prisma, computerLease).catch(() => undefined);
          // A stopping process requeues this run instead, which must keep its turn.
          if (!deps.shutdownSignal?.aborted) {
            await startNextWaitingRun(deps, run.botId, runId, run.threadId).catch((error) =>
              getLogger().error("start next waiting run", error),
            );
          }
        }
        if (deps.shutdownSignal?.aborted) {
          // A renewal still in flight must not treat this release as a lost lease.
          lease.completed = true;
          await requeueRunAfterShutdown(deps, runId, workerId, fence).catch((error) =>
            getLogger().error("shutdown run requeue", error),
          );
        }
        await deps.prisma.attempt
          .updateMany({
            where: { id: attempt.id, status: "running" },
            data: { status: "interrupted", finishedAt: new Date() },
          })
          .catch(() => undefined);
        await settleHelpers();
      }
    },
  };
  return {
    ...executor,
    async continueRun(runId: string, workerId: string, onRunStarted?: () => void) {
      const recovery = {
        runId,
        workerId,
        fence: undefined as number | undefined,
        deadline: Date.now() + 4 * 60_000,
      };
      try {
        await executor.continueRun(runId, workerId, onRunStarted, recovery);
      } catch (error) {
        const admission = baseDeps.runAdmissionSignal;
        if (
          admission?.aborted &&
          (error === admission.reason ||
            (recovery.fence === undefined && isDatabaseUnavailable(error)))
        )
          return;
        if (await recoverRunSetupFromDatabaseOutage(baseDeps, recovery, error)) return;
        throw error;
      }
    },
  };
}

/** Whether a run this attempt could not finalize is over for this worker: it
 * reached a terminal state or another worker owns it, so its run-scoped state
 * may end. A run re-claimed by this worker under a newer fence — recovered, or
 * requeued after a pause — keeps its state for its next attempt. */
async function runEndedForThisWorker(
  prisma: ExecutorDeps["prisma"],
  input: { runId: string; leaseOwner: string },
): Promise<boolean> {
  try {
    const run = await prisma.run.findUnique({
      where: { id: input.runId },
      select: { status: true, leaseOwner: true },
    });
    if (!run) return true;
    if (isTerminal(run.status as RunStatus)) return true;
    return run.leaseOwner !== null && run.leaseOwner !== input.leaseOwner;
  } catch {
    // Unknown keeps the state; the connector's idle bound still ends it.
    return false;
  }
}
