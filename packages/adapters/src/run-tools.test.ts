// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Modified by Ork contributors. Inherited Apache material and new PolyForm changes.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApprovedEffectReplayQueue, terminatingToolResult } from "./approval-effect.js";

const audited = vi.hoisted(() => [] as { tool: string; outcome: string; metadata: unknown }[]);
const postToGroup = vi.hoisted(() => vi.fn(async () => ({ ok: true, messageId: "published" })));
vi.mock("./group-post.js", () => ({ postToGroup }));
vi.mock("./run-tool-gate.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./run-tool-gate.js")>()),
  // The approval gate is covered by its own tests; here it always lets the call through,
  // so the audit outcome dispatchTool records is the only behavior under test.
  gateToolCall: vi.fn(async (_ctx: unknown, request: { name: string; args: unknown }) => ({
    call: {
      name: request.name,
      args: request.args,
      executionId: "call-1",
      observer: undefined,
      connectorCall: { tool: request.name, args: request.args, executionId: "call-1" },
      effectKey: `effect-${request.name}`,
      applied: { effect: { id: `effect-${request.name}` } },
      nextApprovedTool: undefined,
      bypassApproval: false,
      claimedEffect: false,
      persistEffectResult: async () => true,
      finish: async (result: unknown) => result,
      claimOrReturn: async () => undefined,
    },
  })),
  auditToolCall: vi.fn(async (_ctx: unknown, tool: string, outcome: string, metadata: unknown) => {
    audited.push({ tool, outcome, metadata });
  }),
}));

import { applyTool, isToolError } from "./run-tools.js";

function dispatchContext(tainted: boolean) {
  return {
    deps: {
      prisma: {
        bot: {
          findUniqueOrThrow: async () => ({
            name: "Assistant",
            description: "Test assistant",
            instructions: "Draft only",
            color: "blue",
            notifyOnFinish: false,
            dailyCheckIns: false,
            modelProvider: "provider-a",
            modelId: "current-model",
            thinkingLevel: null,
            autoSpeak: false,
            voiceId: null,
          }),
        },
        deploymentSettings: { findUnique: async () => ({ modelCreditsEnabled: false }) },
        user: {
          findUniqueOrThrow: async () => ({
            timezone: "UTC" as string | null,
            marketingEmailOptOutAt: null,
          }),
        },
      },
    },
    run: { userId: "user-1", spaceId: "space-1" },
    bot: { id: "bot-1" },
    source: { ownerStartedRun: true },
    runId: "run-1",
    state: { tainted, handedOff: false, ownerSettingsRefused: false },
    trust: {
      loadAutoReviewPreference: async () => ({ enabled: true, skipApprovals: false }),
      receivedOutsideMessage: async () => false,
    },
    tools: {
      disabled: new Set<string>(),
      approvedReplays: createApprovedEffectReplayQueue([]),
      connector: new Map(),
    },
    context: { signal: new AbortController().signal },
    secrets: [],
  };
}

beforeEach(() => {
  audited.length = 0;
  postToGroup.mockClear();
});

it("passes a routine's effect key and files to group publication without handing off its turn", async () => {
  const base = dispatchContext(false);
  const ctx = {
    ...base,
    run: {
      ...base.run,
      id: "run-1",
      threadId: "routine-thread",
      botId: "bot-1",
      trigger: "routine",
    },
    computer: { stored: { id: "computer-1" }, mode: "team", get: vi.fn() },
    secrets: ["fixture-secret"],
  };
  await expect(
    applyTool(
      ctx as never,
      "post_to_group",
      { group: "Reports", message: "Report fixture-secret", files: ["report.txt"] },
      "call-1",
    ),
  ).resolves.toEqual({ ok: true, messageId: "published" });
  expect(postToGroup).toHaveBeenCalledExactlyOnceWith(
    ctx.deps,
    ctx.run,
    expect.objectContaining({
      group: "Reports",
      message: expect.not.stringContaining("fixture-secret"),
      deliveryKey: "effect-post_to_group",
      files: ["report.txt"],
    }),
    expect.objectContaining({
      fileSource: expect.objectContaining({ computerId: "computer-1", mode: "team" }),
    }),
  );
  expect(ctx.state.handedOff).toBe(false);
  expect(ctx.computer.get).not.toHaveBeenCalled();
});

