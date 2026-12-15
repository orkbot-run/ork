import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  COMPUTER_STREAM_PATH,
  INSTALLATION_TRANSPORT_PATH,
  USER_DEVICE_CONNECT_PATH,
} from "@orkbot/contracts";
import type { ProxyOptions, UserConfig } from "vite";
import { createServer, loadConfigFromFile } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COMPUTER_STREAM_SOCKET,
  DEVICE_SOCKET,
  INSTALLATION_TRANSPORT_SOCKET,
} from "./api-proxy.js";
import { createGateway } from "./gateway/server.js";

const configFile = path.resolve(import.meta.dirname, "../vite.config.ts");
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  try {
    await Promise.all(cleanup.splice(0).map((close) => close()));
  } finally {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  }
});

function upgrade(port: number, host: string, pathname = USER_DEVICE_CONNECT_PATH) {
  return new Promise<number | undefined>((resolve, reject) => {
    const request = http.request({
      host: "127.0.0.1",
      port,
      path: pathname,
      headers: {
        Host: host,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      },
    });
    request.on("upgrade", (response, socket) => {
      socket.destroy();
      resolve(response.statusCode);
    });
    request.on("response", (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    request.on("error", reject);
    request.setTimeout(3_000, () => request.destroy(new Error("upgrade was never answered")));
    request.end();
  });
}

/** Points the config's API proxy at a stand-in API that accepts every upgrade. */
async function useStandInApi() {
  const api = http.createServer((_req, res) => res.end());
  api.on("upgrade", (_req, socket) => {
    socket.end(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
    );
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => new Promise((resolve) => api.close(() => resolve())));
  vi.stubEnv("API_PROXY_TARGET", `http://127.0.0.1:${(api.address() as AddressInfo).port}`);
  vi.stubEnv("ORKBOT_HOST", "app.example.test");
  vi.stubEnv("ORKBOT_ALLOWED_HOSTS", ".team.example.test");
  vi.stubEnv("SCREEN_PROXY_SECRET", "test-screen-proxy-secret-0123456789abcdef");
  // Lingui's plugin finds its config from the working directory, as `vite` runs it.
  vi.spyOn(process, "cwd").mockReturnValue(path.dirname(configFile));
}

describe("vite.config", () => {
  it("loads and forwards only the allowed API WebSocket upgrades", async () => {
    const loaded = await loadConfigFromFile({ command: "serve", mode: "production" }, configFile);
    const config = loaded?.config as UserConfig;
    for (const proxy of [config.server?.proxy]) {
      const upgrades = Object.entries(proxy ?? {})
        .filter(([, options]) => (options as ProxyOptions).ws)
        .map(([context]) => context);
      expect(upgrades).toEqual([
        DEVICE_SOCKET,
        INSTALLATION_TRANSPORT_SOCKET,
        COMPUTER_STREAM_SOCKET,
      ]);
      expect(proxy).toHaveProperty("/api");
    }
  });

  it("lets the production gateway accept only its configured device socket hosts", async () => {
    await useStandInApi();
    const root = await mkdtemp(path.join(tmpdir(), "orkbot-gateway-config-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    await mkdir(path.join(root, "dist"));
    await writeFile(path.join(root, "dist/index.html"), "<!doctype html>");
    const server = createGateway({
      root,
      api: process.env.API_PROXY_TARGET!,
      screenSecret: "fake-secret",
      allowedHosts: ["app.example.test", ".team.example.test", "gateway.example.test"],
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => server.shutdown(0));
    const { port } = server.address() as AddressInfo;
    await expect(upgrade(port, "app.example.test")).resolves.toBe(101);
    await expect(upgrade(port, "a.team.example.test:443")).resolves.toBe(101);
    await expect(upgrade(port, "gateway.example.test")).resolves.toBe(101);
    await expect(upgrade(port, "evil.example")).resolves.toBe(403);
  });

  it("lets allowed API sockets through for the hosts the dev server serves", async () => {
    await useStandInApi();

    // Hosts given here reach only the dev server's list, not the preview server's.
    const server = await createServer({
      configFile,
      root: path.dirname(configFile),
      mode: "development",
      logLevel: "silent",
      server: { host: "127.0.0.1", port: 0, hmr: false, allowedHosts: ["dev.example.test"] },
    });
    cleanup.push(() => server.close());
    await server.listen();
    const { port } = server.httpServer!.address() as AddressInfo;

    await expect(upgrade(port, "app.example.test")).resolves.toBe(101);
    await expect(upgrade(port, "dev.example.test")).resolves.toBe(101);
    await expect(upgrade(port, "app.example.test", INSTALLATION_TRANSPORT_PATH)).resolves.toBe(101);
    await expect(
      upgrade(port, "app.example.test", `${COMPUTER_STREAM_PATH}?botId=bot-1`),
    ).resolves.toBe(101);
    await expect(upgrade(port, "evil.example")).resolves.toBe(404);
  });
});
