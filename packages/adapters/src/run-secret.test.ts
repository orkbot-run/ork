import { encodeLoginSecret } from "@orkbot/contracts";
import type { PrismaClient } from "@orkbot/db";
import { runAsTenant, runLoginKind } from "@orkbot/db";
import { describe, expect, it, vi } from "vitest";
import { storeBotSecret } from "./bot-secrets.js";
import { fakeDatabase } from "./bot-secrets.test-support.js";
import {
  commitConsumedRunSecret,
  createRunSecretWriter,
  normalizeSecretAskPurpose,
  reconcileManagedConnection,
  resolveCompletedSecretLeftover,
  resolveMissingRunSecretAction,
  secretPausedToolResult,
  tryCompleteConnectionWithCode,
} from "./run-secret.js";
import { EncryptedSecretStore } from "./secrets.js";

describe("normalizeSecretAskPurpose", () => {
  it("keeps known purposes and defaults unknown ones to otp", () => {
    expect(normalizeSecretAskPurpose("api_key")).toBe("api_key");
    expect(normalizeSecretAskPurpose("password")).toBe("password");
    expect(normalizeSecretAskPurpose("other")).toBe("otp");
    expect(normalizeSecretAskPurpose("otp")).toBe("otp");
    expect(normalizeSecretAskPurpose(undefined)).toBe("otp");
  });
});

describe("secretPausedToolResult", () => {
  it("terminates the agent turn without exposing a value", () => {
    expect(secretPausedToolResult()).toMatchObject({
      terminate: true,
      details: { secret: "paused" },
    });
  });
});

describe("commitConsumedRunSecret", () => {
  it("deletes the stored secret before connector side effects, then persists", async () => {
    const order: string[] = [];
    const result = { ok: true, submitted: true };
    const onPersistFailed = { error: "uncertain", uncertain: true as const };

    await expect(
      commitConsumedRunSecret({
        deleteSecret: async () => {
          order.push("delete");
        },
        afterSecretTaken: async () => {
          order.push("side-effect");
          return result;
        },
        persist: async () => {
          order.push("persist");
          return true;
        },
        onPersistFailed,
      }),
    ).resolves.toBe(result);

    expect(order).toEqual(["delete", "side-effect", "persist"]);
  });

  it("does not keep the secret for a retry after side effects when persist fails", async () => {
    const deleteSecret = vi.fn();
    const onPersistFailed = { error: "uncertain", uncertain: true as const };

    await expect(
      commitConsumedRunSecret({
        deleteSecret,
        afterSecretTaken: async () => ({ ok: true, submitted: true }),
        persist: async () => false,
        onPersistFailed,
      }),
    ).resolves.toBe(onPersistFailed);

    expect(deleteSecret).toHaveBeenCalledOnce();
  });
});

describe("createRunSecretWriter", () => {
  it("refuses to store an answer for a run whose bot changed", async () => {
    const prisma = {
      run: { findFirst: async () => ({ botId: "bot", userId: "user" }) },
      message: {
        findFirst: async () => ({
          blocks: [{ kind: "ask", text: "Code", input: "secret", status: "pending" }],
        }),
      },
    } as unknown as PrismaClient;
    const create = vi.fn();
    const answer = (botId: string) =>
      createRunSecretWriter(new EncryptedSecretStore("fake-key")).withPrepared!(
        prisma,
        {
          spaceId: "space",
          runId: "run",
          threadId: "thread",
          messageId: "message",
          answeredByUserId: "user",
          answer: "fake-code",
        },
        (prepared) =>
          prepared.store({
            botId,
            runId: "run",
            userId: "user",
            spaceId: "space",
            plaintext: "fake-code",
            remember: true,
            tx: { secret: { create } } as never,
          }),
      );

    await expect(answer("other-bot")).rejects.toThrow("Secret request changed");
    expect(create).not.toHaveBeenCalled();
    await answer("bot");
    expect(create).toHaveBeenCalledOnce();
  });
});

