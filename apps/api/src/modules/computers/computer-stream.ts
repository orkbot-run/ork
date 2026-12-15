// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { JobPublisher, SandboxProvider } from "@orkbot/adapter-kit";
import type { TeachComputerInput } from "@orkbot/adapters";
import {
  appendTeachingInputBatch,
  applyTeachingDesktopInput,
  COMPUTER_SCREEN_UNAVAILABLE,
  collapsePrintableDesktopInputs,
  encodeComputerStreamImage,
  expireTaughtSkillTeaching,
  getActiveTeachingSession,
  hasActiveComputerControl,
  isComputerScreenUnavailable,
  isSandboxGoneError,
  toComputerRef,
  toTeachRecordingEvent,
} from "@orkbot/adapters";
import type { WorkspaceAuthority } from "@orkbot/auth";
import type {
  Actor,
  ComputerStreamClientMessage,
  ComputerStreamInputEvent,
  ComputerStreamServerMessage,
} from "@orkbot/contracts";
import {
  COMPUTER_STREAM_PATH,
  ComputerStreamClientMessageSchema,
  encodeComputerStreamFrame,
} from "@orkbot/contracts";
import type { TeachRecordingEvent } from "@orkbot/core";
import { computerScreenSize, requestDeadline, withAbort } from "@orkbot/core";
import type { PrismaClient, ThreadEvents } from "@orkbot/db";
import { createRepos, IsolationError, runAsTenant } from "@orkbot/db";
import { WebSocket, WebSocketServer } from "ws";
import { botComputerCapabilities } from "./computer-capabilities.js";
import {
  computerScreenContext,
  expireStaleComputerControl,
  keepComputerAwake,
} from "./routes/computer.js";

const DEFAULT_ACTIVE_INTERVAL_MS = 40;
const DEFAULT_IDLE_INTERVAL_MS = 250;
const DEFAULT_SCOPE_RECHECK_MS = 500;
const FRAME_CAPTURE_TIMEOUT_MS = 8_000;
const KEEP_AWAKE_INTERVAL_MS = 15_000;
const TEACH_BATCH_FLUSH_DELAY_MS = 200;
const TEACH_BATCH_MAX_BUFFERED = 25;
const MAX_BUFFERED_AMOUNT_BYTES = 512 * 1024;
const MAX_SLOW_CONSUMER_BYTES = 2 * 1024 * 1024;
const MAX_IN_FLIGHT_FRAMES = 2;
const INPUT_PRIORITY_WAIT_MS = 400;

export interface ComputerStreamSession {
  actor: Actor;
  central?: Parameters<WorkspaceAuthority["watchSession"]>[0] | null;
}

export interface ComputerStreamHubDeps {
  prisma: PrismaClient;
  events: ThreadEvents;
  jobs: JobPublisher;
  sandbox: SandboxProvider;
  requestSession: (request: Request) => Promise<ComputerStreamSession | null>;
  workspaceAuthority?: Pick<WorkspaceAuthority, "watchSession">;
  trustedOrigin: (origin: string) => boolean;
  activeIntervalMs?: number;
  idleIntervalMs?: number;
  scopeRecheckMs?: number;
}

type SessionPermission = Awaited<ReturnType<WorkspaceAuthority["watchSession"]>>;

interface PendingTeachBatch {
  skillId: string;
  events: TeachRecordingEvent[];
  timer: ReturnType<typeof setTimeout> | undefined;
}

interface ActiveConnection {
  botId: string;
  flushSkill: (skillId?: string) => Promise<void>;
  close: (code?: number, reason?: string) => Promise<void>;
}

