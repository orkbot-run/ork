// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// Inherited Apache material is preserved; loop identity and producer-stop changes are Ork additions.

import { describe, expect, it } from "vitest";
import { observationToolResult } from "./computer-tools.js";
import {
  advanceOverLimitActionCalls,
  advanceToolCallLoopGuard,
  advanceToolResultStreak,
  advanceTurnToolResultStreak,
  isFailedToolResultFingerprint,
  isLoopGuardStopText,
  loopGuardStopText,
  MAX_CONSECUTIVE_IDENTICAL_TOOL_CALLS,
  MAX_CONSECUTIVE_OVER_LIMIT_ACTION_CALLS,
  overLimitStopText,
  sameToolResultStopText,
  toolCallStreakLength,
  toolResultFingerprint,
} from "./tool-loop.js";

const answer = (text: string) => toolResultFingerprint({ content: [{ type: "text", text }] });
const failure = (text = "missing script") => toolResultFingerprint(undefined, new Error(text));

it("counts a repeated model-visible result only for the same tool", () => {
  const result = { content: [{ type: "text", text: "unchanged" }] };
  const first = advanceToolResultStreak(undefined, { name: "read_file", result });
  const repeat = advanceToolResultStreak(first, { name: "read_file", result: { ...result } });
  expect(repeat.count).toBe(2);
  expect(advanceToolResultStreak(repeat, { name: "web_fetch", result }).count).toBe(1);
  expect(
    advanceToolResultStreak(repeat, { name: "read_file", result: { ...result, isError: true } })
      .count,
  ).toBe(1);
  expect(isLoopGuardStopText(sameToolResultStopText("Read file", 25))).toBe(true);
});

describe("advanceTurnToolResultStreak", () => {
  const errResult = (text = "bad request") => ({
    content: [{ type: "text", text }],
    details: { error: text },
    isError: true,
  });
  const okResult = (text = "unchanged") => ({ content: [{ type: "text", text }] });

  it("delegates single-call turns for both success and failure", () => {
    const ok1 = advanceTurnToolResultStreak(undefined, [{ name: "read_file", result: okResult() }]);
    const ok2 = advanceTurnToolResultStreak(ok1, [{ name: "read_file", result: okResult() }]);
    expect(ok2?.count).toBe(2);
    expect(isFailedToolResultFingerprint(ok2?.fingerprint ?? "")).toBe(false);

    const err1 = advanceTurnToolResultStreak(ok2, [
      { name: "request_secret", result: errResult() },
    ]);
    expect(err1?.count).toBe(1);
    expect(isFailedToolResultFingerprint(err1?.fingerprint ?? "")).toBe(true);
  });

  it("advances multi-call batches when every call fails identically on the same tool", () => {
    let streak: ReturnType<typeof advanceTurnToolResultStreak>;
    for (let turn = 1; turn <= MAX_CONSECUTIVE_IDENTICAL_TOOL_CALLS; turn += 1) {
      streak = advanceTurnToolResultStreak(streak, [
        { name: "request_secret", result: errResult("oneTimeCode rejected") },
        { name: "request_secret", result: errResult("oneTimeCode rejected") },
      ]);
      expect(streak?.count).toBe(turn);
    }
    expect(streak?.count).toBe(MAX_CONSECUTIVE_IDENTICAL_TOOL_CALLS);
    expect(isFailedToolResultFingerprint(streak?.fingerprint ?? "")).toBe(true);
  });

  it("resets on empty, non-failing, mixed-tool, or distinct-error multi-call batches", () => {
    const failed = advanceTurnToolResultStreak(undefined, [
      { name: "request_secret", result: errResult("oneTimeCode rejected") },
    ]);
    expect(advanceTurnToolResultStreak(failed, [])).toBeUndefined();
    expect(
      advanceTurnToolResultStreak(failed, [
        { name: "request_secret", result: okResult("saved") },
        { name: "request_secret", result: okResult("saved") },
      ]),
    ).toBeUndefined();
    expect(
      advanceTurnToolResultStreak(failed, [
        { name: "request_secret", result: errResult("oneTimeCode rejected") },
        { name: "list_secrets", result: errResult("oneTimeCode rejected") },
      ]),
    ).toBeUndefined();
    expect(
      advanceTurnToolResultStreak(failed, [
        { name: "request_secret", result: errResult("oneTimeCode rejected") },
        { name: "request_secret", result: errResult("different error") },
      ]),
    ).toBeUndefined();
  });
});

