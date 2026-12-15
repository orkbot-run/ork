// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { createHash, generateKeyPairSync, X509Certificate } from "node:crypto";
import { EventEmitter, once } from "node:events";
import type { IncomingMessage } from "node:http";
import { Agent, createServer, request } from "node:http";
import type { Duplex } from "node:stream";
import type { TLSSocket } from "node:tls";
import { connect } from "node:tls";
import { createInstallationTlsIdentity, installationTlsName } from "@orkbot/auth/installation-tls";
import {
  INSTALLATION_TRANSPORT_PATH,
  installationTransportIdentitySchema,
} from "@orkbot/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createWebSocketStream, WebSocket, WebSocketServer } from "ws";
import { InstallationTransport } from "./installation-transport.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture(
  options: {
    unavailable?: boolean;
    bindingVersion?: number;
    upgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  } = {},
) {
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
  const calls: Array<{
    method: string;
    path: string;
    headers: Record<string, unknown>;
    remote: string | undefined;
    size: number;
  }> = [];
  const events = new EventEmitter();
  const clients: WebSocket[] = [];
  const adapter = new InstallationTransport({
    origin: "https://server.example",
    identity: async () => {
      if (options.unavailable) throw new Error("not paired");
      return { ...identity, bindingVersion: options.bindingVersion ?? identity.bindingVersion };
    },
    ...(options.upgrade ? { upgrade: options.upgrade } : {}),
    listener: async (req, res) => {
      res.once("close", () => events.emit("responseClosed"));
      const call = {
        method: req.method!,
        path: req.url!,
        headers: { ...req.headers },
        remote: req.socket.remoteAddress,
        size: 0,
      };
      calls.push(call);
      if (req.headers.authorization !== "Bearer test-product-token") {
        res.writeHead(401).end();
        return;
      }
      for await (const part of req) call.size += part.length;
      if (req.url === "/large") {
        res.writeHead(200).end(Buffer.alloc(2 * 1024 * 1024, 0x58));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: first\n\n");
      if (req.url === "/stream") return;
      res.end("data: done\n\n");
    },
  });
  const server = createServer();
  server.on("upgrade", adapter.handleUpgrade);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.push(async () => {
    adapter.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const port = (server.address() as { port: number }).port;
  return {
    adapter,
    server,
    identity,
    fingerprint,
    calls,
    events,
    clients,
    address: `ws://127.0.0.1:${port}${INSTALLATION_TRANSPORT_PATH}`,
  };
}

async function channel(
  f: Awaited<ReturnType<typeof fixture>>,
  options: { wrongPin?: boolean; tls12?: boolean; reuse?: boolean } = {},
) {
  const ws = new WebSocket(f.address, {
    origin: "orkbot://",
    headers: options.reuse ? { "x-ork-installation-channel": "sequential-v1" } : {},
    perMessageDeflate: false,
    maxPayload: 256 * 1024,
  });
  f.clients.push(ws);
  cleanup.push(() => {
    ws.terminate();
  });
  const [message, binary] = await once(ws, "message");
  expect(binary).toBe(false);
  const raw = JSON.parse(message.toString());
  expect(raw.protocol).toBe(
    options.reuse ? "ork-installation-tls-sequential-v1" : "ork-installation-tls-v1",
  );
  const envelope = installationTransportIdentitySchema.parse({
    ...raw,
    protocol: "ork-installation-tls-v1",
  });
  expect(envelope.serverId).toBe(f.identity.serverId);
  expect(envelope.bindingVersion).toBe(1);
  const certificate = new X509Certificate(Buffer.from(envelope.certificate, "base64"));
  const peerPin = createHash("sha256")
    .update(certificate.publicKey.export({ format: "der", type: "spki" }))
    .digest("hex");
  expect(peerPin).toBe(f.fingerprint);
  const socket = connect({
    socket: createWebSocketStream(ws, { highWaterMark: 64 * 1024 }),
    ca: certificate.toString(),
    servername: installationTlsName(options.wrongPin ? "0".repeat(64) : f.fingerprint),
    minVersion: options.tls12 ? "TLSv1.2" : "TLSv1.3",
    maxVersion: options.tls12 ? "TLSv1.2" : "TLSv1.3",
    ALPNProtocols: ["http/1.1"],
  });
  // A shutdown alert may finish after the outer WebSocket starts closing.
  // Keep an owner after HTTP/handshake listeners have detached; active requests still reject.
  socket.on("error", () => socket.destroy());
  cleanup.push(() => {
    socket.destroy();
  });
  return socket;
}

async function openResponse(
  socket: TLSSocket,
  headers: Record<string, string> = {},
  body?: Buffer,
  path = "/api/private",
  keepAliveAgent?: Agent,
) {
  const agent = keepAliveAgent ?? new Agent();
  agent.createConnection = () => socket;
  cleanup.push(() => {
    agent.destroy();
  });
  const result = request({
    hostname: "server.example",
    path,
    method: body ? "POST" : "GET",
    headers: {
      host: "server.example",
      origin: "orkbot://",
      authorization: "Bearer test-product-token",
      ...headers,
    },
    agent,
  });
  let received: IncomingMessage | undefined;
  result.once("response", (response) => {
    received = response;
  });
  // once(response) owns errors only until headers arrive. Preserve response failures
  // afterward, while a completed body may be followed by a harmless TLS close error.
  result.on("error", (error) => {
    if (received && !received.complete) received.destroy(error);
  });
  const ready = once(result, "response");
  if (body) {
    for (let offset = 0; offset < body.length; offset += 32 * 1024) {
      if (!result.write(body.subarray(offset, offset + 32 * 1024))) await once(result, "drain");
    }
  }
  result.end();
  const [response] = await ready;
  return response;
}

async function send(
  socket: TLSSocket,
  headers: Record<string, string> = {},
  body?: Buffer,
  path = "/api/private",
) {
  const response = await openResponse(socket, headers, body, path);
  let content = "";
  for await (const part of response) content += part;
  return { status: response.statusCode, content };
}

describe("installation transport", () => {
  it("negotiates sequential direct reuse and authenticates every request on one TLS channel", async () => {
    const options = { bindingVersion: 1 };
    const f = await fixture(options);
    const socket = await channel(f, { reuse: true });
    await once(socket, "secureConnect");
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    for (let index = 0; index < 3; index++) {
      const response = await openResponse(
        socket,
        index === 1 ? { authorization: "Bearer revoked" } : {},
        undefined,
        "/api/private",
        agent,
      );
      for await (const _part of response) {
        /* consume before releasing */
      }
      expect(response.statusCode).toBe(index === 1 ? 401 : 200);
      expect(response.headers.connection).toBe("keep-alive");
    }
    expect(f.clients).toHaveLength(1);
    expect(f.calls).toHaveLength(3);
    // An existing channel cannot carry requests after the paired binding changes.
    options.bindingVersion = 2;
    await expect(openResponse(socket, {}, undefined, "/api/private", agent)).rejects.toThrow();
    expect(f.calls).toHaveLength(3);
  });

  it("bounds a sequential channel to sixteen requests", async () => {
    const f = await fixture();
    const socket = await channel(f, { reuse: true });
    await once(socket, "secureConnect");
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    for (let index = 0; index < 16; index++) {
      const response = await openResponse(socket, {}, undefined, "/api/private", agent);
      for await (const _part of response) {
        /* bounded sequential consumption */
      }
      expect(response.statusCode).toBe(200);
      expect(response.headers.connection).toBe(index === 15 ? "close" : "keep-alive");
    }
    expect(f.calls).toHaveLength(16);
  });

  it("closes idle negotiated channels within the keepalive bound", async () => {
    const f = await fixture();
    const socket = await channel(f, { reuse: true });
    await once(socket, "secureConnect");
    const agent = new Agent({ keepAlive: true });
    const response = await openResponse(socket, {}, undefined, "/api/private", agent);
    for await (const _part of response) {
      /* finish before idle starts */
    }
    await once(f.clients[0]!, "close", { signal: AbortSignal.timeout(13_000) });
    expect(f.calls).toHaveLength(1);
  }, 15_000);

  it("refuses pipelining on negotiated sequential channels", async () => {
    const f = await fixture();
    const socket = await channel(f, { reuse: true });
    await once(socket, "secureConnect");
    const closed = once(f.clients[0]!, "close", { signal: AbortSignal.timeout(2_000) });
    const raw =
      "GET /api/private HTTP/1.1\r\nHost: server.example\r\nAuthorization: Bearer test-product-token\r\n\r\n";
    socket.write(raw + raw);
    await closed;
    expect(f.calls.length).toBeLessThanOrEqual(1);
  });

  it("serves normal authenticated HTTP over TLS 1.3 and opaque WebSocket bytes", async () => {
    const f = await fixture();
    const socket = await channel(f);
    await once(socket, "secureConnect");
    expect(socket.authorized).toBe(true);
    expect(socket.getProtocol()).toBe("TLSv1.3");
    const result = await send(socket, {}, Buffer.alloc(2 * 1024 * 1024, 0x42));
    expect(result).toEqual({ status: 200, content: "data: first\n\ndata: done\n\n" });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toMatchObject({
      method: "POST",
      path: "/api/private",
      size: 2 * 1024 * 1024,
    });
    expect(f.calls[0]!.headers.authorization).toBe("Bearer test-product-token");
    expect(f.calls[0]!.remote).toBeUndefined();
  });

  it("strips forwarding headers and preserves the product bearer", async () => {
    const f = await fixture();
    const socket = await channel(f);
    await once(socket, "secureConnect");
    await send(socket, {
      forwarded: "for=127.0.0.1",
      "x-forwarded-for": "127.0.0.1",
      "x-forwarded-host": "attacker.example",
      "x-real-ip": "127.0.0.1",
    });
    expect(f.calls[0]!.headers).not.toHaveProperty("forwarded");
    expect(f.calls[0]!.headers).not.toHaveProperty("x-forwarded-for");
    expect(f.calls[0]!.headers).not.toHaveProperty("x-forwarded-host");
    expect(f.calls[0]!.headers).not.toHaveProperty("x-real-ip");
    expect(f.calls[0]!.headers.authorization).toBe("Bearer test-product-token");
  });

  it("bounds encrypted frames when the application writes a large response at once", async () => {
    const f = await fixture();
    const socket = await channel(f);
    await once(socket, "secureConnect");
    const response = await openResponse(socket, {}, undefined, "/large");
    // Close the outer channel before HTTP's own end listener flushes TLS shutdown.
    response.prependOnceListener("end", () => f.clients[0]!.close());
    let content = "";
    for await (const part of response) content += part;
    expect(response.statusCode).toBe(200);
    expect(content).toBe("X".repeat(2 * 1024 * 1024));
  });

  it("closes the TLS client when its WebSocket closes before the TLS shutdown write", async () => {
    const f = await fixture();
    const socket = await channel(f);
    await once(socket, "secureConnect");
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    f.clients[0]!.close();
    socket.end();
    await closed;
    expect(socket.destroyed).toBe(true);
    expect(f.calls).toHaveLength(0);
  });

  it("rejects an active response when its channel fails after response headers", async () => {
    const f = await fixture();
    const socket = await channel(f);
    await once(socket, "secureConnect");
    const response = await openResponse(socket, {}, undefined, "/stream");
    const reading = (async () => {
      for await (const _part of response) {
        // Keep consuming the active response until cancellation rejects it.
      }
    })();
    const failed = expect(reading).rejects.toThrow();
    f.clients[0]!.close();
    socket.end();
    await failed;
    expect(f.calls).toHaveLength(1);
  });

  it("rejects a request whose channel closes before response headers", async () => {
    const f = await fixture();
    const socket = await channel(f);
    await once(socket, "secureConnect");
    f.adapter.close();
    await expect(send(socket)).rejects.toThrow();
  });

  it("refuses another logical origin before dispatching a request", async () => {
    const f = await fixture();
    const socket = await channel(f);
    await once(socket, "secureConnect");
    expect((await send(socket, { host: "other.example" })).status).toBe(421);
    expect(f.calls).toHaveLength(0);
  });

  it("rejects TLS 1.2 and a different pinned installation", async () => {
    const f = await fixture();
    for (const options of [{ tls12: true }, { wrongPin: true }]) {
      const socket = await channel(f, options);
      await expect(once(socket, "secureConnect")).rejects.toThrow();
    }
    expect(f.calls).toHaveLength(0);
  });

  it("rejects unpaired installations and browser origins before upgrading", async () => {
    const f = await fixture({ unavailable: true });
    for (const origin of ["orkbot://", "https://attacker.example"]) {
      const ws = new WebSocket(f.address, { origin });
      ws.on("error", () => undefined);
      cleanup.push(() => {
        ws.terminate();
      });
      const [, response] = await once(ws, "unexpected-response");
      expect(response.statusCode).toBe(origin === "orkbot://" ? 503 : 403);
      response.resume();
    }
    expect(f.calls).toHaveLength(0);
  });

  it("delivers an unfinished event stream and closes the server response on cancellation", async () => {
    const f = await fixture();
    const socket = await channel(f);
    await once(socket, "secureConnect");
    const response = await openResponse(socket, {}, undefined, "/stream");
    expect(response.statusCode).toBe(200);
    const iterator = response[Symbol.asyncIterator]();
    expect((await iterator.next()).value.toString()).toBe("data: first\n\n");
    const closed = once(f.events, "responseClosed");
    response.on("error", () => undefined);
    socket.destroy();
    await closed;
  });

  it("retains application authentication inside the encrypted channel", async () => {
    const f = await fixture();
    const socket = await channel(f);
    await once(socket, "secureConnect");
    expect((await send(socket, { authorization: "Bearer wrong-token" })).status).toBe(401);
    expect(f.calls).toHaveLength(1);
  });

  it("rejects plaintext WebSocket messages before HTTP dispatch", async () => {
    const f = await fixture();
    const ws = new WebSocket(f.address, { origin: "orkbot://" });
    cleanup.push(() => {
      ws.terminate();
    });
    await once(ws, "message");
    const closed = once(ws, "close");
    ws.send("GET /api/private HTTP/1.1\r\nHost: server.example\r\n\r\n");
    await closed;
    expect(f.calls).toHaveLength(0);
  });

  it("closes active channels and refuses further upgrades during shutdown", async () => {
    const f = await fixture();
    const socket = await channel(f);
    await once(socket, "secureConnect", { signal: AbortSignal.timeout(5000) });
    const closed = once(f.clients[0]!, "close", { signal: AbortSignal.timeout(5000) });
    f.adapter.close();
    await closed;
    socket.destroy();
    const ws = new WebSocket(f.address, { origin: "orkbot://" });
    ws.on("error", () => undefined);
    cleanup.push(() => {
      ws.terminate();
    });
    const [, response] = await once(ws, "unexpected-response", {
      signal: AbortSignal.timeout(5000),
    });
    expect(response.statusCode).toBe(404);
    response.resume();
  });

  it("destroys inner HTTP upgrades when no upgrade handler is configured", async () => {
    const f = await fixture();
    const socket = await channel(f);
    await once(socket, "secureConnect", { signal: AbortSignal.timeout(5000) });
    const innerWs = new WebSocket("ws://server.example/api/computer/stream?botId=bot-1", {
      createConnection: () => socket,
      origin: "orkbot://",
    });
    const closed = new Promise<void>((resolve) => innerWs.once("close", () => resolve()));
    innerWs.on("error", () => undefined);
    await closed;
  });

  it("upgrades inner WebSockets over TLS 1.3, strips forwarding headers, and closes on transport shutdown", async () => {
    const wss = new WebSocketServer({ noServer: true });
    cleanup.push(() => {
      wss.close();
    });
    const seenHeaders: Array<IncomingMessage["headers"]> = [];
    const options: {
      bindingVersion: number;
      upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
    } = {
      bindingVersion: 1,
      upgrade: (req, socket, head) => {
        seenHeaders.push({ ...req.headers });
        wss.handleUpgrade(req, socket, head, (ws) => {
          ws.on("message", (data, isBinary) => {
            ws.send(data, { binary: isBinary });
          });
        });
      },
    };
    const f = await fixture(options);
    const socket = await channel(f);
    await once(socket, "secureConnect", { signal: AbortSignal.timeout(5000) });
    const innerWs = new WebSocket("ws://server.example/api/computer/stream?botId=bot-1", {
      createConnection: () => socket,
      origin: "orkbot://",
      headers: {
        authorization: "Bearer test-product-token",
        forwarded: "for=127.0.0.1",
        "x-forwarded-for": "127.0.0.1",
        "x-forwarded-host": "evil.example",
        "x-real-ip": "127.0.0.1",
      },
    });
    cleanup.push(() => {
      innerWs.terminate();
    });
    await once(innerWs, "open", { signal: AbortSignal.timeout(5000) });
    expect(seenHeaders).toHaveLength(1);
    expect(seenHeaders[0]).not.toHaveProperty("forwarded");
    expect(seenHeaders[0]).not.toHaveProperty("x-forwarded-for");
    expect(seenHeaders[0]).not.toHaveProperty("x-forwarded-host");
    expect(seenHeaders[0]).not.toHaveProperty("x-real-ip");
    expect(seenHeaders[0]?.authorization).toBe("Bearer test-product-token");

    innerWs.send("hello-ws");
    const [textMsg, textBinary] = await once(innerWs, "message", {
      signal: AbortSignal.timeout(5000),
    });
    expect(textBinary).toBe(false);
    expect(textMsg.toString()).toBe("hello-ws");

    const largeBinary = Buffer.alloc(128 * 1024, 0xab);
    innerWs.send(largeBinary);
    const [binMsg, isBin] = await once(innerWs, "message", { signal: AbortSignal.timeout(5000) });
    expect(isBin).toBe(true);
    expect(Buffer.compare(binMsg as Buffer, largeBinary)).toBe(0);

    const closed = once(innerWs, "close", { signal: AbortSignal.timeout(5000) });
    f.adapter.close();
    await closed;
  });

  it("rejects inner upgrades with bad host, scheme-relative path, sequential channel, or stale binding", async () => {
    const wss = new WebSocketServer({ noServer: true });
    const upgrades: string[] = [];
    cleanup.push(() => {
      wss.close();
    });
    const opts: {
      bindingVersion: number;
      upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
    } = {
      bindingVersion: 1,
      upgrade: (req, socket, head) => {
        upgrades.push(req.url ?? "");
        wss.handleUpgrade(req, socket, head, () => undefined);
      },
    };
    const f = await fixture(opts);

    // 1. Bad Host
    {
      const socket = await channel(f);
      await once(socket, "secureConnect", { signal: AbortSignal.timeout(2000) });
      const ws = new WebSocket("ws://evil.example/api/computer/stream", {
        createConnection: () => socket,
      });
      ws.on("error", () => undefined);
      const [req, response] = await once(ws, "unexpected-response", {
        signal: AbortSignal.timeout(2000),
      });
      expect(response.statusCode).toBe(421);
      response.destroy();
      req.destroy();
    }

    // 2. Scheme-relative path //evil
    {
      const socket = await channel(f);
      await once(socket, "secureConnect", { signal: AbortSignal.timeout(2000) });
      let received = "";
      socket.on("data", (chunk: Buffer) => {
        received += chunk.toString("utf8");
      });
      const rawEnded = new Promise<void>((resolve) => {
        socket.once("end", () => resolve());
        socket.once("close", () => resolve());
      });
      socket.write(
        "GET //evil.example/stream HTTP/1.1\r\nHost: server.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
      );
      await Promise.race([
        rawEnded,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`timeout-path:${JSON.stringify(received)}`)), 2000),
        ),
      ]);
      expect(received).toContain("HTTP/1.1 421");
      socket.destroy();
    }

    // 3. Pooled sequential-v1 channel cannot upgrade
    {
      const socket = await channel(f, { reuse: true });
      await once(socket, "secureConnect", { signal: AbortSignal.timeout(2000) });
      const ws = new WebSocket("ws://server.example/api/computer/stream", {
        createConnection: () => socket,
      });
      ws.on("error", () => undefined);
      const [req, response] = await once(ws, "unexpected-response", {
        signal: AbortSignal.timeout(2000),
      });
      expect(response.statusCode).toBe(421);
      response.destroy();
      req.destroy();
    }

    // 4. Stale binding version cannot upgrade
    {
      const socket = await channel(f);
      await once(socket, "secureConnect", { signal: AbortSignal.timeout(2000) });
      opts.bindingVersion = 2;
      const ws = new WebSocket("ws://server.example/api/computer/stream", {
        createConnection: () => socket,
      });
      const closed = new Promise<void>((resolve) => ws.once("close", () => resolve()));
      ws.on("error", () => undefined);
      await Promise.race([
        closed,
        new Promise((_, reject) => setTimeout(() => reject(new Error("timeout-binding")), 2000)),
      ]);
    }

    expect(upgrades).toHaveLength(0);
  });
});