function rejectHttp(socket: Duplex, status: number, label: string) {
  if (socket.destroyed) return;
  socket.end(`HTTP/1.1 ${status} ${label}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  const timer = setTimeout(() => {
    if (!socket.destroyed) socket.destroy();
  }, 50);
  timer.unref();
  socket.once("close", () => clearTimeout(timer));
}

function authRequestHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  const raw = request.rawHeaders;
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i]!.toLowerCase();
    if (name === "authorization" || name === "cookie" || name === "x-orkbot-space-id") {
      headers.append(name, raw[i + 1]!);
    }
  }
  return headers;
}

function toTeachInput(event: ComputerStreamInputEvent): TeachComputerInput {
  switch (event.kind) {
    case "key":
      return {
        kind: "key",
        key: event.key,
        ...(event.sensitive ? { sensitive: true } : {}),
        ...(event.skillId ? { skillId: event.skillId } : {}),
      };
    case "clipboard":
      return {
        kind: "clipboard",
        text: event.text,
        ...(event.sensitive ? { sensitive: true } : {}),
        ...(event.skillId ? { skillId: event.skillId } : {}),
      };
    case "scroll":
      return {
        kind: "scroll",
        direction: event.direction,
        amount: event.amount ?? 3,
        ...(event.x !== undefined && event.y !== undefined ? { x: event.x, y: event.y } : {}),
        ...(event.sensitive ? { sensitive: true } : {}),
        ...(event.skillId ? { skillId: event.skillId } : {}),
      };
    case "pointer":
      return {
        kind: "pointer",
        x: event.x,
        y: event.y,
        button: event.button ?? "left",
        type: event.type ?? "click",
        ...(event.sensitive ? { sensitive: true } : {}),
        ...(event.skillId ? { skillId: event.skillId } : {}),
      };
  }
}

export class ComputerStreamHub {
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: 256 * 1024,
    perMessageDeflate: false,
  });
  private readonly connections = new Set<ActiveConnection>();
  private closed = false;

  constructor(private readonly deps: ComputerStreamHubDeps) {}

  accepts(request: IncomingMessage): boolean {
    if (!request.url) return false;
    try {
      const parsed = new URL(request.url, "http://installation.invalid");
      return parsed.pathname === COMPUTER_STREAM_PATH;
    } catch {
      return false;
    }
  }

  handleUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (this.closed || !this.accepts(request)) {
      rejectHttp(socket, 404, "Not Found");
      return;
    }
    if ((request.method ?? "GET").toUpperCase() !== "GET") {
      rejectHttp(socket, 405, "Method Not Allowed");
      return;
    }
    const origin = request.headers.origin;
    if (origin && !this.deps.trustedOrigin(origin)) {
      rejectHttp(socket, 403, "Forbidden");
      return;
    }
    let botId: string | null = null;
    try {
      const parsed = new URL(request.url ?? "/", "http://installation.invalid");
      const rawBotId = parsed.searchParams.get("botId")?.trim();
      if (rawBotId && rawBotId.length <= 128) botId = rawBotId;
    } catch {
      botId = null;
    }
    if (!botId) {
      rejectHttp(socket, 400, "Bad Request");
      return;
    }

    let aborted = false;
    const onEarlyClose = () => {
      aborted = true;
    };
    socket.once("close", onEarlyClose);
    socket.on("error", onEarlyClose);

    void this.authorizeAndUpgrade(
      request,
      socket,
      head,
      botId,
      () => aborted || this.closed,
    ).finally(() => {
      socket.off("close", onEarlyClose);
    });
  };

  private async authorizeAndUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    botId: string,
    isAborted: () => boolean,
  ): Promise<void> {
    let permission: SessionPermission | undefined;
    try {
      const webReq = new Request(
        new URL(request.url ?? COMPUTER_STREAM_PATH, "http://installation.invalid"),
        {
          method: "GET",
          headers: authRequestHeaders(request),
        },
      );
      const session = await this.deps.requestSession(webReq);
      if (isAborted() || socket.destroyed) return;
      if (!session) {
        rejectHttp(socket, 401, "Unauthorized");
        return;
      }
      if (session.central && this.deps.workspaceAuthority) {
        permission = await this.deps.workspaceAuthority.watchSession(session.central);
        if (isAborted() || socket.destroyed) {
          permission.dispose();
          return;
        }
        if (permission.signal.aborted) {
          permission.dispose();
          rejectHttp(socket, 403, "Forbidden");
          return;
        }
      }

      const actor = session.actor;
      const repos = createRepos(this.deps.prisma);
      const initial = await runAsTenant(actor, async () => {
        let bot = await repos.getBot(actor, botId);
        if (await expireStaleComputerControl(this.deps, bot.computer)) {
          bot = await repos.getBot(actor, botId);
        }
        const computer = bot.computer;
        if (!computer?.providerRef || computer.state !== "running") {
          return { ok: false as const, status: 409, reason: "Conflict" };
        }
        if (!(await botComputerCapabilities(this.deps, bot)).screen) {
          return { ok: false as const, status: 409, reason: "Conflict" };
        }
        const activeSkill = await getActiveTeachingSession(
          this.deps.prisma,
          actor.spaceId,
          bot.id,
          actor.userId,
        );
        return { ok: true as const, bot, computer, activeSkill };
      }).catch((error: unknown) => {
        if (error instanceof IsolationError) {
          return { ok: false as const, status: 404, reason: "Not Found" };
        }
        throw error;
      });

      if (isAborted() || socket.destroyed) {
        permission?.dispose();
        return;
      }
      if (!initial.ok) {
        permission?.dispose();
        rejectHttp(socket, initial.status, initial.reason);
        return;
      }

      const grantedPermission = permission;
      permission = undefined;
      this.wss.handleUpgrade(request, socket, head, (ws) => {
        if (this.closed || grantedPermission?.signal.aborted) {
          grantedPermission?.dispose();
          ws.terminate();
          return;
        }
        this.attachStream(ws, {
          actor,
          bot: initial.bot,
          computer: initial.computer,
          activeSkillId: initial.activeSkill?.id ?? null,
          permission: grantedPermission,
        });
      });
    } catch {
      permission?.dispose();
      rejectHttp(socket, 500, "Internal Server Error");
    }
  }

  private attachStream(
    ws: WebSocket,
    initial: {
      actor: Actor;
      bot: Awaited<ReturnType<ReturnType<typeof createRepos>["getBot"]>>;
      computer: NonNullable<
        Awaited<ReturnType<ReturnType<typeof createRepos>["getBot"]>>["computer"]
      >;
      activeSkillId: string | null;
      permission?: SessionPermission;
    },
  ) {
    const { actor, permission } = initial;
    const scope = {
      spaceId: actor.spaceId,
      userId: actor.userId,
      botId: initial.bot.id,
      computerId: initial.computer.id,
      providerRef: initial.computer.providerRef!,
      botGeneration: initial.bot.screenGeneration,
      computerGeneration: initial.computer.screenGeneration,
    };
    const scopeDigestKey = JSON.stringify([
      scope.spaceId,
      scope.botId,
      scope.computerId,
      scope.botGeneration,
      scope.computerGeneration,
    ]);
    const activeIntervalMs = this.deps.activeIntervalMs ?? DEFAULT_ACTIVE_INTERVAL_MS;
    const idleIntervalMs = this.deps.idleIntervalMs ?? DEFAULT_IDLE_INTERVAL_MS;
    const scopeRecheckMs = this.deps.scopeRecheckMs ?? DEFAULT_SCOPE_RECHECK_MS;

    let latestComputer: typeof initial.computer | null = initial.computer;
    let lastScopeCheckAt = Date.now();
    let lastKeepAwakeAt = Date.now();
    let lastInputAt = 0;
    let stopped = false;
    let lastSentRawHash: string | undefined;
    const pendingAcks = new Set<string>();
    const repos = createRepos(this.deps.prisma);

    let pendingTeach: PendingTeachBatch | null = null;
    let teachFlushPromise: Promise<void> = Promise.resolve();
    let inputChain: Promise<void> = Promise.resolve();
    let scopeRefreshPromise: Promise<boolean> | null = null;
    let pendingInputs = 0;

    let capacityWake: (() => void) | null = null;
    let framePoke: (() => void) | null = null;
    let inputIdleWake: (() => void) | null = null;
    const stopController = new AbortController();

    const sendJson = (message: ComputerStreamServerMessage) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(message));
      }
    };

    const wakeCapacity = () => {
      const resolve = capacityWake;
      capacityWake = null;
      resolve?.();
    };

    const pokeFrameLoop = () => {
      const resolve = framePoke;
      framePoke = null;
      resolve?.();
    };

    const wakeInputIdle = () => {
      const resolve = inputIdleWake;
      inputIdleWake = null;
      resolve?.();
    };

    const flushTeachBuffer = (targetSkillId?: string): Promise<void> => {
      if (targetSkillId && pendingTeach && pendingTeach.skillId !== targetSkillId) {
        return teachFlushPromise;
      }
      const batch = pendingTeach;
      pendingTeach = null;
      if (batch?.timer) clearTimeout(batch.timer);
      const run = async () => {
        if (!batch?.events.length) return;
        await runAsTenant(actor, () =>
          appendTeachingInputBatch(
            {
              prisma: this.deps.prisma,
              events: this.deps.events,
              jobs: this.deps.jobs,
              sandbox: this.deps.sandbox,
            },
            batch.skillId,
            batch.events,
          ),
        ).catch(() => undefined);
      };
      teachFlushPromise = teachFlushPromise.then(run, run);
      return teachFlushPromise;
    };

    const enqueueTeachEvents = (skillId: string, events: TeachRecordingEvent[]) => {
      if (!events.length) return;
      if (pendingTeach && pendingTeach.skillId !== skillId) {
        void flushTeachBuffer();
      }
      if (!pendingTeach) {
        pendingTeach = { skillId, events: [...events], timer: undefined };
      } else {
        pendingTeach.events.push(...events);
      }
      if (pendingTeach.events.length >= TEACH_BATCH_MAX_BUFFERED) {
        void flushTeachBuffer(skillId);
        return;
      }
      if (!pendingTeach.timer) {
        pendingTeach.timer = setTimeout(() => {
          void flushTeachBuffer(skillId);
        }, TEACH_BATCH_FLUSH_DELAY_MS);
        pendingTeach.timer.unref?.();
      }
    };

    const onPermissionAbort = () => {
      abortFatal("forbidden", "Forbidden", 4003);
    };
    let permissionDisposed = false;
    const disposePermission = () => {
      if (permissionDisposed) return;
      permissionDisposed = true;
      permission?.signal.removeEventListener("abort", onPermissionAbort);
      permission?.dispose();
    };

    const shutdown = async (code = 1000, reason = "Closed") => {
      if (!stopped) {
        stopped = true;
        stopController.abort();
        wakeCapacity();
        pokeFrameLoop();
        wakeInputIdle();
      }
      disposePermission();
      await inputChain.catch(() => undefined);
      await flushTeachBuffer().catch(() => undefined);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.close(code, reason);
        } catch {
          ws.terminate();
        }
      }
    };

    const abortFatal = (
      code: "unavailable" | "forbidden" | "conflict",
      message: string,
      wsCode: number,
    ) => {
      if (stopped) return;
      sendJson({ type: "error", code, message });
      void shutdown(wsCode, message.slice(0, 120));
    };

    const verifyScope = async (force = false): Promise<boolean> => {
      if (stopped || permission?.signal.aborted) return false;
      if (!force && Date.now() - lastScopeCheckAt < scopeRecheckMs) return true;
      if (scopeRefreshPromise) return scopeRefreshPromise;
      scopeRefreshPromise = (async () => {
        try {
          const valid = await runAsTenant(actor, async () => {
            let bot = await repos.getBot(actor, scope.botId);
            if (await expireStaleComputerControl(this.deps, bot.computer)) {
              bot = await repos.getBot(actor, scope.botId);
            }
            const computer = bot.computer;
            if (
              !computer ||
              computer.id !== scope.computerId ||
              bot.screenGeneration !== scope.botGeneration ||
              computer.screenGeneration !== scope.computerGeneration ||
              computer.providerRef !== scope.providerRef ||
              computer.state !== "running"
            ) {
              return null;
            }
            return computer;
          });
          if (!valid) {
            abortFatal("unavailable", COMPUTER_SCREEN_UNAVAILABLE, 4008);
            return false;
          }
          latestComputer = valid;
          lastScopeCheckAt = Date.now();
          return true;
        } catch (error) {
          if (error instanceof IsolationError) {
            abortFatal("unavailable", COMPUTER_SCREEN_UNAVAILABLE, 4008);
            return false;
          }
          return false;
        } finally {
          scopeRefreshPromise = null;
        }
      })();
      return scopeRefreshPromise;
    };

    const waitCapacity = async (): Promise<boolean> => {
      while (!stopped && ws.readyState === WebSocket.OPEN) {
        if (ws.bufferedAmount > MAX_SLOW_CONSUMER_BYTES) {
          void shutdown(1008, "Slow consumer");
          return false;
        }
        if (
          pendingAcks.size < MAX_IN_FLIGHT_FRAMES &&
          ws.bufferedAmount <= MAX_BUFFERED_AMOUNT_BYTES
        ) {
          return true;
        }
        const waited = await new Promise<"woken" | "timeout">((resolve) => {
          const timer = setTimeout(() => {
            if (capacityWake === onWake) capacityWake = null;
            resolve("timeout");
          }, 4_000);
          timer.unref?.();
          const onWake = () => {
            clearTimeout(timer);
            resolve("woken");
          };
          capacityWake = onWake;
        });
        if (waited === "timeout" && ws.bufferedAmount <= MAX_BUFFERED_AMOUNT_BYTES) {
          // Recover if an ack frame was lost rather than wedging the stream indefinitely.
          pendingAcks.clear();
          return !stopped && ws.readyState === WebSocket.OPEN;
        }
      }
      return false;
    };

    const waitDelay = (ms: number) =>
      new Promise<void>((resolve) => {
        if (stopped || ms <= 0) {
          resolve();
          return;
        }
        const timer = setTimeout(() => {
          if (framePoke === onPoke) framePoke = null;
          resolve();
        }, ms);
        timer.unref?.();
        const onPoke = () => {
          clearTimeout(timer);
          resolve();
        };
        framePoke = onPoke;
      });

    const waitForPendingInputs = () =>
      new Promise<void>((resolve) => {
        if (stopped || pendingInputs === 0) {
          resolve();
          return;
        }
        const timer = setTimeout(() => {
          if (inputIdleWake === onDone) inputIdleWake = null;
          resolve();
        }, INPUT_PRIORITY_WAIT_MS);
        timer.unref?.();
        const onDone = () => {
          clearTimeout(timer);
          resolve();
        };
        inputIdleWake = onDone;
      });

    const handleClientMessage = (msg: ComputerStreamClientMessage) => {
      if (stopped) return;
      if (msg.type === "ack") {
        if (pendingAcks.delete(msg.id)) wakeCapacity();
        return;
      }
      if (msg.type === "flush") {
        inputChain = inputChain.then(async () => {
          if (stopped) {
            sendJson({ type: "ack", seq: msg.seq, ok: false, error: "Stream closed." });
            return;
          }
          await flushTeachBuffer();
          sendJson({ type: "ack", seq: msg.seq, ok: true });
        });
        return;
      }

      const mappedEvents = msg.events.map(toTeachInput);
      pendingInputs += 1;
      inputChain = inputChain.then(async () => {
        try {
          if (stopped || permission?.signal.aborted) {
            sendJson({ type: "ack", seq: msg.seq, ok: false, error: "Stream closed." });
            return;
          }
          if (!(await verifyScope(true)) || !latestComputer) {
            sendJson({ type: "ack", seq: msg.seq, ok: false, error: COMPUTER_SCREEN_UNAVAILABLE });
            return;
          }
          const computer = latestComputer;
          if (!hasActiveComputerControl(computer) || computer.controlBotId !== scope.botId) {
            sendJson({ type: "ack", seq: msg.seq, ok: false, error: "Take control first." });
            return;
          }

          const activeSkill = await runAsTenant(actor, () =>
            getActiveTeachingSession(this.deps.prisma, actor.spaceId, scope.botId, actor.userId),
          );
          if (activeSkill?.expiresAt && activeSkill.expiresAt.getTime() <= Date.now()) {
            await flushTeachBuffer(activeSkill.id);
            await runAsTenant(actor, () =>
              expireTaughtSkillTeaching(
                {
                  prisma: this.deps.prisma,
                  events: this.deps.events,
                  jobs: this.deps.jobs,
                  sandbox: this.deps.sandbox,
                },
                activeSkill.id,
              ),
            );
            sendJson({ type: "ack", seq: msg.seq, ok: true, stale: true });
            return;
          }

          const now = Date.now();
          const baseTime = new Date(now).toISOString();
          const desktopCtx = await runAsTenant(actor, () =>
            computerScreenContext(
              this.deps.prisma,
              actor,
              computer.id,
              scope.botId,
              "stream.input",
            ),
          );

          let index = 0;
          let stale = false;
          while (index < mappedEvents.length) {
            const event = mappedEvents[index]!;
            if (event.sensitive) {
              await flushTeachBuffer();
              const freshSkill = await runAsTenant(actor, () =>
                getActiveTeachingSession(
                  this.deps.prisma,
                  actor.spaceId,
                  scope.botId,
                  actor.userId,
                ),
              );
              if (event.skillId && freshSkill?.id !== event.skillId) {
                stale = true;
                index += 1;
                continue;
              }
              if (freshSkill?.expiresAt && freshSkill.expiresAt.getTime() <= Date.now()) {
                await runAsTenant(actor, () =>
                  expireTaughtSkillTeaching(
                    {
                      prisma: this.deps.prisma,
                      events: this.deps.events,
                      jobs: this.deps.jobs,
                      sandbox: this.deps.sandbox,
                    },
                    freshSkill.id,
                  ),
                );
                stale = true;
                index += 1;
                continue;
              }
              await applyTeachingDesktopInput(this.deps.sandbox, computer, event, desktopCtx);
              if (freshSkill) {
                const outcome = await runAsTenant(actor, () =>
                  appendTeachingInputBatch(
                    {
                      prisma: this.deps.prisma,
                      events: this.deps.events,
                      jobs: this.deps.jobs,
                      sandbox: this.deps.sandbox,
                    },
                    freshSkill.id,
                    [toTeachRecordingEvent(event, baseTime)],
                  ),
                );
                if (outcome === "stale") stale = true;
              }
              index += 1;
              continue;
            }

            const segment: TeachComputerInput[] = [];
            while (index < mappedEvents.length && !mappedEvents[index]!.sensitive) {
              segment.push(mappedEvents[index]!);
              index += 1;
            }
            const collapsed = collapsePrintableDesktopInputs(segment);
            for (const step of collapsed) {
              await applyTeachingDesktopInput(this.deps.sandbox, computer, step, desktopCtx);
            }
            if (activeSkill) {
              const recordedEvents = segment.map((item, offset) =>
                toTeachRecordingEvent(item, new Date(now + offset).toISOString()),
              );
              enqueueTeachEvents(activeSkill.id, recordedEvents);
            }
          }

          lastInputAt = Date.now();
          if (Date.now() - lastKeepAwakeAt >= KEEP_AWAKE_INTERVAL_MS) {
            lastKeepAwakeAt = Date.now();
            await runAsTenant(actor, () => keepComputerAwake(this.deps, computer.id)).catch(
              () => undefined,
            );
          }
          sendJson({ type: "ack", seq: msg.seq, ok: true, ...(stale ? { stale: true } : {}) });
        } catch (error) {
          sendJson({
            type: "ack",
            seq: msg.seq,
            ok: false,
            error: error instanceof Error ? error.message.slice(0, 200) : "Computer input failed.",
          });
        } finally {
          pendingInputs = Math.max(0, pendingInputs - 1);
          if (pendingInputs === 0) {
            wakeInputIdle();
            pokeFrameLoop();
          }
        }
      });
    };

    const runFrameLoop = async () => {
      let delayMs = activeIntervalMs;
      while (!stopped && ws.readyState === WebSocket.OPEN) {
        if (!(await waitCapacity())) break;
        if (!(await verifyScope(false)) || !latestComputer) break;
        if (pendingInputs > 0) {
          await waitForPendingInputs();
          if (stopped || ws.readyState !== WebSocket.OPEN) break;
        }
        const currentComputer = latestComputer;
        try {
          const adapter = await runAsTenant(actor, () =>
            computerScreenContext(
              this.deps.prisma,
              actor,
              currentComputer.id,
              scope.botId,
              "stream.frame",
            ),
          );
          const signal = AbortSignal.any([stopController.signal, adapter.signal]);
          if (signal.aborted) break;
          const capture = requestDeadline(
            FRAME_CAPTURE_TIMEOUT_MS,
            "The screen did not respond.",
            signal,
          );
          const observation = await withAbort(
            this.deps.sandbox.observe(toComputerRef(currentComputer), {
              ...adapter,
              signal: capture.signal,
            }),
            capture.signal,
          ).finally(capture.dispose);
          if (stopped || ws.readyState !== WebSocket.OPEN) break;

          const rawHash = createHash("sha256")
            .update(scopeDigestKey)
            .update(observation.mimeType)
            .update(`${observation.width}x${observation.height}`)
            .update(observation.image)
            .digest("hex");

          if (rawHash !== lastSentRawHash) {
            const encoded = await encodeComputerStreamImage(observation);
            if (!encoded) {
              abortFatal("unavailable", "Could not load the desktop.", 4008);
              break;
            }
            if (!(await verifyScope(false))) break;
            if (stopped || ws.readyState !== WebSocket.OPEN) break;
            const frame = encodeComputerStreamFrame(
              {
                id: rawHash,
                capturedAt: observation.capturedAt,
                mimeType: encoded.mimeType,
                width: observation.width,
                height: observation.height,
              },
              encoded.bytes,
            );
            pendingAcks.add(rawHash);
            lastSentRawHash = rawHash;
            ws.send(Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength), {
              binary: true,
            });
            delayMs = activeIntervalMs;
          } else if (Date.now() - lastInputAt < 600) {
            delayMs = activeIntervalMs;
          } else {
            delayMs = Math.min(idleIntervalMs, Math.round(delayMs * 1.5));
          }

          if (Date.now() - lastKeepAwakeAt >= KEEP_AWAKE_INTERVAL_MS) {
            lastKeepAwakeAt = Date.now();
            await runAsTenant(actor, () => keepComputerAwake(this.deps, currentComputer.id)).catch(
              () => undefined,
            );
          }
        } catch (error) {
          if (stopped) break;
          if (isSandboxGoneError(error) || isComputerScreenUnavailable(error)) {
            abortFatal("unavailable", COMPUTER_SCREEN_UNAVAILABLE, 4008);
            break;
          }
          delayMs = idleIntervalMs;
        }
        await waitDelay(delayMs);
      }
    };

    const connection: ActiveConnection = {
      botId: scope.botId,
      flushSkill: async (skillId?: string) => {
        await inputChain.catch(() => undefined);
        await flushTeachBuffer(skillId);
      },
      close: (code, reason) => shutdown(code, reason),
    };
    this.connections.add(connection);

    permission?.signal.addEventListener("abort", onPermissionAbort, { once: true });

    ws.on("message", (data, isBinary) => {
      if (isBinary || stopped) return;
      try {
        const raw = typeof data === "string" ? data : data.toString("utf8");
        const parsed = ComputerStreamClientMessageSchema.safeParse(JSON.parse(raw));
        if (!parsed.success) return;
        handleClientMessage(parsed.data);
      } catch {
        // Ignore malformed JSON frames cleanly.
      }
    });

    ws.on("error", () => {
      void shutdown(1011, "Socket error");
    });

    const loopPromise = runFrameLoop();
    ws.once("close", () => {
      stopped = true;
      stopController.abort();
      wakeCapacity();
      pokeFrameLoop();
      wakeInputIdle();
      disposePermission();
      void inputChain
        .catch(() => undefined)
        .then(() => flushTeachBuffer())
        .finally(() => {
          this.connections.delete(connection);
        });
    });

    const fallbackDimensions = computerScreenSize(initial.computer.kind);
    sendJson({
      type: "ready",
      botId: scope.botId,
      width: fallbackDimensions.width,
      height: fallbackDimensions.height,
      interactive:
        hasActiveComputerControl(initial.computer) && initial.computer.controlBotId === scope.botId,
      recordingSkillId: initial.activeSkillId,
    });
    void loopPromise;
  }

  async flushSkill(skillId: string): Promise<void> {
    await Promise.allSettled(
      [...this.connections].map((connection) => connection.flushSkill(skillId)),
    );
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled(
      [...this.connections].map((connection) => connection.close(1001, "Server shutdown")),
    );
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}
