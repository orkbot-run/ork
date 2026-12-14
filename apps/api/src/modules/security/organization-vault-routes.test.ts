// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { createRouterClient } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "#modules/platform/router";
import { createRouter } from "#modules/platform/router";

const fixture = vi.hoisted(() => ({
  reveal: vi.fn(),
  put: vi.fn(),
  relabel: vi.fn(),
  newName: vi.fn(),
  record: vi.fn(),
  policy: vi.fn(),
}));
vi.mock("@orkbot/adapters", async (original) => ({
  ...(await original<typeof import("@orkbot/adapters")>()),
  OrganizationVault: class {
    reveal = fixture.reveal;
    put = fixture.put;
    relabel = fixture.relabel;
    newName = fixture.newName;
  },
  organizationVaultPolicy: (...args: unknown[]) => fixture.policy(...args),
}));
vi.mock("@orkbot/db", async (original) => ({
  ...(await original<typeof import("@orkbot/db")>()),
  recordSecurityEvent: fixture.record,
}));

describe("organization vault reveal", () => {
  it("requires recent identity confirmation and does not audit the value", async () => {
    fixture.reveal.mockReset().mockResolvedValue({ value: "private-test-value" });
    fixture.record.mockReset().mockResolvedValue(undefined);
    const actor = {
      userId: "admin",
      spaceId: "space",
      email: "admin@test.invalid",
      isDeploymentOwner: false,
    };
    const confirmed = vi.fn().mockResolvedValue(false);
    const deps = {
      prisma: {},
      secrets: {},
      auth: { hasRecentIdentityConfirmation: confirmed },
      serverAIModels: { actor: async () => ({ ...actor, membershipVersion: "v1" }) },
      env: { agentRuntime: "pi", defaultProvider: "openrouter", defaultModel: "example/model" },
    } as unknown as RouterDeps;
    const client = createRouterClient(createRouter(deps), {
      context: { actor, sessionId: "session" } as never,
    });
    await expect(client.organizationVault.reveal({ name: "secret" })).rejects.toMatchObject({
      code: "IDENTITY_CONFIRMATION_REQUIRED",
    });
    expect(fixture.reveal).not.toHaveBeenCalled();
    confirmed.mockResolvedValue(true);
    expect(await client.organizationVault.reveal({ name: "secret" })).toEqual({
      value: "private-test-value",
    });
    expect(fixture.reveal).toHaveBeenCalledOnce();
    expect(JSON.stringify(fixture.record.mock.calls)).not.toContain("private-test-value");
  });

  it("synchronizes once when organization vault policy is unverified or stale, and skips sync when verified", async () => {
    const actor = {
      userId: "admin",
      spaceId: "space",
      email: "admin@test.invalid",
      isDeploymentOwner: false,
    };
    const synchronize = vi.fn();
    const deps = {
      prisma: {},
      secrets: {},
      auth: { hasRecentIdentityConfirmation: vi.fn() },
      workspaceAuthority: { session: vi.fn(), synchronize },
      serverAIModels: { actor: async () => ({ ...actor, membershipVersion: "v1" }) },
      env: { agentRuntime: "pi", defaultProvider: "openrouter", defaultModel: "example/model" },
    } as unknown as RouterDeps;
    const client = createRouterClient(createRouter(deps), {
      context: { actor, sessionId: "session" } as never,
    });

    fixture.policy.mockReset().mockResolvedValueOnce({ kind: "shared" });
    synchronize.mockReset();
    expect(await client.organizationVault.context()).toEqual({ kind: "shared" });
    expect(synchronize).not.toHaveBeenCalled();

    fixture.policy
      .mockReset()
      .mockResolvedValueOnce({ kind: "unverified" })
      .mockResolvedValueOnce({ kind: "shared" });
    synchronize.mockReset().mockResolvedValueOnce({});
    expect(await client.organizationVault.context()).toEqual({ kind: "shared" });
    expect(synchronize).toHaveBeenCalledOnce();

    fixture.policy
      .mockReset()
      .mockRejectedValueOnce(new Error("Workspace access denied"))
      .mockResolvedValueOnce({ kind: "shared" });
    synchronize.mockReset().mockResolvedValueOnce({});
    expect(await client.organizationVault.context()).toEqual({ kind: "shared" });
    expect(synchronize).toHaveBeenCalledOnce();

    fixture.policy.mockReset().mockRejectedValueOnce(new Error("Workspace access denied"));
    synchronize.mockReset().mockRejectedValueOnce(new Error("Accounts unreachable"));
    await expect(client.organizationVault.context()).rejects.toThrow("Accounts unreachable");
  });

  it("generates a slug for unnamed organizationVault.put items and maps NOT_FOUND / FORBIDDEN / CONFLICT errors", async () => {
    const actor = {
      userId: "admin",
      spaceId: "space",
      email: "admin@test.invalid",
      isDeploymentOwner: false,
    };
    const deps = {
      prisma: {},
      secrets: {},
      auth: { hasRecentIdentityConfirmation: vi.fn() },
      serverAIModels: { actor: async () => ({ ...actor, membershipVersion: "v1" }) },
      env: { agentRuntime: "pi", defaultProvider: "openrouter", defaultModel: "example/model" },
    } as unknown as RouterDeps;
    const client = createRouterClient(createRouter(deps), {
      context: { actor, sessionId: "session" } as never,
    });

    fixture.newName.mockReset().mockResolvedValueOnce("acme-api");
    fixture.put.mockReset().mockResolvedValueOnce(undefined);
    await expect(
      client.organizationVault.put({
        destination: { origin: "https://api.acme.test", auth: { type: "bearer" } },
        value: "tok-123",
        title: "Acme API",
      }),
    ).resolves.toEqual({ ok: true });
    expect(fixture.newName).toHaveBeenCalledWith(expect.any(Object), "Acme API", "bearer");
    expect(fixture.put).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        destination: {
          name: "acme-api",
          origin: "https://api.acme.test",
          auth: { type: "bearer" },
        },
        createOnly: true,
      }),
    );

    fixture.relabel
      .mockReset()
      .mockRejectedValueOnce(new Error("Credential not found or destination changed"));
    await expect(
      client.organizationVault.put({
        destination: { name: "missing", origin: "", auth: { type: "command" } },
        title: "New title",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    fixture.put
      .mockReset()
      .mockRejectedValueOnce(new Error("A credential with this name already exists"));
    await expect(
      client.organizationVault.put({
        destination: { name: "dup", origin: "", auth: { type: "command" } },
        value: "tok-123",
        createOnly: true,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