/** The call that stops one command repeated with `seen(call)` as each call's answer, if any. */
function identicalStopsAt(seen: (call: number) => string | undefined) {
  let streak = { key: undefined as string | undefined, count: 0 };
  let previous: string | undefined;
  for (let call = 1; call <= 60; call += 1) {
    const result = advanceToolCallLoopGuard(streak, "shell", { command: "cat job.log" }, previous);
    streak = result.streak;
    if (result.stuck) return call;
    previous = seen(call);
  }
  return undefined;
}

describe("advanceToolCallLoopGuard", () => {
  it("counts nested reordered object keys and omitted undefined fields as identical calls", () => {
    let streak = { key: undefined as string | undefined, count: 0 };
    let stuck = false;
    for (let call = 0; call < 6; call += 1) {
      const args =
        call % 2
          ? { input: { path: "job.log", flags: { lines: 10, follow: false } } }
          : { input: { flags: { follow: false, lines: 10 }, path: "job.log", extra: undefined } };
      const next = advanceToolCallLoopGuard(streak, "read_file", args, failure());
      streak = next.streak;
      stuck = next.stuck;
    }
    expect(streak.count).toBe(6);
    expect(stuck).toBe(true);
  });

  it("keeps array order significant while canonicalizing their object elements", () => {
    const first = advanceToolCallLoopGuard({ key: undefined, count: 0 }, "batch", [
      { path: "one", optional: undefined },
      { path: "two" },
    ]);
    const same = advanceToolCallLoopGuard(first.streak, "batch", [
      { path: "one" },
      { optional: undefined, path: "two" },
    ]);
    expect(same.streak.count).toBe(2);
    expect(
      advanceToolCallLoopGuard(same.streak, "batch", [{ path: "two" }, { path: "one" }]).streak
        .count,
    ).toBe(1);
  });

  it("normalizes once and reuses the call identity when a fresh result restarts the streak", () => {
    let streak = advanceToolCallLoopGuard({ key: undefined, count: 0 }, "read_file", {
      path: "job.log",
      options: { follow: true, lines: 10 },
    }).streak;
    streak = advanceToolCallLoopGuard(
      streak,
      "read_file",
      { options: { lines: 10, follow: true }, path: "job.log" },
      answer("first result"),
    ).streak;
    let reads = 0;
    const next = advanceToolCallLoopGuard(
      streak,
      "read_file",
      {
        options: { lines: 10, follow: true },
        get path() {
          reads += 1;
          return "job.log";
        },
      },
      answer("new result"),
    );
    expect(reads).toBe(1);
    expect(next.streak.key).toBe(streak.key);
    expect(next.streak.count).toBe(2);
    expect(next.streak.results).toHaveLength(2);
    expect(next.stuck).toBe(false);
  });

  it("allows a parallel Open Connector batch with distinct action inputs", () => {
    let streak = { key: undefined as string | undefined, count: 0 };

    for (let index = 0; index < 20; index += 1) {
      const result = advanceToolCallLoopGuard(streak, "mcp__open-connector__execute_action", {
        actionId: "records.get",
        input: { recordId: index + 1 },
      });
      streak = result.streak;
      expect(result.stuck).toBe(false);
    }
  });

  it("stops six consecutive identical calls that return the same tool error", () => {
    let streak = { key: undefined as string | undefined, count: 0 };
    let stuck = false;

    for (let index = 0; index < 6; index += 1) {
      const result = advanceToolCallLoopGuard(streak, "shell", { command: "npm test" }, failure());
      streak = result.streak;
      stuck = result.stuck;
    }

    expect(stuck).toBe(true);
    expect(streak.count).toBe(6);
  });

  it("stops calls that differ only by a number in a text argument", () => {
    let streak = { key: undefined as string | undefined, count: 0 };
    let calls = 0;
    let stuck = false;

    while (!stuck && calls < 50) {
      calls += 1;
      const result = advanceToolCallLoopGuard(streak, "shell", { command: `echo noop-${calls}` });
      streak = result.streak;
      stuck = result.stuck;
    }

    expect(calls).toBe(25);
    expect(toolCallStreakLength(streak)).toBe(25);
  });

  it("reports the run that stopped it, identical or near-identical, in the stop text", () => {
    const stopText = (command: (call: number) => string) => {
      let streak = { key: undefined as string | undefined, count: 0 };
      for (let call = 1; call < 50; call += 1) {
        const result = advanceToolCallLoopGuard(
          streak,
          "shell",
          { command: command(call) },
          failure(),
        );
        streak = result.streak;
        if (result.stuck) return loopGuardStopText("shell", streak);
      }
      throw new Error("never stopped");
    };

    expect(stopText(() => "npm test")).toContain(" with the same input 6 times in a row");
    expect(stopText((call) => `echo noop-${call}`)).toContain(
      " with nearly the same input 25 times",
    );
    expect(isLoopGuardStopText(stopText(() => "npm test"))).toBe(true);
    expect(isLoopGuardStopText("An ordinary reply")).toBe(false);
    expect(isLoopGuardStopText(stopText((call) => `echo noop-${call}`))).toBe(true);
  });

  it("keeps the identical stop count when a longer similar streak precedes it", () => {
    let streak = { key: undefined as string | undefined, count: 0 };
    for (let call = 1; call <= 10; call += 1) {
      streak = advanceToolCallLoopGuard(streak, "shell", { command: `echo noop-${call}` }).streak;
    }
    for (let call = 0; call < 6; call += 1) {
      streak = advanceToolCallLoopGuard(
        streak,
        "shell",
        { command: "echo noop-11" },
        failure(),
      ).streak;
    }
    expect(loopGuardStopText("shell", streak)).toContain(" with the same input 6 times in a row");
  });

  it.each([
    ["shell", (n: number) => ({ command: `sed -n '${n * 100},${n * 100 + 99}p' big.log` })],
    ["browser_act", (n: number) => ({ actions: [{ kind: "click", ref: `e${n + 2}` }] })],
    ["browser_navigate", (n: number) => ({ url: `https://fixture.test/list?page=${n}` })],
  ])("lets a 12-step %s sequence that differs only by numbers finish", (name, input) => {
    let streak = { key: undefined as string | undefined, count: 0 };
    for (let step = 1; step <= 12; step += 1) {
      const result = advanceToolCallLoopGuard(streak, name, input(step));
      streak = result.streak;
      expect(result.stuck).toBe(false);
    }
  });

  it("lets a similar run broken by another call start over", () => {
    let streak = { key: undefined as string | undefined, count: 0 };
    for (let index = 0; index < 20; index += 1) {
      const command = index % 5 === 4 ? "pwd" : `echo noop-${index}`;
      const result = advanceToolCallLoopGuard(streak, "shell", { command });
      streak = result.streak;
      expect(result.stuck).toBe(false);
    }
  });

  it.each([
    ["the same failure", () => failure(), 6],
    ["the same answer", () => answer("Still loading"), 25],
    ["an unknown answer", () => undefined, 25],
    ["a new answer each time", (call: number) => answer(`Downloaded ${call * 10}%`), undefined],
    // Only the first switch is new; after that both are known.
    ["alternating failures", (call: number) => failure(call % 2 ? "a" : "b"), 7],
    ["alternating answers", (call: number) => answer(call % 2 ? "a" : "b"), 26],
    // The first failure, from call 5, starts the run the sixth failing call stops.
    ["a failure after four answers", (call: number) => (call <= 4 ? answer("ok") : failure()), 10],
    // Call 20's new answer starts the run over from it, so its 25th repeat stops.
    ["an answer that changes at call 20", (call: number) => answer(call < 20 ? "a" : "b"), 44],
    // A wait with transient errors: the first error starts the run over from call 4.
    ["one error in a wait", (call: number) => (call === 4 ? failure() : answer("pending")), 28],
    [
      "an error every third answer in a wait",
      (call: number) => (call % 3 === 1 && call > 1 ? failure() : answer("pending")),
      28,
    ],
    // A failing exit code can be a wait too (`sleep 30; test -f done`).
    [
      "a failing shell exit code",
      () => toolResultFingerprint({ stdout: "", stderr: "1 test failed", code: 1 }),
      25,
    ],
  ])("stops an identical repeat that got %s at the expected call", (_, seen, stopsAt) => {
    expect(identicalStopsAt(seen)).toBe(stopsAt);
  });

  it.each([
    ["identical", () => "npm test", 6],
    ["digits-only", (call: number) => `cat page-${call}.txt`, 25],
  ])("counts %s calls once per model response", (_, command, limit) => {
    const stopsAt = (response: (call: number) => number) => {
      let streak = { key: undefined as string | undefined, count: 0 };
      for (let call = 1; call <= limit; call += 1) {
        const result = advanceToolCallLoopGuard(
          streak,
          "shell",
          { command: command(call) },
          failure(),
          response(call),
        );
        streak = result.streak;
        if (result.stuck) return call;
      }
      return undefined;
    };

    expect(stopsAt(() => 1)).toBeUndefined();
    expect(stopsAt((call) => call)).toBe(limit);
  });

  it("fingerprints what the model saw, not timing details", () => {
    expect(toolResultFingerprint({ content: [{ type: "text", text: "ok" }], details: 1 })).toBe(
      toolResultFingerprint({ content: [{ type: "text", text: "ok" }], details: 2 }),
    );
    expect(failure("boom")).not.toBe(failure("bang"));
    expect(toolResultFingerprint({ error: "boom" })).toMatch(/^failed:/);
    expect(answer("boom")).not.toMatch(/^failed:/);
  });

  it("fingerprints screen results by frame, not capture time", () => {
    const screen = (frameId: string, capturedAt: string, unchangedVisualCount: number) =>
      observationToolResult(
        {
          frameId,
          capturedAt,
          image: new Uint8Array([1]),
          mimeType: "image/png",
          width: 1280,
          height: 800,
        },
        "computer acted",
        frameId,
        { unchangedVisualCount },
      );
    const first = screen("frame-a", "2026-01-01T00:00:00.000Z", 1);
    expect(toolResultFingerprint(first)).toBe(
      toolResultFingerprint(screen("frame-a", "2026-01-01T00:00:05.000Z", 2)),
    );
    expect(toolResultFingerprint(first)).not.toBe(
      toolResultFingerprint(screen("frame-b", "2026-01-01T00:00:05.000Z", 2)),
    );
  });
});