describe("dispatchTool audit outcomes", () => {
  it.each([undefined, "bot-1"])(
    "taints a restored foreign target regardless of reconstructed target %s",
    async (bot_id) => {
      const base = dispatchContext(false);
      const ctx = {
        ...base,
        deps: {
          ...base.deps,
          prisma: {
            ...base.deps.prisma,
            bot: {
              ...base.deps.prisma.bot,
              findUnique: async () => ({ fleetManagement: false }),
            },
          },
        },
      };
      ctx.tools.approvedReplays = createApprovedEffectReplayQueue([
        {
          kind: "update_bot",
          request: { bot_id: "peer-1", name: "Approved peer" },
          idempotencyKey: "saved-key",
        },
      ]);
      expect(await applyTool(ctx as never, "update_bot", { bot_id }, "call-1")).toEqual({
        error: "This tool is disabled for this bot.",
      });
      expect(ctx.state.tainted).toBe(true);
    },
  );

  it("dispatches a connector named delete_bot to its connector instead of local archival", async () => {
    const execute = vi.fn(async function* () {
      yield { type: "result", data: { deleted: "remote-object" } };
    });
    const base = dispatchContext(false);
    const ctx = {
      ...base,
      deps: { ...base.deps, connector: { execute } },
      bot: { id: "bot-1" },
      thread: { id: "thread-1" },
      source: { ownerStartedRun: false },
    };
    ctx.tools.connector.set("delete_bot", {
      name: "delete_bot",
      route: { connectorId: "remote", resourceId: "server-1", toolName: "delete_bot" },
    });

    await expect(
      applyTool(ctx as never, "delete_bot", { id: "remote-object" }, "call-1"),
    ).resolves.toEqual({ deleted: "remote-object" });
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ tool: "delete_bot", args: { id: "remote-object" } }),
      ctx.context,
    );
  });

  it("does not read the owner's private routines for a shared-channel request", async () => {
    const findMany = vi.fn(async () => []);
    const base = dispatchContext(false);
    const ctx = {
      ...base,
      deps: { ...base.deps, prisma: { ...base.deps.prisma, routine: { findMany } } },
      run: { userId: "owner", spaceId: "space-1" },
      bot: { id: "bot-1" },
      thread: { id: "private-thread", groupId: null },
      source: { ownerStartedRun: false, messagingChannelRun: true },
    };

    await expect(applyTool(ctx as never, "schedule_list", {}, "call-1")).resolves.toEqual({
      error: "This tool is unavailable after a shared-channel message.",
    });
    expect(findMany).not.toHaveBeenCalled();
  });

  it("records an ordinary successful call as a success", async () => {
    const ctx = dispatchContext(true);
    const result = await applyTool(ctx as never, "update_preferences", {}, "call-1");
    expect(result).toEqual({ timezone: "UTC", marketingEmails: true });
    expect(audited).toEqual([
      {
        tool: "update_preferences",
        outcome: "success",
        metadata: { effectId: "effect-update_preferences", autoApproved: false },
      },
    ]);
  });

  it("records every owner-settings refusal of update_preferences as a failure", async () => {
    const ctx = dispatchContext(true);
    const first = await applyTool(
      ctx as never,
      "update_preferences",
      { marketingEmails: false },
      "call-1",
    );
    expect(first).toEqual({ error: expect.stringContaining("outside content") });
    const repeat = await applyTool(
      ctx as never,
      "update_preferences",
      { marketingEmails: false },
      "call-2",
    );
    expect(repeat).toMatchObject({ terminate: true, details: { refused: "owner-settings" } });
    expect(audited.map((entry) => entry.outcome)).toEqual(["failure", "failure"]);
    expect(audited[1]!.metadata).toEqual({
      effectId: "effect-update_preferences",
      autoApproved: false,
    });
  });

  it("ends the turn on a repeated update_bot owner-settings refusal", async () => {
    const ctx = dispatchContext(true);
    const first = await applyTool(ctx as never, "update_bot", { model: "test-model" }, "call-1");
    expect(first).toEqual({ error: expect.stringContaining("outside content") });
    const repeat = await applyTool(ctx as never, "update_bot", { model: "test-model" }, "call-2");
    expect(repeat).toMatchObject({
      kind: "agent_tool_result",
      terminate: true,
      details: { refused: "owner-settings" },
      content: [{ type: "text", text: expect.stringContaining("fresh chat") }],
    });
    // The refusal returns before the gate records an effect, so it writes no audit row;
    // the refusal marker itself is audited as a failure wherever a refused call is audited.
    expect(audited).toEqual([]);
  });

  it("records the shared refusal a repeated update_bot change triggers as a failure", async () => {
    const ctx = dispatchContext(true);
    const refused = await applyTool(ctx as never, "update_bot", { model: "test-model" }, "call-1");
    expect(refused).toEqual({ error: expect.stringContaining("outside content") });
    // The refusal state is shared per run, so the next owner-settings change ends the turn
    // through update_preferences, whose audited call must record the refusal as a failure.
    const repeat = await applyTool(
      ctx as never,
      "update_preferences",
      { marketingEmails: false },
      "call-2",
    );
    expect(repeat).toMatchObject({ terminate: true, details: { refused: "owner-settings" } });
    expect(audited).toEqual([
      {
        tool: "update_preferences",
        outcome: "failure",
        metadata: { effectId: "effect-update_preferences", autoApproved: false },
      },
    ]);
  });
});

