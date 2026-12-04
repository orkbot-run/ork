// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { AdapterContext, ArtifactStore, ComputerRef } from "@orkbot/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import * as runMessages from "./run-messages.js";
import { applyTool } from "./run-tools.js";
import { computerTools } from "./run-tools-computer.js";
import { DESKTOP_HELD_FOR_TAKEOVER_MESSAGE } from "./takeover-resume.js";

const computer: ComputerRef = { id: "c1", botId: "b1", kind: "fake", providerRef: "c1" };
const context: AdapterContext = {
  operationId: "op-1",
  traceId: "tr-1",
  spaceId: "space-1",
  userId: "user-1",
  signal: new AbortController().signal,
};

function makeCtx(overrides?: {
  acceptsImages?: boolean;
  screenshotAllowed?: boolean;
  heldForTakeover?: boolean;
  trigger?: string;
  withArtifacts?: boolean;
  teaching?: boolean;
}) {
  const bytes = new Uint8Array([137, 80, 78, 71]);
  const observe = vi.fn(async () => ({
    frameId: "frame-1",
    capturedAt: "2026-12-04T12:00:00.000Z",
    mimeType: "image/png" as const,
    image: bytes,
    width: 1280,
    height: 800,
  }));
  const put = vi.fn().mockResolvedValue({ id: "stored-shot-1" });
  const artifact = {
    findFirst: vi.fn().mockResolvedValue(null),
    create: vi.fn(async ({ data }) => ({ id: "artifact-shot-1", ...data })),
  };
  const tx = { artifact, $queryRaw: vi.fn().mockResolvedValue([]) };
  const ctx = {
    deps: {
      prisma: {
        taughtSkill: {
          findFirst: vi.fn().mockResolvedValue(overrides?.teaching ? { id: "skill-1" } : null),
        },
        artifact,
        $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx),
      },
      artifacts:
        overrides?.withArtifacts === false ? undefined : ({ put } as unknown as ArtifactStore),
      sandbox: { observe },
      events: { append: vi.fn(async () => {}), notify: vi.fn(async () => {}) },
      runtime: { describe: () => ({ capabilities: { scripted: false } }) },
    },
    run: {
      id: "run-1",
      spaceId: "space-1",
      userId: "user-1",
      botId: "b1",
      threadId: "thread-1",
      trigger: overrides?.trigger ?? "user",
    },
    bot: { id: "b1" },
    thread: { id: "thread-1", groupId: null },
    context,
    computer: {
      heldForTakeover: overrides?.heldForTakeover ?? false,
      graphical: true,
      graphicalToolsAllowed: overrides?.acceptsImages ?? true,
      pageBrowserAllowed: true,
      screenshotAllowed: overrides?.screenshotAllowed ?? true,
      acceptsImages: overrides?.acceptsImages ?? true,
      mode: "private" as const,
      checkpoint: { markDirty: () => {} },
      get: vi.fn(async () => computer),
    },
    tools: {
      offered: [],
      builtins: [],
      connector: new Map(),
      disabled: new Set<string>(),
      approvedReplays: { consume: () => undefined },
    },
    state: {
      handedOff: false,
      reply: { steps: [] },
      approval: { pausePending: false, request: undefined },
      effects: {
        counts: new Map(),
        occurrences: [],
        restoredPending: undefined,
        consumedIds: new Set(),
        pendingTurnCheckpoints: new Map(),
        storedTurnCheckpoint: undefined,
      },
      screen: { unchangedVisualStreak: { count: 0 } },
      toolCallStreak: { key: undefined, count: 0 },
      overLimitActionCalls: 0,
      toolResults: new Map(),
      tainted: false,
      ownerSettingsRefused: false,
      ownInstructionsBaseline: "",
      earlierAttempt: undefined,
      walletHosts: new Set(),
      terminalCheckpointComplete: false,
    },
    secrets: new Set<string>(),
  };
  return { ctx, observe, put, artifact };
}

describe("computer_screenshot tool", () => {
  it("captures the screen, attaches the PNG to chat, and returns metadata only even for text-only models", async () => {
    const publishSpy = vi.spyOn(runMessages, "publishMessage").mockResolvedValue(null as never);
    try {
      const { ctx, observe, put } = makeCtx({ acceptsImages: false });
      const call = {
        name: "computer_screenshot",
        args: { name: "desktop-error.png", description: "Checkout dialog" },
        executionId: "exec-1",
        finish: async (result: unknown) => result,
      };
      const result = await computerTools.computer_screenshot!(ctx as never, call as never);
      expect(observe).toHaveBeenCalledOnce();
      expect(put).toHaveBeenCalledWith(
        expect.objectContaining({ name: "desktop-error.png", mimeType: "image/png" }),
        expect.anything(),
      );
      expect(publishSpy).toHaveBeenCalledWith(expect.anything(), ctx.run, "bot", [
        expect.objectContaining({
          kind: "image",
          artifactId: "artifact-shot-1",
          name: "desktop-error.png",
        }),
      ]);
      expect(result).toEqual({
        ok: true,
        artifactId: "artifact-shot-1",
        name: "desktop-error.png",
        width: 1280,
        height: 800,
        capturedAt: "2026-12-04T12:00:00.000Z",
      });
    } finally {
      publishSpy.mockRestore();
    }
  });

  it("refuses when takeover holds the screen, artifacts are absent, or trigger is background", async () => {
    const held = makeCtx({ heldForTakeover: true });
    expect(
      await computerTools.computer_screenshot!(
        held.ctx as never,
        {
          name: "computer_screenshot",
          args: {},
          executionId: "e1",
          finish: async (r: unknown) => r,
        } as never,
      ),
    ).toEqual({ error: DESKTOP_HELD_FOR_TAKEOVER_MESSAGE });
    expect(held.observe).not.toHaveBeenCalled();

    const noArtifacts = makeCtx({ withArtifacts: false });
    expect(
      await computerTools.computer_screenshot!(
        noArtifacts.ctx as never,
        {
          name: "computer_screenshot",
          args: {},
          executionId: "e2",
          finish: async (r: unknown) => r,
        } as never,
      ),
    ).toEqual({ error: "artifact storage unavailable" });

    for (const trigger of ["tickets", "background_helper"]) {
      const bg = makeCtx({ trigger });
      expect(
        await computerTools.computer_screenshot!(
          bg.ctx as never,
          {
            name: "computer_screenshot",
            args: {},
            executionId: `e-${trigger}`,
            finish: async (r: unknown) => r,
          } as never,
        ),
      ).toEqual({ error: "Computer screenshots are unavailable in this run." });
      expect(bg.observe).not.toHaveBeenCalled();
    }

    const disabled = makeCtx({ screenshotAllowed: false });
    expect(await applyTool(disabled.ctx as never, "computer_screenshot", {}, "e4")).toEqual({
      error: "Computer screenshots are unavailable in this run.",
    });
  });
});
