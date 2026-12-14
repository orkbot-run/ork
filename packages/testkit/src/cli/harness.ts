// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache-2.0 harness behavior is preserved. Offline auth isolation and local test concurrency controls are Ork additions.

import { execSync } from "node:child_process";
import { globSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { createApp } from "@orkbot/api/app";
import { loadRootEnv } from "@orkbot/core/node/load-root-env";
import type { runAsSystem as RunAsSystem } from "@orkbot/db";
import {
  createMcpFormFixture,
  MCP_FORM_FIXTURE_HOST,
} from "../../../adapters/src/mcp-form.test-support.js";
import { createModelConnectionFixtureFetch } from "../model-connection-fixture.js";
import { PluginMarketplaceFixture } from "../plugin-marketplace-fixture.js";
import { startPostgres } from "./postgres.js";
import { runProcess } from "./process.js";

loadRootEnv();

const integration = process.argv.includes("--integration");
const e2e = process.argv.includes("--e2e");
const sandboxArg = process.argv.find((arg) => arg.startsWith("--sandbox="));
const specArg = process.argv.find((arg) => arg.startsWith("--spec="));
const grepArg = process.argv.find((arg) => arg.startsWith("--grep="));
const shardArg = process.argv.find((arg) => arg.startsWith("--shard="));
const workersArg = process.argv.find((arg) => arg.startsWith("--workers="));
const runtimeArg = process.argv.find((arg) => arg.startsWith("--runtime="));
const sandboxProvider = sandboxArg?.slice("--sandbox=".length) ?? "fake";
const e2eSpec = specArg?.slice("--spec=".length);
const e2eGrep = grepArg?.slice("--grep=".length);
const shard = shardArg?.slice("--shard=".length);
const agentRuntime = runtimeArg?.slice("--runtime=".length) ?? "scripted";

if (integration && workersArg && !/^[1-9]\d*$/.test(workersArg.slice("--workers=".length))) {
  throw new Error("Integration workers must be a positive integer");
}

if (Number(integration) + Number(e2e) !== 1) {
  throw new Error("Pass exactly one of --integration or --e2e");
}
if (!["fake", "e2b", "novita", "daytona", "boat", "boxd"].includes(sandboxProvider)) {
  throw new Error('Sandbox must be "fake", "e2b", "novita", "daytona", "boat", or "boxd"');
}
if (integration && sandboxProvider !== "fake") {
  throw new Error("Integration tests only support the fake sandbox");
}
if (agentRuntime !== "pi" && agentRuntime !== "scripted") {
  throw new Error('Runtime must be "pi" or "scripted"');
}
if (sandboxProvider === "e2b" && !process.env.E2B_API_KEY) {
  throw new Error("E2B_API_KEY is required when --sandbox=e2b");
}
if (sandboxProvider === "novita" && !process.env.NOVITA_API_KEY) {
  throw new Error("NOVITA_API_KEY is required when --sandbox=novita");
}
if (sandboxProvider === "daytona" && !process.env.DAYTONA_API_KEY) {
  throw new Error("DAYTONA_API_KEY is required when --sandbox=daytona");
}
if (sandboxProvider === "boat" && !process.env.BOAT_API_KEY) {
  throw new Error("BOAT_API_KEY is required when --sandbox=boat");
}
if (sandboxProvider === "boxd" && !process.env.BOXD_API_KEY) {
  throw new Error("BOXD_API_KEY is required when --sandbox=boxd");
}

async function main() {
  const mode = integration ? "integration" : "e2e";
  const reportDir = path.resolve("test-report", mode);
  await mkdir(reportDir, { recursive: true });
  const container = await startPostgres();
  try {
    // Migrations run as the container superuser and the e2e API connects as the
    // runtime login, so row-level security is enforced as in a deployment.
    // Test code that seeds or inspects rows directly connects as the owner.
    const migrationUrl = container.getConnectionUri();
    const runtimeUrl = new URL(migrationUrl);
    runtimeUrl.username = "rakazo_app";
    runtimeUrl.password = "orkbot-test-runtime";
    const databaseUrl = runtimeUrl.toString();
    const apiPort = Number(process.env.API_PORT ?? 3110);
    const webPort = Number(process.env.WEB_PORT ?? 5180);
    const webOrigin = `http://127.0.0.1:${webPort}`;

    process.env.DATABASE_URL = databaseUrl;
    process.env.DATABASE_MIGRATION_URL = migrationUrl;
    process.env.REALTIME_DATABASE_URL = databaseUrl;
    process.env.VERIFY_DATABASE = "1";
    process.env.WAKEUP_DRIVER = "memory";
    process.env.SANDBOX_PROVIDER = sandboxProvider;
    if (process.env.ORKBOT_MEETING_PROVIDER !== "emulator")
      process.env.ORKBOT_MEETING_PROVIDER = "none";
    process.env.AGENT_RUNTIME = agentRuntime;
    process.env.ORKBOT_LIVE_MODEL_CATALOG = "off";
    if (!integration) {
      process.env.TICKET_BOARD_ENABLED = "true";
      process.env.PHONE_CALLS_ENABLED = "true";
      // The offline wallet, so Settings shows Wallet and sign-in completes without a provider.
      process.env.PAYMENT_WALLET_PROVIDER = "emulator";
      process.env.ORKBOT_NAV_LINKS = JSON.stringify([
        { id: "clients", label: "Clients", path: "/ext/clients/" },
      ]);
    }
    // Playwright/E2E force the offline cloud-agent emulator; clear Cursor keys so cards never hit a live VM.
    process.env.CLOUD_AGENT_PROVIDER = "emulator";
    delete process.env.CURSOR_API_KEY;
    process.env.COMPOSIO_API_KEY = "";
    process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-32chars!";
    process.env.ENCRYPTION_KEY = "test-encryption-key-test-encryption-key";
    process.env.SANDBOX_SUPERVISOR_TOKEN = "test-supervisor-token-test-32chars";
    process.env.SCREEN_PROXY_SECRET = "test-screen-proxy-secret-test-32chars";
    process.env.BETTER_AUTH_URL = webOrigin;
    process.env.WEB_ORIGIN = webOrigin;
    process.env.API_PORT = String(apiPort);
    process.env.API_URL = `http://127.0.0.1:${apiPort}`;
    process.env.API_PROXY_TARGET = `http://127.0.0.1:${apiPort}`;
    process.env.WEB_PORT = String(webPort);
    process.env.PLAYWRIGHT_BASE_URL = webOrigin;
    process.env.DATA_DIR = path.join(reportDir, "data");
    process.env.SIGNUPS_ENABLED = "true";
    process.env.SIGNUP_ALLOWLIST = "";
    // This harness constructs the API library directly with offline identity fixtures.
    // Never inherit production Accounts configuration from a developer's environment.
    process.env.AUTH_PASSWORD_ENABLED = "true";
    process.env.AUTH_ACCOUNTS_ENABLED = "false";
    delete process.env.ACCOUNTS_ISSUER;
    delete process.env.ORKBOT_BOOTSTRAP_SECRET;
    delete process.env.ORKBOT_DESKTOP_STACK_TOKEN;
    delete process.env.ORKBOT_DESKTOP_ACCOUNT_KEY;
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("OIDC_") || key.startsWith("ORK_ACCOUNTS_")) delete process.env[key];
    }
    // Model and speech fixtures listen on loopback, and most test accounts are not the owner.
    process.env.MCP_ALLOW_PRIVATE_ENDPOINT = "true";
    if (!integration) {
      // The scripted bot registers a stdio server, and the MCP settings offer stdio.
      process.env.MCP_STDIO_ENABLED = "true";
      process.env.MCP_STDIO_ALLOWED_COMMANDS = "echo";
    }
    process.env.CI = "1";

    execSync("pnpm --filter @orkbot/db generate", { stdio: "inherit", env: process.env });
    execSync("pnpm db:migrate", { stdio: "inherit", env: process.env });

    if (integration) {
      // Every *.postgres.test.ts file runs here, so a new one cannot be left out;
      // the other suites need the database too but carry no suffix.
      const suites = [
        ...globSync("{apps,packages}/*/src/**/*.postgres.test.ts").sort(),
        "packages/testkit/src/journeys.test.ts",
        "packages/testkit/src/authorization.test.ts",
        "packages/testkit/src/attachments.test.ts",
        "packages/testkit/src/voice.test.ts",
        "packages/testkit/src/search.test.ts",
        "packages/testkit/src/executor-lifecycle.test.ts",
        "packages/testkit/src/connections.test.ts",
        "packages/testkit/src/bot-secrets.test.ts",
      ];
      // --spec=<part of a path> runs only the matching suites.
      const selected = e2eSpec ? suites.filter((suite) => suite.includes(e2eSpec)) : suites;
      if (!selected.length) throw new Error(`No integration suite matches ${e2eSpec}`);
      // Files run in parallel, each on its own copy of the migrated database (pin-test-env.ts).
      await runProcess(
        "pnpm",
        [
          "exec",
          "vitest",
          "run",
          ...(shard ? ["--shard", shard] : []),
          ...(workersArg ? ["--maxWorkers", workersArg.slice("--workers=".length)] : []),
          ...selected,
        ],
        {
          ...process.env,
          COPY_TEST_DATABASE: "1",
          OPENROUTER_API_KEY: "",
          MODEL_API_KEY: "",
          // A developer .env may say development, which changes defaults such as encryption.
          NODE_ENV: "test",
        },
      );
      await writeSummary(reportDir, {
        ok: true,
        mode,
        sandbox: process.env.SANDBOX_PROVIDER,
        runtime: process.env.AGENT_RUNTIME,
      });
      return;
    }

    const [
      {
        ComposioConnector,
        FakeComposioClient,
        ScriptedAgentRuntime,
        listPiCatalog,
        DestinationEmulator,
        EmailEmulator,
        PipedreamConnector,
        ThirdPartyConnectorEmulator,
        UserDeviceEmulator,
      },
      { createApp },
      { drainUnscopedDatabaseAccess, runAsSystem },
    ] = await Promise.all([
      import("@orkbot/adapters"),
      import("@orkbot/api/app"),
      import("@orkbot/db"),
    ]);
    const { serve } = await import("@hono/node-server");
    const thirdParties = new ThirdPartyConnectorEmulator();
    const marketplace = new PluginMarketplaceFixture(thirdParties.fetch);
    const pipedream = new PipedreamConnector(
      {
        clientId: "fake-client-id",
        clientSecret: "fake-client-secret",
        projectId: "fake-project-id",
        environment: "development",
        identitySecret: process.env.ENCRYPTION_KEY,
      },
      { fetch: thirdParties.fetch, resolveHostname: thirdParties.resolveHostname },
    );
    const email = new EmailEmulator();
    const composioClient = new FakeComposioClient();
    const mcpForm = createMcpFormFixture();
    // Keep the outgoing-draft journey on the same scripted model and offline Gmail connector.
    class DraftFixtureRuntime extends ScriptedAgentRuntime {
      override run(
        ...[request, context]: Parameters<InstanceType<typeof ScriptedAgentRuntime>["run"]>
      ) {
        const scheduleMeetingFixture = /\bSchedule meeting fixture ([0-9TZ:.+-]+)/i.exec(
          request.prompt,
        );
        if (scheduleMeetingFixture) {
          return super.run(
            {
              ...request,
              script: [
                {
                  toolCalls: [
                    {
                      name: "meeting_schedule",
                      args: {
                        url: "https://teams.microsoft.com/meet/1234567890123",
                        title: "Calendar fixture",
                        scheduledAt: scheduleMeetingFixture[1],
                      },
                    },
                  ],
                },
                { assistant: "Meeting scheduling checked.", complete: true },
              ],
            },
            context,
          );
        }
        const meetingFixture = /\bRead meeting fixture ([a-z0-9_-]+)\b/i.exec(request.prompt);
        if (meetingFixture) {
          return super.run(
            {
              ...request,
              script: [
                { toolCalls: [{ name: "meeting_read", args: { meetingId: meetingFixture[1] } }] },
                { assistant: "Meeting transcript checked.", complete: true },
              ],
            },
            context,
          );
        }
        const routineFixture = /\bRoutine event fixture (hooks|chat|edit)(?: ([a-z0-9]+))?/i.exec(
          request.prompt,
        );
        if (routineFixture) {
          const mode = routineFixture[1];
          const call =
            mode === "edit"
              ? {
                  name: "schedule_update",
                  args: { routineId: routineFixture[2], on: { github: false } },
                }
              : {
                  name: "schedule_create",
                  args: {
                    name: mode === "hooks" ? "Project events" : "Telegram events",
                    prompt: "Summarize the incoming project event.",
                    timezone: "UTC",
                    on: mode === "hooks" ? { webhook: true, github: true } : { chat: "telegram" },
                  },
                };
          return super.run(
            {
              ...request,
              script: [
                { toolCalls: [call] },
                { assistant: "Routine tool finished.", complete: true },
              ],
            },
            context,
          );
        }
        if (/\bMCP form fixture \d+\b/.test(request.prompt)) {
          return super.run(
            {
              ...request,
              script: [
                { toolCalls: [{ name: "mcp__project-forms__get_project", args: {} }] },
                { assistant: "Project tool finished.", complete: true },
              ],
            },
            context,
          );
        }
        const id = /\bOutgoing draft fixture (\d+)\b/.exec(request.prompt)?.[1];
        if (!id) return super.run(request, context);
        const args = {
          recipient_email: "original@example.test",
          subject: `Fixture draft ${id}`,
          body: "Original fixture body",
        };
        const direct = request.tools.some((tool) => tool.name === "GMAIL_SEND_EMAIL");
        const call = direct
          ? { name: "GMAIL_SEND_EMAIL", args }
          : {
              name: "COMPOSIO_MULTI_EXECUTE_TOOL",
              args: { tools: [{ tool_slug: "GMAIL_SEND_EMAIL", arguments: args }] },
            };
        return super.run(
          {
            ...request,
            script: [
              { toolCalls: [call] },
              { assistant: "Fixture request handled.", complete: true },
            ],
          },
          context,
        );
      }
    }
    // Scripted runs only: a real model would see a computer it could use in every spec.
    const userDevices = agentRuntime === "scripted" ? new UserDeviceEmulator() : undefined;
    const handles = await createApp({
      databaseUrl,
      modelConnectionFetch: createModelConnectionFixtureFetch(listPiCatalog()),
      prisma: undefined,
      composio: new ComposioConnector({ client: composioClient }),
      ...(agentRuntime === "scripted" ? { runtime: new DraftFixtureRuntime() } : {}),
      connectors: [new DestinationEmulator()],
      pipedream,
      email,
      remoteConnectors: {
        fetch: (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          const headers = new Headers(
            init?.headers ?? (input instanceof Request ? input.headers : undefined),
          );
          if (
            url.hostname === MCP_FORM_FIXTURE_HOST ||
            headers.get("host") === MCP_FORM_FIXTURE_HOST
          )
            return mcpForm.fetch(input, init);
          return marketplace.fetch(input, init);
        },
        resolveHostname: thirdParties.resolveHostname,
      },
      pluginRepoFetcher: marketplace.repo,
      pluginMarketplaceRead: marketplace.index,
      integrationsCatalogUrl: "https://catalog.example.test/",
      userDevices,
    });
    let activeRequests = 0;
    const requestWaiters = new Set<() => void>();
    const server = serve({
      fetch: async (request) => {
        if (new URL(request.url).pathname === "/__e2e/emails") {
          return Response.json(email.sent, { headers: { "cache-control": "no-store" } });
        }
        if (new URL(request.url).pathname === "/__e2e/mcp-form-answers") {
          return Response.json(mcpForm.answers, { headers: { "cache-control": "no-store" } });
        }
        if (new URL(request.url).pathname === "/__e2e/outgoing-draft-deliveries") {
          return Response.json(
            composioClient.executions.filter((call) => call.tool === "GMAIL_SEND_EMAIL"),
            { headers: { "cache-control": "no-store" } },
          );
        }
        if (new URL(request.url).pathname === "/__e2e/user-device-requests") {
          return Response.json(userDevices?.requests ?? [], {
            headers: { "cache-control": "no-store" },
          });
        }
        activeRequests += 1;
        try {
          return await handles.app.fetch(request);
        } finally {
          activeRequests -= 1;
          if (activeRequests === 0) {
            for (const resolve of requestWaiters) resolve();
            requestWaiters.clear();
          }
        }
      },
      port: apiPort,
      hostname: "127.0.0.1",
    });
    await waitForHealth(`http://127.0.0.1:${apiPort}/health`, 15_000);

    try {
      try {
        await runProcess(
          "pnpm",
          [
            "--filter",
            "@orkbot/web",
            "exec",
            "playwright",
            "test",
            ...(e2eSpec ? [e2eSpec] : []),
            ...(e2eGrep ? ["--grep", e2eGrep] : []),
            ...(shard ? ["--shard", shard] : []),
            ...(workersArg ? [workersArg] : []),
          ],
          {
            ...process.env,
            CI: "1",
            DATABASE_URL: migrationUrl,
            // Pin English so e2e selectors match source messages regardless of runner locale.
            VITE_DEFAULT_UI_LOCALE: "en",
          },
        );
      } catch (error) {
        const failedRuns = await runAsSystem("report failed E2E runs", () =>
          handles.prisma.run.findMany({
            where: { status: "failed" },
            select: { id: true, error: true },
          }),
        );
        if (failedRuns.length) console.error("Failed agent runs:", failedRuns);
        throw error;
      }
      // The API connects as the runtime login, where such a call returns nothing.
      const unscoped = drainUnscopedDatabaseAccess();
      if (unscoped.length) {
        throw new Error(
          `Database access without a tenant or system context:\n\n${unscoped.join("\n\n")}`,
        );
      }
      await writeSummary(reportDir, {
        ok: true,
        mode,
        sandbox: process.env.SANDBOX_PROVIDER,
        runtime: process.env.AGENT_RUNTIME,
        apiPort,
        webPort,
      });
    } finally {
      const cleanupErrors: unknown[] = [];
      const computers = await managedComputers(handles, runAsSystem).catch((error) => {
        cleanupErrors.push(error);
        return [];
      });
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (activeRequests > 0) {
        await new Promise<void>((resolve) => requestWaiters.add(resolve));
      }
      await handles.stop().catch(() => undefined);
      await mcpForm.close();
      for (let index = 0; index < computers.length; index += 4) {
        const results = await Promise.allSettled(
          computers.slice(index, index + 4).map((computer) =>
            handles.sandbox.destroy(
              {
                id: computer.providerRef!,
                botId: computer.homeKey,
                kind: computer.kind as "e2b" | "novita" | "daytona" | "boat" | "boxd",
                providerRef: computer.providerRef!,
              },
              {
                operationId: "e2e-cleanup",
                traceId: "e2e-cleanup",
                spaceId: computer.spaceId,
                userId: computer.userId,
                signal: new AbortController().signal,
              },
            ),
          ),
        );
        for (const result of results) {
          if (result.status === "rejected") cleanupErrors.push(result.reason);
        }
      }
      if (cleanupErrors.length) {
        console.error(
          new AggregateError(cleanupErrors, "Could not destroy every managed test sandbox"),
        );
        process.exitCode = 1;
      }
    }
  } finally {
    await container.stop().catch(() => undefined);
  }
}

type AppHandles = Awaited<ReturnType<typeof createApp>>;

async function managedComputers(handles: AppHandles, runAsSystem: typeof RunAsSystem) {
  if (!["e2b", "novita", "daytona", "boat", "boxd"].includes(sandboxProvider)) return [];
  // Outside a tenant or system context the runtime login reads no rows, and nothing is destroyed.
  return runAsSystem("e2e cleanup of real test sandboxes", () =>
    handles.prisma.computer.findMany({
      where: { providerRef: { not: null } },
      select: { homeKey: true, kind: true, providerRef: true, userId: true, spaceId: true },
    }),
  );
}

async function writeSummary(reportDir: string, summary: Record<string, unknown>) {
  await writeFile(
    path.join(reportDir, "summary.json"),
    JSON.stringify({ ...summary, at: new Date().toISOString() }, null, 2),
  );
}

async function waitForHealth(url: string, ms: number) {
  const start = Date.now();
  let last = "";
  while (Date.now() - start < ms) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
      last = `${res.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`API health check failed for ${url}: ${last}`);
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
