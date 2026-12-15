// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { createHash, generateKeyPairSync, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Duplex } from "node:stream";
import { connect } from "node:tls";
import { deflateSync } from "node:zlib";
import { InstallationTransport } from "@orkbot/adapters/installation-transport";
import { createInstallationTlsIdentity, installationTlsName } from "@orkbot/auth/installation-tls";
import type { ComputerStreamServerMessage } from "@orkbot/contracts";
import {
  COMPUTER_STREAM_PATH,
  decodeComputerStreamFrame,
  INSTALLATION_TRANSPORT_PATH,
} from "@orkbot/contracts";
import { buildPlaybookFromRecording } from "@orkbot/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWebSocketStream, WebSocket } from "ws";
import { stopTeachingSession } from "../agents/taught-skills.js";
import { ComputerStreamHub } from "./computer-stream.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.byteLength, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBytes, data, crcBuf]);
}

function solidPng1x1(r: number, g: number, b: number): Uint8Array {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rawScanline = Buffer.from([0, r, g, b]);
  const idat = deflateSync(rawScanline);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function createHarness(options: { authenticated?: boolean; centralAborted?: boolean } = {}) {
  const actor = {
    spaceId: "space-1",
    userId: "user-1",
    role: "owner",
    sharedWorkspace: false,
  } as const;

  const state = {
    bot: {
      id: "bot-1",
      name: "Helper",
      spaceId: "space-1",
      userId: "user-1",
      archivedAt: null as Date | null,
      screenGeneration: 1,
      computerId: "computer-1",
      thread: { id: "thread-1", nextEventSeq: 1 },
      computer: {
        id: "computer-1",
        homeKey: "bot-1",
        kind: "docker",
        scope: "dedicated",
        providerRef: "sandbox-1",
        state: "running",
        screenGeneration: 1,
        controlHolder: "none" as "none" | "user" | "bot",
        controlBotId: null as string | null,
        controlLeaseId: null as string | null,
        controlLeaseExpiresAt: null as Date | null,
        controlRunId: null as string | null,
        runningSince: new Date(),
      },
    },
    skill: null as {
      id: string;
      spaceId: string;
      botId: string;
      userId: string;
      name: string;
      goal: string;
      status: string;
      playbook: unknown;
      recording: { events: unknown[]; snapshots: unknown[]; controlLeaseId?: string };
      startedAt: Date | null;
      expiresAt: Date | null;
      stoppedAt: Date | null;
      createdAt: Date;
      updatedAt: Date;
    } | null,
    currentImage: solidPng1x1(10, 20, 30),
    frameCount: 0,
  };

  const permissionController = new AbortController();
  if (options.centralAborted) permissionController.abort();
  const permission = {
    signal: permissionController.signal,
    dispose: vi.fn(),
  };

  const sandboxInputs: unknown[] = [];
  const sandbox = {
    describe: vi.fn(() => ({
      id: "docker",
      capabilities: { provisioning: true, graphical: true, takeover: true, pty: false },
    })),
    observe: vi.fn(async () => ({
      frameId: `frame-${++state.frameCount}`,
      capturedAt: new Date().toISOString(),
      mimeType: "image/png" as const,
      image: state.currentImage,
      width: 1,
      height: 1,
    })),
    sendInput: vi.fn(async (_ref, input) => {
      sandboxInputs.push(input);
    }),
    act: vi.fn(async (_ref, req) => {
      sandboxInputs.push(req);
    }),
    setScreenControl: vi.fn(async () => undefined),
  };

  const tx = {
    $executeRaw: vi.fn(async () => 0),
    taughtSkill: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        state.skill?.id === where.id ? state.skill : null,
      ),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => {
        if (state.skill?.id !== where.id) throw new Error("not found");
        return state.skill;
      }),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          if (state.skill?.id !== where.id) throw new Error("not found");
          state.skill = { ...state.skill, ...data } as typeof state.skill;
          return state.skill;
        },
      ),
    },
    bot: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === state.bot.id ? state.bot : null,
      ),
    },
    thread: {
      update: vi.fn(async () => ({ nextEventSeq: ++state.bot.thread.nextEventSeq })),
    },
    message: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async () => ({ id: "msg-1" })),
    },
    event: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "ev-1",
        seq: state.bot.thread.nextEventSeq,
        createdAt: new Date(),
        ...data,
      })),
    },
  };

  const prisma = {
    $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    bot: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; archivedAt?: null } }) => {
        if (where.id !== state.bot.id) return null;
        if (where.archivedAt === null && state.bot.archivedAt !== null) return null;
        return state.bot;
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === state.bot.id ? state.bot : null,
      ),
    },
    computer: {
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    computerExecutionLease: {
      findUnique: vi.fn(async () => null),
    },
    taughtSkill: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if (!state.skill) return null;
        if (where.id && state.skill.id !== where.id) return null;
        if (where.botId && state.skill.botId !== where.botId) return null;
        if (where.status && state.skill.status !== where.status) return null;
        return state.skill;
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        state.skill?.id === where.id ? state.skill : null,
      ),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => {
        if (state.skill?.id !== where.id) throw new Error("not found");
        return state.skill;
      }),
    },
  };

  const jobs = { enqueue: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined) };
  const events = {
    append: vi.fn(async () => undefined),
    notify: vi.fn(async () => undefined),
    finalizeComputerControlRelease: vi.fn(async () => undefined),
  };

  const hub = new ComputerStreamHub({
    prisma: prisma as never,
    events: events as never,
    jobs: jobs as never,
    sandbox: sandbox as never,
    requestSession: async (request) => {
      if (options.authenticated === false) return null;
      if (request.headers.get("authorization") === "Bearer bad") return null;
      return {
        actor: actor as never,
        central: { sessionId: "sess-1", userId: actor.userId, spaceId: actor.spaceId } as never,
      };
    },
    workspaceAuthority: {
      watchSession: async () => permission as never,
    },
    trustedOrigin: (origin) => origin === "orkbot://" || origin === "https://app.example",
    activeIntervalMs: 10,
    idleIntervalMs: 30,
    scopeRecheckMs: 25,
  });

  return {
    actor,
    state,
    prisma,
    tx,
    jobs,
    events,
    sandbox,
    sandboxInputs,
    permission,
    permissionController,
    hub,
  };
}