describe("answering a login card that replaces a saved login's site", () => {
  const WWW = "https://www.example.test";
  // An international site, as the card shows it: the stored site must be the same string.
  const LOGIN = "https://xn--bcher-kva.example.test";
  const credential = { name: "site_login", origin: LOGIN, auth: { type: "login" as const } };
  const secretStore = new EncryptedSecretStore("test-only-encryption-key");
  const fields = (password: string) => [
    { label: "Username", value: "fake-user", hidden: false },
    { label: "Password", value: password, hidden: true },
  ];
  const typed = (password: string) => encodeLoginSecret({ fields: fields(password) });

  /** A vault with a login saved for www and a run waiting on a card for the new site. */
  async function waitingOn({ replacing = true } = {}) {
    const db = fakeDatabase();
    await storeBotSecret({
      prisma: db.prisma,
      secretStore,
      scope: { userId: "user", spaceId: "space" },
      destination: { ...credential, origin: WWW },
      plaintext: typed("fake-password-www"),
    });
    const ask = {
      credential,
      ...(replacing ? { replaces: { id: db.rows()[0]!.id, origin: WWW } } : {}),
    };
    const runSecrets: Array<Record<string, unknown>> = [];
    Object.assign(db.prisma, {
      run: { findFirst: async () => ({ botId: "bot", userId: "user" }) },
      message: {
        findFirst: async () => ({
          blocks: [{ kind: "ask", text: "Sign in", input: "secret", status: "pending", ...ask }],
        }),
      },
      secret: {
        count: async () => 0,
        findFirst: async () => null,
        deleteMany: async () => ({ count: 0 }),
        create: async ({ data }: { data: Record<string, unknown> }) => runSecrets.push(data),
      },
    });
    return { db, runSecrets, before: db.rows().map((row) => ({ ...row })) };
  }

  function answer(
    db: ReturnType<typeof fakeDatabase>,
    options: { password?: string; remember?: false; by?: string } = {},
  ) {
    const password = options.password ?? "fake-password-login";
    return createRunSecretWriter(secretStore).withPrepared!(
      db.prisma,
      {
        spaceId: "space",
        runId: "run",
        threadId: "thread",
        messageId: "message",
        answeredByUserId: options.by ?? "user",
        answer: "",
        fields: fields(password),
        ...(options.remember === false ? { remember: false as const } : {}),
      },
      (writer) =>
        db.prisma.$transaction((tx) =>
          writer.store({
            botId: "bot",
            credential,
            remember: options.remember !== false,
            runId: "run",
            userId: "user",
            spaceId: "space",
            plaintext: typed(password),
            tx: tx as never,
          }),
        ),
    );
  }

  it("saves the login for the card's site in place of the one for the old site", async () => {
    const { db, before } = await waitingOn();
    await answer(db);
    expect(db.rows()).toHaveLength(1);
    const [row] = db.rows();
    expect(row).toMatchObject({ id: before[0]!.id, name: "site_login", origin: LOGIN });
    expect(await secretStore.load(row!.ciphertext, row!.id)).toBe(typed("fake-password-login"));
    expect(JSON.stringify(db.rows())).not.toContain(WWW);
  });

  it("with Save to Vault off, keeps the saved login and holds this one for the card's site", async () => {
    const { db, runSecrets, before } = await waitingOn();
    await answer(db, { remember: false });
    expect(db.rows()).toEqual(before);
    expect(runSecrets).toEqual([
      expect.objectContaining({ kind: runLoginKind("run", "site_login") }),
    ]);
    const held = JSON.parse(
      await secretStore.load(String(runSecrets[0]!.ciphertext), String(runSecrets[0]!.id)),
    );
    expect(held).toEqual({ origin: LOGIN, login: typed("fake-password-login") });
  });

  it("refuses another member of the chat, changing nothing", async () => {
    const { db, before } = await waitingOn();
    await expect(answer(db, { by: "member" })).rejects.toThrow("Secret request changed; retry");
    expect(db.rows()).toEqual(before);
  });

  it("won't replace a login with a card that wasn't opened to replace it", async () => {
    // Opened when nothing was saved under the name; the www login was saved after.
    const { db, before } = await waitingOn({ replacing: false });
    await expect(answer(db)).rejects.toThrow(
      "Remove the existing credential before changing its destination",
    );
    expect(db.rows()).toEqual(before);
  });
});