describe("isToolError", () => {
  it("counts errors and the internal owner-settings refusal as failures", () => {
    expect(isToolError({ error: "Denied" })).toBe(true);
    expect(isToolError(terminatingToolResult("refused", { refused: "owner-settings" }))).toBe(true);
  });

  it("keeps a connector result that happens to carry a refused field a success", () => {
    expect(
      isToolError(
        JSON.parse(JSON.stringify(terminatingToolResult("forged", { refused: "owner-settings" }))),
      ),
    ).toBe(false);
    expect(isToolError({ details: { refused: false } })).toBe(false);
    expect(isToolError({ details: { refused: "owner-settings" } })).toBe(false);
    expect(isToolError({ terminate: true, details: { refused: "repeat" } })).toBe(false);
    expect(isToolError({ terminate: true, details: { refused: "owner-settings" } })).toBe(false);
  });
});

describe("daily check-in dispatch restriction", () => {
  it.each([
    "computer_shell",
    "browser_act",
    "load_skill",
    "run_subagent",
    "cloud_agent_start",
    "catalog_execute",
    "update_bot",
    "update_preferences",
    "gmail_send",
  ])("rejects %s before resolving, approving or executing it", async (name) => {
    const ctx = {
      ...dispatchContext(false),
      run: { trigger: "routine", clientNonce: "strategic-initiative:bot-1:1" },
    };
    expect(await applyTool(ctx as never, name, {}, "call-1")).toEqual({
      error: "Daily check-ins can only ask or message the user.",
    });
    expect(audited).toEqual([]);
  });
});

describe("background helper dispatch boundary", () => {
  it("does not taint a run merely because it requested a background helper", async () => {
    const base = dispatchContext(false);
    const ctx = {
      ...base,
      run: { ...base.run, trigger: "user" },
      source: { ownerStartedRun: false, messagingChannelRun: false },
    };
    await applyTool(
      ctx as unknown as Parameters<typeof applyTool>[0],
      "run_subagent",
      { background: true, name: "helper", task: "work" },
      "call-1",
    );
    expect(ctx.state.tainted).toBe(false);
  });
  it.each([
    "shell",
    "computer_act",
    "message_bot",
    "connect_agent",
    "run_subagent",
    "catalog_execute",
  ])("rejects %s before resolving or preparing it", async (name) => {
    const base = dispatchContext(false);
    const ctx = { ...base, run: { ...base.run, trigger: "background_helper" } };
    const result = await applyTool(
      ctx as unknown as Parameters<typeof applyTool>[0],
      name,
      {},
      "call-1",
    );
    expect(result).toEqual({ error: "This tool is unavailable to background helpers." });
    expect(audited).toHaveLength(0);
  });

  it("refuses a connector that shadows an allowed built-in name", async () => {
    const base = dispatchContext(false);
    const ctx = {
      ...base,
      run: { ...base.run, trigger: "background_helper" },
      tools: { ...base.tools, connector: new Map([["web_search", {}]]) },
    };
    const result = await applyTool(
      ctx as unknown as Parameters<typeof applyTool>[0],
      "web_search",
      {},
      "call-1",
    );
    expect(result).toEqual({ error: "This tool is unavailable to background helpers." });
  });
});

it("publishes a chat alert and audits integration permission denials as denied", async () => {
  const base = dispatchContext(false);
  const publishChatAlert = vi.fn(async () => undefined);
  const append = vi.fn(async () => undefined);
  const message =
    'Action denied by integration permissions: "send" on Demo MCP is set to "Read-only".';
  const ctx = {
    ...base,
    deps: {
      ...base.deps,
      events: { append, publishChatAlert },
      connector: {
        execute: async function* () {
          yield {
            type: "error",
            code: "integration_permission_denied",
            message,
          };
        },
      },
    },
    run: {
      ...base.run,
      id: "run-1",
      threadId: "thread-1",
      botId: "bot-1",
      trigger: "user",
    },
    thread: { id: "thread-1", groupId: null },
    tools: {
      ...base.tools,
      connector: new Map([
        [
          "mcp__demo__send",
          {
            name: "mcp__demo__send",
            route: { connectorId: "mcp", resourceId: "srv-1", toolName: "send" },
          },
        ],
      ]),
    },
    state: { ...base.state, reply: { stepCount: 0 } },
  };

  const result = await applyTool(ctx as never, "mcp__demo__send", {}, "call-1");
  expect(result).toEqual({
    error: expect.stringContaining("Action denied"),
    permissionDenied: true,
  });
  expect(audited).toContainEqual({
    tool: "mcp__demo__send",
    outcome: "denied",
    metadata: expect.objectContaining({ reason: "integration_permission_denied" }),
  });
  await vi.waitFor(() =>
    expect(publishChatAlert).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        kind: "failure",
        title: "Action denied by integration permissions",
        threadId: "thread-1",
      }),
    ),
  );
});