function createMessageQueue(ws: WebSocket) {
  const queue: Array<{ data: Buffer; isBinary: boolean }> = [];
  const waiters: Array<(item: { data: Buffer; isBinary: boolean }) => void> = [];
  ws.on("message", (data, isBinary) => {
    const item = {
      data: Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer),
      isBinary,
    };
    const next = waiters.shift();
    if (next) next(item);
    else queue.push(item);
  });
  const nextMessage = (timeoutMs = 3_000) =>
    new Promise<{ data: Buffer; isBinary: boolean }>((resolve, reject) => {
      const queued = queue.shift();
      if (queued) {
        resolve(queued);
        return;
      }
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(onMsg);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error("Timed out waiting for WebSocket message"));
      }, timeoutMs);
      const onMsg = (item: { data: Buffer; isBinary: boolean }) => {
        clearTimeout(timer);
        resolve(item);
      };
      waiters.push(onMsg);
    });
  const nextJson = async <T = ComputerStreamServerMessage>() => {
    while (true) {
      const msg = await nextMessage();
      if (!msg.isBinary) return JSON.parse(msg.data.toString("utf8")) as T;
    }
  };
  const nextBinary = async () => {
    while (true) {
      const msg = await nextMessage();
      if (msg.isBinary) return msg.data;
    }
  };
  return { nextMessage, nextJson, nextBinary };
}

