// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { AgentRunRequest } from "@orkbot/adapter-kit";
import { afterEach, expect, it, vi } from "vitest";
import type { ExecutorDeps } from "./executor-deps.js";
import { prepareAutoReviewCheckers, selectAutoReviewCandidates } from "./run-auto-review.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("uses the workspace model with minimal thinking even when an approval has a different personal checker", async () => {
  let request: AgentRunRequest | undefined;
  const prisma = {
    workspaceModelPolicy: {
      findFirst: vi.fn().mockResolvedValue({
        provider: "openrouter",
        modelId: "company-model",
        secretId: "key-id",
        secretRef: "encrypted",
      }),
    },
  };
  const runtime = {
    run: vi.fn(async function* (value: AgentRunRequest) {
      request = value;
      yield { type: "done" as const, text: '{"decision":"pass"}' };
    }),
  };
  const deps = {
    prisma,
    runtime,
    secretStore: { load: vi.fn().mockResolvedValue("workspace-test-key") },
  } as unknown as ExecutorDeps;
  const registerSecrets = vi.fn();
  const scope = {
    runId: "run",
    spaceId: "space",
    userId: "member",
    botId: "bot",
    threadId: "thread",
  };
  const prepared = await prepareAutoReviewCheckers(deps, scope, { registerSecrets }, [
    { provider: "personal-provider", model: "personal-model", role: "member" },
    { provider: "instance", model: "checker", role: "default", instance: true, fallback: true },
  ]);
  expect(prepared.candidates).toEqual([
    expect.objectContaining({
      provider: "openrouter",
      model: "company-model",
      thinkingLevel: "minimal",
      role: "default",
    }),
  ]);
  const checker = await prepared.providerFor(prepared.candidates[0]!);
  const result = await checker.review(
    {
      toolName: "read",
      connectorKind: "test",
      args: {},
      userTask: "test",
      botDescription: "test",
      matchingRules: [],
    },
    { ...scope, operationId: "op", traceId: "trace", signal: new AbortController().signal },
  );
  expect(result.decision).toBe("pass");
  expect(request?.model).toMatchObject({
    provider: "openrouter",
    id: "company-model",
    thinkingLevel: "minimal",
    apiKey: "workspace-test-key",
  });
  expect(registerSecrets).toHaveBeenCalledWith(expect.arrayContaining(["workspace-test-key"]));
});

it("defaults fallback checkers to minimal thinking and grants reasoning checkers 20s unless overridden", async () => {
  const candidates = selectAutoReviewCandidates(null, false, {
    PI_DEFAULT_PROVIDER: "xai",
    PI_DEFAULT_MODEL: "grok-4.3",
    XAI_API_KEY: "test-xai-key",
  });
  expect(candidates).toContainEqual(
    expect.objectContaining({
      provider: "xai",
      model: "grok-4.3",
      thinkingLevel: "minimal",
      role: "default",
    }),
  );

  const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
  const prisma = {
    workspaceModelPolicy: {
      findFirst: vi.fn().mockResolvedValue({
        provider: "xai",
        modelId: "grok-4.3",
        secretId: "key-id",
        secretRef: "encrypted",
      }),
    },
  };
  const runtime = {
    run: vi.fn(async function* () {
      yield { type: "done" as const, text: '{"decision":"pass"}' };
    }),
  };
  const deps = {
    prisma,
    runtime,
    secretStore: { load: vi.fn().mockResolvedValue("workspace-test-key") },
  } as unknown as ExecutorDeps;
  const scope = {
    runId: "run",
    spaceId: "space",
    userId: "member",
    botId: "bot",
    threadId: "thread",
  };
  const prepared = await prepareAutoReviewCheckers(deps, scope, { registerSecrets: vi.fn() }, []);
  const checker = await prepared.providerFor(prepared.candidates[0]!);
  await checker.review(
    {
      toolName: "secret_request",
      connectorKind: "secret_request",
      args: {},
      userTask: "test",
      botDescription: "test",
      matchingRules: [],
    },
    { ...scope, operationId: "op", traceId: "trace", signal: new AbortController().signal },
  );
  expect(timeoutSpy).toHaveBeenCalledWith(20_000);

  timeoutSpy.mockClear();
  vi.stubEnv("ORKBOT_AUTO_REVIEW_TIMEOUT_MS", "5000");
  const overridden = await prepareAutoReviewCheckers(deps, scope, { registerSecrets: vi.fn() }, []);
  const overriddenChecker = await overridden.providerFor(overridden.candidates[0]!);
  await overriddenChecker.review(
    {
      toolName: "secret_request",
      connectorKind: "secret_request",
      args: {},
      userTask: "test",
      botDescription: "test",
      matchingRules: [],
    },
    { ...scope, operationId: "op", traceId: "trace", signal: new AbortController().signal },
  );
  expect(timeoutSpy).toHaveBeenCalledWith(5_000);
});