describe("resolveCompletedSecretLeftover", () => {
  it("drops a leftover OTP created before the effect completed", () => {
    expect(
      resolveCompletedSecretLeftover({
        secretCreatedAt: new Date("2026-08-27T12:00:00.000Z"),
        effectUpdatedAt: new Date("2026-08-27T12:00:05.000Z"),
      }),
    ).toBe("drop_leftover");
  });

  it("consumes a replacement OTP submitted after the effect completed", () => {
    expect(
      resolveCompletedSecretLeftover({
        secretCreatedAt: new Date("2026-08-27T12:01:00.000Z"),
        effectUpdatedAt: new Date("2026-08-27T12:00:05.000Z"),
      }),
    ).toBe("consume_replacement");
  });
});

describe("resolveMissingRunSecretAction", () => {
  it("replays a completed effect instead of asking again after the secret was deleted", () => {
    const result = { ok: true, submitted: true, connected: true };
    expect(resolveMissingRunSecretAction({ status: "completed", result })).toEqual({
      action: "return",
      result,
    });
  });

  it("settles an in-flight attempt instead of re-asking for a consumed OTP", () => {
    expect(resolveMissingRunSecretAction({ status: "executing" })).toEqual({
      action: "settle_attempt",
    });
  });

  it("asks again when the effect is still waiting for input", () => {
    expect(resolveMissingRunSecretAction({ status: "intended" })).toEqual({ action: "ask" });
    expect(resolveMissingRunSecretAction(undefined)).toEqual({ action: "ask" });
  });
});

describe("reconcileManagedConnection", () => {
  const context = {
    operationId: "run-1",
    traceId: "run-1",
    spaceId: "workspace-1",
    userId: "user-1",
    signal: new AbortController().signal,
  };

  it("marks a pending connection connected when the provider is already ready", async () => {
    const connectionReady = vi.fn().mockResolvedValue(true);
    const prisma = {
      connection: {
        findFirst: vi.fn().mockResolvedValue({
          id: "conn-1",
          connectorId: "composio",
          provider: "gmail",
          status: "pending",
        }),
        update: vi.fn().mockResolvedValue({}),
      },
    };
    const connectors = {
      managed: vi.fn(() => ({ connectionReady })),
    };

    await expect(
      reconcileManagedConnection(
        prisma as never,
        connectors as never,
        { spaceId: "workspace-1", userId: "user-1" },
        context,
        "conn-1",
      ),
    ).resolves.toBe("connected");

    expect(connectionReady).toHaveBeenCalled();
    expect(prisma.connection.update).toHaveBeenCalledWith({
      where: { id: "conn-1" },
      data: { status: "connected" },
    });
  });
});

describe("tryCompleteConnectionWithCode", () => {
  const context = {
    operationId: "run-1",
    traceId: "run-1",
    spaceId: "workspace-1",
    userId: "user-1",
    signal: new AbortController().signal,
  };

  it("forwards the code to a pending managed connector", async () => {
    const complete = vi.fn().mockResolvedValue({ connectionRef: "gmail" });
    const connectionReady = vi.fn().mockResolvedValue(true);
    const prisma = {
      connection: {
        findFirst: vi.fn().mockResolvedValue({
          id: "conn-1",
          connectorId: "composio",
          provider: "gmail",
          providerRef: "gmail-state",
          status: "pending",
        }),
        update: vi.fn().mockResolvedValue({}),
      },
    };
    const connectors = {
      managed: vi.fn(() => ({ complete, connectionReady })),
    };

    await expect(
      tryCompleteConnectionWithCode(
        prisma as never,
        connectors as never,
        { spaceId: "workspace-1", userId: "user-1" },
        context,
        "conn-1",
        "123456",
      ),
    ).resolves.toEqual({ connected: true });

    expect(prisma.connection.findFirst).toHaveBeenCalledWith({
      where: {
        id: "conn-1",
        spaceId: "workspace-1",
        userId: "user-1",
        status: { in: ["pending", "connected"] },
      },
    });
    expect(complete).toHaveBeenCalledWith({ state: "gmail-state", code: "123456" }, context);
    expect(prisma.connection.update).toHaveBeenCalledWith({
      where: { id: "conn-1" },
      data: { status: "connected" },
    });
  });

  it("does not resubmit a code when the connection is already connected", async () => {
    const complete = vi.fn();
    const prisma = {
      connection: {
        findFirst: vi.fn().mockResolvedValue({
          id: "conn-1",
          connectorId: "composio",
          provider: "gmail",
          providerRef: "gmail-state",
          status: "connected",
        }),
        update: vi.fn(),
      },
    };
    const connectors = {
      managed: vi.fn(() => ({ complete, connectionReady: vi.fn() })),
    };

    await expect(
      tryCompleteConnectionWithCode(
        prisma as never,
        connectors as never,
        { spaceId: "workspace-1", userId: "user-1" },
        context,
        "conn-1",
        "123456",
      ),
    ).resolves.toEqual({ connected: true });

    expect(complete).not.toHaveBeenCalled();
    expect(prisma.connection.update).not.toHaveBeenCalled();
  });

  it("returns a connector error instead of throwing", async () => {
    const complete = vi.fn().mockRejectedValue(new Error("invalid code"));
    const prisma = {
      connection: {
        findFirst: vi.fn().mockResolvedValue({
          id: "conn-1",
          connectorId: "composio",
          provider: "gmail",
          providerRef: "gmail-state",
          status: "pending",
        }),
        update: vi.fn(),
      },
    };
    const connectors = {
      managed: vi.fn(() => ({ complete, connectionReady: vi.fn() })),
    };

    await expect(
      tryCompleteConnectionWithCode(
        prisma as never,
        connectors as never,
        { spaceId: "workspace-1", userId: "user-1" },
        context,
        "conn-1",
        "bad",
      ),
    ).resolves.toEqual({ connected: false, error: "Connection could not be completed." });
  });
});