describe("ComputerStreamHub", () => {
  it("rejects unauthenticated, unknown-bot, non-running, and untrusted-origin upgrades", async () => {
    const h = createHarness();
    const server = createServer();
    server.on("upgrade", h.hub.handleUpgrade);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    cleanups.push(async () => {
      await h.hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const port = (server.address() as { port: number }).port;
    const base = `ws://127.0.0.1:${port}${COMPUTER_STREAM_PATH}`;

    // Untrusted origin -> 403
    {
      const ws = new WebSocket(`${base}?botId=bot-1`, { origin: "https://evil.example" });
      ws.on("error", () => undefined);
      const [, res] = await once(ws, "unexpected-response");
      expect(res.statusCode).toBe(403);
      res.resume();
    }

    // Bad session bearer -> 401
    {
      const ws = new WebSocket(`${base}?botId=bot-1`, {
        origin: "orkbot://",
        headers: { authorization: "Bearer bad" },
      });
      ws.on("error", () => undefined);
      const [, res] = await once(ws, "unexpected-response");
      expect(res.statusCode).toBe(401);
      res.resume();
    }

    // Unknown bot -> 404
    {
      const ws = new WebSocket(`${base}?botId=other-bot`, { origin: "orkbot://" });
      ws.on("error", () => undefined);
      const [, res] = await once(ws, "unexpected-response");
      expect(res.statusCode).toBe(404);
      res.resume();
    }

    // Stopped computer -> 409
    h.state.bot.computer.state = "stopped";
    {
      const ws = new WebSocket(`${base}?botId=bot-1`, { origin: "orkbot://" });
      ws.on("error", () => undefined);
      const [, res] = await once(ws, "unexpected-response");
      expect(res.statusCode).toBe(409);
      res.resume();
    }
  });

  it("streams deduplicated binary frames with backpressure ack and server-side view-only enforcement", async () => {
    const h = createHarness();
    const server = createServer();
    server.on("upgrade", h.hub.handleUpgrade);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    cleanups.push(async () => {
      await h.hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const port = (server.address() as { port: number }).port;

    const ws = new WebSocket(`ws://127.0.0.1:${port}${COMPUTER_STREAM_PATH}?botId=bot-1`, {
      origin: "orkbot://",
    });
    cleanups.push(() => {
      ws.terminate();
    });
    const q = createMessageQueue(ws);
    await once(ws, "open");

    const ready = await q.nextJson();
    expect(ready).toMatchObject({ type: "ready", botId: "bot-1", interactive: false });

    const frame1Bytes = await q.nextBinary();
    const frame1 = decodeComputerStreamFrame(frame1Bytes);
    expect(frame1).not.toBeNull();
    expect(frame1?.meta.mimeType).toBe("image/png");
    ws.send(JSON.stringify({ type: "ack", id: frame1!.meta.id }));

    // View-only mode must refuse input without calling sandbox.
    ws.send(
      JSON.stringify({
        type: "input",
        seq: 1,
        events: [{ kind: "pointer", x: 10, y: 20, type: "click", button: "left" }],
      }),
    );
    expect(await q.nextJson()).toEqual({
      type: "ack",
      seq: 1,
      ok: false,
      error: "Take control first.",
    });
    expect(h.sandboxInputs).toHaveLength(0);

    // Grant control and change screen image; verify input executes and triggers fresh frame.
    h.state.bot.computer.controlHolder = "user";
    h.state.bot.computer.controlBotId = "bot-1";
    h.state.bot.computer.controlLeaseId = "lease-1";
    h.state.bot.computer.controlLeaseExpiresAt = new Date(Date.now() + 60_000);
    h.state.currentImage = solidPng1x1(250, 100, 50);

    ws.send(
      JSON.stringify({
        type: "input",
        seq: 2,
        events: [{ kind: "key", key: "Enter" }],
      }),
    );
    expect(await q.nextJson()).toEqual({ type: "ack", seq: 2, ok: true });
    expect(h.sandboxInputs).toEqual([{ kind: "key", key: "Return" }]);

    const frame2 = decodeComputerStreamFrame(await q.nextBinary());
    expect(frame2?.meta.id).not.toBe(frame1?.meta.id);
    ws.send(JSON.stringify({ type: "ack", id: frame2!.meta.id }));

    // Releasing control immediately revokes input acceptance on the still-open WS.
    h.state.bot.computer.controlHolder = "none";
    h.state.bot.computer.controlBotId = null;
    h.state.bot.computer.controlLeaseId = null;
    ws.send(
      JSON.stringify({
        type: "input",
        seq: 3,
        events: [{ kind: "key", key: "Enter" }],
      }),
    );
    expect(await q.nextJson()).toEqual({
      type: "ack",
      seq: 3,
      ok: false,
      error: "Take control first.",
    });
    expect(h.sandboxInputs).toHaveLength(1);
  });

  it("closes immediately on screen generation rotation or central permission abort", async () => {
    // 1. Screen generation change
    {
      const h = createHarness();
      const server = createServer();
      server.on("upgrade", h.hub.handleUpgrade);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      cleanups.push(async () => {
        await h.hub.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      });
      const port = (server.address() as { port: number }).port;
      const ws = new WebSocket(`ws://127.0.0.1:${port}${COMPUTER_STREAM_PATH}?botId=bot-1`, {
        origin: "orkbot://",
      });
      const q = createMessageQueue(ws);
      await once(ws, "open");
      await q.nextJson();
      await q.nextBinary();

      const closed = once(ws, "close");
      h.state.bot.screenGeneration = 2;
      const msg = await q.nextJson();
      expect(msg).toMatchObject({ type: "error", code: "unavailable" });
      await closed;
    }

    // 2. Central workspace permission abort
    {
      const h = createHarness();
      const server = createServer();
      server.on("upgrade", h.hub.handleUpgrade);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      cleanups.push(async () => {
        await h.hub.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      });
      const port = (server.address() as { port: number }).port;
      const ws = new WebSocket(`ws://127.0.0.1:${port}${COMPUTER_STREAM_PATH}?botId=bot-1`, {
        origin: "orkbot://",
      });
      const q = createMessageQueue(ws);
      await once(ws, "open");
      await q.nextJson();

      const closed = once(ws, "close");
      h.permissionController.abort();
      const msg = await q.nextJson();
      expect(msg).toMatchObject({ type: "error", code: "forbidden" });
      await closed;
      expect(h.permission.dispose).toHaveBeenCalled();
    }
  });

  it("coalesces typed teach keys into one sandbox call, flushes cleanly on stopTeachingSession, and enforces sensitive skillId", async () => {
    const h = createHarness();
    h.state.bot.computer.controlHolder = "user";
    h.state.bot.computer.controlBotId = "bot-1";
    h.state.bot.computer.controlLeaseId = "lease-1";
    h.state.bot.computer.controlLeaseExpiresAt = new Date(Date.now() + 60_000);
    h.state.skill = {
      id: "skill-1",
      spaceId: "space-1",
      botId: "bot-1",
      userId: "user-1",
      name: "",
      goal: "Type credentials",
      status: "recording",
      playbook: {},
      recording: { events: [], snapshots: [], controlLeaseId: "lease-1" },
      startedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      stoppedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const server = createServer();
    server.on("upgrade", h.hub.handleUpgrade);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    cleanups.push(async () => {
      await h.hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const port = (server.address() as { port: number }).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}${COMPUTER_STREAM_PATH}?botId=bot-1`, {
      origin: "orkbot://",
    });
    cleanups.push(() => {
      ws.terminate();
    });
    const q = createMessageQueue(ws);
    await once(ws, "open");
    const ready = await q.nextJson();
    expect(ready).toMatchObject({ type: "ready", interactive: true, recordingSkillId: "skill-1" });

    // Send 5 printable keys in one WS batch: sandbox receives ONE collapsed clipboard call,
    // while recording keeps individual key events so buildPlaybookFromRecording yields Type "hello".
    ws.send(
      JSON.stringify({
        type: "input",
        seq: 1,
        events: ["h", "e", "l", "l", "o"].map((key) => ({ kind: "key" as const, key })),
      }),
    );
    expect(await q.nextJson()).toEqual({ type: "ack", seq: 1, ok: true });
    expect(h.sandboxInputs).toEqual([{ kind: "clipboard", text: "hello" }]);
    // Wait: events are still buffered until debounce/flush — DB transaction hasn't run yet.
    expect(h.tx.taughtSkill.update).not.toHaveBeenCalled();

    // Protected input bound to wrong skillId must be dropped as stale without touching sandbox.
    ws.send(
      JSON.stringify({
        type: "input",
        seq: 2,
        events: [
          { kind: "clipboard", text: "wrong-secret", sensitive: true, skillId: "skill-other" },
        ],
      }),
    );
    expect(await q.nextJson()).toEqual({ type: "ack", seq: 2, ok: true, stale: true });
    expect(h.sandboxInputs).toHaveLength(1);

    // Protected input bound to the active skillId executes and is redacted in DB.
    ws.send(
      JSON.stringify({
        type: "input",
        seq: 3,
        events: [{ kind: "clipboard", text: "my-secret", sensitive: true, skillId: "skill-1" }],
      }),
    );
    expect(await q.nextJson()).toEqual({ type: "ack", seq: 3, ok: true });
    expect(h.sandboxInputs).toEqual([
      { kind: "clipboard", text: "hello" },
      { kind: "clipboard", text: "my-secret", sensitive: true },
    ]);

    // Queue another key right before stopping, without sending explicit client `flush`:
    // stopTeachingSession -> flushTeachingStream MUST flush it before computing the playbook!
    ws.send(
      JSON.stringify({
        type: "input",
        seq: 4,
        events: [{ kind: "key", key: "!" }],
      }),
    );
    expect(await q.nextJson()).toEqual({ type: "ack", seq: 4, ok: true });

    const stopped = await stopTeachingSession(
      {
        prisma: h.prisma as never,
        events: h.events as never,
        jobs: h.jobs as never,
        sandbox: h.sandbox as never,
        home: {} as never,
        dataDir: "/tmp",
        flushTeachingStream: (skillId) => h.hub.flushSkill(skillId),
      },
      h.actor as never,
      "skill-1",
    );

    expect(stopped.status).toBe("draft");
    expect(JSON.stringify(stopped)).not.toContain("my-secret");
    expect(stopped.playbook.steps).toContain('Type "hello".');
    expect(stopped.playbook.steps).toContain('Type "!".');
    expect(stopped.playbook.steps).toContain("Paste or type: [redacted input].");
    expect(buildPlaybookFromRecording("Type credentials", stopped.recording.events).steps).toEqual(
      stopped.playbook.steps,
    );
  });

  it("tunnels cleanly through InstallationTransport TLS 1.3 inner WebSocket upgrade", async () => {
    const h = createHarness();
    const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const fingerprint = createHash("sha256")
      .update(keys.publicKey.export({ format: "der", type: "spki" }))
      .digest("hex");
    const identity = {
      ...(await createInstallationTlsIdentity(keys.privateKey, fingerprint)),
      serverId: "10000000-0000-4000-8000-000000000001",
      bindingVersion: 1,
      keyFingerprint: fingerprint,
    };

    const transport = new InstallationTransport({
      origin: "https://server.example",
      identity: async () => identity,
      listener: (_req, res) => {
        res.writeHead(404).end();
      },
      upgrade: (req, socket, head) => {
        if (h.hub.accepts(req)) h.hub.handleUpgrade(req, socket as Duplex, head);
        else socket.destroy();
      },
    });
    const server = createServer();
    server.on("upgrade", transport.handleUpgrade);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    cleanups.push(async () => {
      await h.hub.close();
      transport.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const port = (server.address() as { port: number }).port;

    const outer = new WebSocket(`ws://127.0.0.1:${port}${INSTALLATION_TRANSPORT_PATH}`, {
      origin: "orkbot://",
      perMessageDeflate: false,
      maxPayload: 256 * 1024,
    });
    cleanups.push(() => {
      outer.terminate();
    });
    const [rawIdentity] = await once(outer, "message");
    const envelope = JSON.parse(rawIdentity.toString());
    const certificate = new X509Certificate(Buffer.from(envelope.certificate, "base64"));
    const tlsSocket = connect({
      socket: createWebSocketStream(outer, { highWaterMark: 64 * 1024 }),
      ca: certificate.toString(),
      servername: installationTlsName(fingerprint),
      minVersion: "TLSv1.3",
      maxVersion: "TLSv1.3",
      ALPNProtocols: ["http/1.1"],
    });
    tlsSocket.on("error", () => tlsSocket.destroy());
    cleanups.push(() => {
      tlsSocket.destroy();
    });
    await once(tlsSocket, "secureConnect");

    const inner = new WebSocket(`ws://server.example${COMPUTER_STREAM_PATH}?botId=bot-1`, {
      createConnection: () => tlsSocket,
      origin: "orkbot://",
    });
    cleanups.push(() => {
      inner.terminate();
    });
    const q = createMessageQueue(inner);
    await once(inner, "open");
    const ready = await q.nextJson();
    expect(ready).toMatchObject({ type: "ready", botId: "bot-1" });
    const frame = decodeComputerStreamFrame(await q.nextBinary());
    expect(frame?.meta.width).toBe(1);
    expect(frame?.meta.height).toBe(1);
  });

  it("defers starting a new observe frame capture while WebSocket input is in flight and wakes immediately afterward", async () => {
    const h = createHarness();
    h.state.bot.computer.controlHolder = "user";
    h.state.bot.computer.controlBotId = "bot-1";
    h.state.bot.computer.controlLeaseId = "lease-1";
    h.state.bot.computer.controlLeaseExpiresAt = new Date(Date.now() + 60_000);

    let releaseObserve1!: () => void;
    const observe1Gate = new Promise<void>((resolve) => {
      releaseObserve1 = resolve;
    });
    let observe1Entered!: () => void;
    const onObserve1Entered = new Promise<void>((resolve) => {
      observe1Entered = resolve;
    });
    let releaseInput!: () => void;
    const inputGate = new Promise<void>((resolve) => {
      releaseInput = resolve;
    });
    let inputEntered!: () => void;
    const onInputEntered = new Promise<void>((resolve) => {
      inputEntered = resolve;
    });

    h.sandbox.observe.mockImplementation(async () => {
      const count = ++h.state.frameCount;
      if (count === 1) {
        observe1Entered();
        await observe1Gate;
      }
      return {
        frameId: `frame-${count}`,
        capturedAt: new Date().toISOString(),
        mimeType: "image/png" as const,
        image: h.state.currentImage,
        width: 1,
        height: 1,
      };
    });
    h.sandbox.sendInput.mockImplementation(async (_ref, input) => {
      h.sandboxInputs.push(input);
      inputEntered();
      await inputGate;
    });

    const server = createServer();
    server.on("upgrade", h.hub.handleUpgrade);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    cleanups.push(async () => {
      await h.hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const port = (server.address() as { port: number }).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}${COMPUTER_STREAM_PATH}?botId=bot-1`, {
      origin: "orkbot://",
    });
    cleanups.push(() => {
      ws.terminate();
    });
    const q = createMessageQueue(ws);
    await once(ws, "open");
    await q.nextJson();
    await onObserve1Entered;

    ws.send(
      JSON.stringify({
        type: "input",
        seq: 1,
        events: [{ kind: "key", key: "a" }],
      }),
    );
    await onInputEntered;

    // Finish frame 1 while input is still in flight; frame 2 observe must wait for the input.
    releaseObserve1();
    const frame1 = decodeComputerStreamFrame(await q.nextBinary());
    expect(frame1?.meta.id).toBeTruthy();
    ws.send(JSON.stringify({ type: "ack", id: frame1!.meta.id }));

    await new Promise((resolve) => setTimeout(resolve, 35));
    expect(h.sandbox.observe).toHaveBeenCalledTimes(1);

    h.state.currentImage = solidPng1x1(40, 50, 60);
    releaseInput();
    expect(await q.nextJson()).toEqual({ type: "ack", seq: 1, ok: true });
    await vi.waitFor(() => {
      expect(h.sandbox.observe).toHaveBeenCalledTimes(2);
    });
    const frame2 = decodeComputerStreamFrame(await q.nextBinary());
    expect(frame2?.meta.id).not.toBe(frame1?.meta.id);
  });
});