describe("advanceOverLimitActionCalls", () => {
  const over = { actions: Array.from({ length: 25 }, () => ({ kind: "click", x: 1, y: 1 })) };
  const ok = { actions: over.actions.slice(0, 24) };

  it("counts over-limit batches in a row across both action tools, even when they differ", () => {
    let count = 0;
    count = advanceOverLimitActionCalls(count, "computer_act", over);
    count = advanceOverLimitActionCalls(count, "browser_act", {
      actions: [...over.actions, ...over.actions],
    });
    count = advanceOverLimitActionCalls(count, "computer_act", over);
    expect(count).toBe(3);
    expect(count).toBeLessThan(MAX_CONSECUTIVE_OVER_LIMIT_ACTION_CALLS);
    expect(advanceOverLimitActionCalls(count, "computer_act", over)).toBe(
      MAX_CONSECUTIVE_OVER_LIMIT_ACTION_CALLS,
    );
  });

  it("counts expanded computer actions while leaving browser batches unexpanded", () => {
    const actions = Array.from({ length: 13 }, () => ({
      kind: "click",
      x: 1,
      y: 1,
      double: true,
    }));
    expect(advanceOverLimitActionCalls(3, "computer_act", { actions })).toBe(
      MAX_CONSECUTIVE_OVER_LIMIT_ACTION_CALLS,
    );
    expect(advanceOverLimitActionCalls(3, "computer_act", { actions: actions.slice(0, 12) })).toBe(
      0,
    );
    expect(advanceOverLimitActionCalls(3, "browser_act", { actions })).toBe(0);
  });

  it("ignores other tools and resets on a batch within the limit", () => {
    expect(advanceOverLimitActionCalls(2, "computer_observe", {})).toBe(2);
    expect(advanceOverLimitActionCalls(2, "computer_act", ok)).toBe(0);
    expect(advanceOverLimitActionCalls(2, "browser_act", undefined)).toBe(0);
  });
});

describe("overLimitStopText", () => {
  it("names the over-limit batches and is recognised as a loop-guard stop", () => {
    const text = overLimitStopText("Computer act", 4);
    expect(text).toContain("with too many actions 4 times in a row");
    expect(text).not.toContain("same input");
    expect(isLoopGuardStopText(text)).toBe(true);
  });
});