describe("createRunSecretWriter in a shared organization workspace", () => {
  const secretStore = new EncryptedSecretStore("test-only-encryption-key");
  const destination = {
    name: "directus_token",
    origin: "https://zakopane-com-directus.234.studio",
    auth: { type: "bearer" as const },
  };

  function sharedWorkspaceDb() {
    const orgCredentials: Array<Record<string, unknown>> = [];
    const grants: Array<Record<string, unknown>> = [];
    const credentialGrants: Array<Record<string, unknown>> = [];
    const runSecrets: Array<Record<string, unknown>> = [];
    const client = {
      space: {
        findUnique: vi.fn(async () => ({
          id: "space-shared",
          organizationId: "org-1",
          deletingAt: null,
          admissionWorkspaceId: "cw-1",
          centralBinding: null,
        })),
      },
      centralWorkspaceBinding: {
        findFirst: vi.fn(async () => ({
          id: "cw-1",
          serverId: "server-1",
          centralOrganizationId: "central-org-1",
          localOrganizationId: "org-1",
          spaceId: "space-shared",
          bindingVersion: 3,
          state: "ready",
          validUntil: new Date(Date.now() + 60_000),
          organizationType: "shared",
          members: [
            { userId: "central-admin", accessVersion: "v-admin", organizationRole: "admin" },
            { userId: "central-member", accessVersion: "v-member", organizationRole: "member" },
          ],
        })),
        findUniqueOrThrow: vi.fn(async () => ({
          id: "cw-1",
          serverId: "server-1",
          centralOrganizationId: "central-org-1",
          localOrganizationId: "org-1",
          spaceId: "space-shared",
          bindingVersion: 3,
          state: "ready",
          validUntil: new Date(Date.now() + 60_000),
          organizationType: "shared",
          members: [
            { userId: "central-admin", accessVersion: "v-admin", organizationRole: "admin" },
            { userId: "central-member", accessVersion: "v-member", organizationRole: "member" },
          ],
        })),
      },
      installationIdentity: {
        findUnique: vi.fn(async () => ({
          id: "local",
          state: "ready",
          serverId: "server-1",
          centralOrganizationId: "central-org-1",
          localOrganizationId: "org-1",
          bindingVersion: 3,
        })),
      },
      centralWorkspaceAccess: {
        findUnique: vi.fn(
          async ({ where }: { where: { workspaceId_userId: { userId: string } } }) =>
            where.workspaceId_userId.userId === "admin-user"
              ? { active: true, centralSubject: "central-admin", membershipVersion: "v-admin" }
              : { active: true, centralSubject: "central-member", membershipVersion: "v-member" },
        ),
      },
      organizationVaultGrant: {
        findUnique: vi.fn(async () => grants[0] ?? null),
        upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => {
          grants[0] = create;
          return create;
        }),
      },
      organizationVaultCredentialGrant: {
        upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => {
          credentialGrants.push(create);
          return create;
        }),
      },
      organizationVaultCredential: {
        findUnique: vi.fn(
          async ({ where }: { where: { organizationId_name: { name: string } } }) =>
            orgCredentials.find((row) => row.name === where.organizationId_name.name) ?? null,
        ),
        findMany: vi.fn(async () => [...orgCredentials]),
        count: vi.fn(async () => orgCredentials.length),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          orgCredentials.push(data);
          return data;
        }),
        update: vi.fn(
          async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
            const target = orgCredentials.find((row) => row.id === where.id)!;
            Object.assign(target, data);
            return target;
          },
        ),
      },
      vaultCredential: { create: vi.fn() },
      botSecret: { count: vi.fn(async () => 0) },
      integrationProviderConfig: { count: vi.fn(async () => 0) },
      secret: { count: vi.fn(async () => 0) },
      $queryRaw: vi.fn(async () => [
        { bypass: "off", key: "", login: "test", personalDeviceId: "" },
      ]),
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(client),
    };
    return { client, orgCredentials, grants, credentialGrants, runSecrets };
  }

  it("saves an administrator's secret card into the organization vault and grants workspace access", async () => {
    const db = sharedWorkspaceDb();
    Object.assign(db.client, {
      run: { findFirst: vi.fn(async () => ({ botId: "bot-1", userId: "admin-user" })) },
      message: {
        findFirst: vi.fn(async () => ({
          blocks: [
            {
              kind: "ask",
              text: "Directus API Token for Zakopane.com",
              input: "secret",
              credential: destination,
              status: "pending",
            },
          ],
        })),
      },
    });
    const writer = createRunSecretWriter(secretStore);
    await runAsTenant({ userId: "admin-user", spaceId: "space-shared" }, () =>
      writer.withPrepared!(
        db.client as unknown as PrismaClient,
        {
          spaceId: "space-shared",
          runId: "run-1",
          threadId: "thread-1",
          messageId: "msg-1",
          answeredByUserId: "admin-user",
          answer: "directus-secret-token",
        },
        (prepared) =>
          prepared.store({
            botId: "bot-1",
            credential: destination,
            remember: true,
            runId: "run-1",
            userId: "admin-user",
            spaceId: "space-shared",
            plaintext: "directus-secret-token",
            tx: db.client as never,
          }),
      ),
    );

    expect(db.client.vaultCredential.create).not.toHaveBeenCalled();
    expect(db.orgCredentials).toHaveLength(1);
    expect(db.orgCredentials[0]).toMatchObject({
      organizationId: "org-1",
      name: "directus_token",
      origin: "https://zakopane-com-directus.234.studio",
      title: "Directus API Token for Zakopane.com",
    });
    expect(db.grants).toHaveLength(1);
    expect(db.credentialGrants).toHaveLength(1);
  });

  it("rejects non-admin members trying to save to a shared organization vault", async () => {
    const db = sharedWorkspaceDb();
    Object.assign(db.client, {
      run: { findFirst: vi.fn(async () => ({ botId: "bot-1", userId: "member-user" })) },
      message: {
        findFirst: vi.fn(async () => ({
          blocks: [
            {
              kind: "ask",
              text: "Directus API Token",
              input: "secret",
              credential: destination,
              status: "pending",
            },
          ],
        })),
      },
    });
    const writer = createRunSecretWriter(secretStore);
    await expect(
      runAsTenant({ userId: "member-user", spaceId: "space-shared" }, () =>
        writer.withPrepared!(
          db.client as unknown as PrismaClient,
          {
            spaceId: "space-shared",
            runId: "run-1",
            threadId: "thread-1",
            messageId: "msg-1",
            answeredByUserId: "member-user",
            answer: "directus-secret-token",
          },
          (prepared) =>
            prepared.store({
              botId: "bot-1",
              credential: destination,
              remember: true,
              runId: "run-1",
              userId: "member-user",
              spaceId: "space-shared",
              plaintext: "directus-secret-token",
              tx: db.client as never,
            }),
        ),
      ),
    ).rejects.toThrow("Only organization administrators can manage the organization vault");
    expect(db.orgCredentials).toHaveLength(0);
  });
});
