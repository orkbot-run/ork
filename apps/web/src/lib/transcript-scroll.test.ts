// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  estimateTranscriptRowHeight,
  isLinuxWebKit,
  longReplyScrollTop,
  scaleLinuxWebKitWheelDelta,
  shouldDelegateWheelToChild,
  transcriptCanSnapAfterFrame,
  transcriptIsNearEnd,
  transcriptMovedDown,
} from "./transcript-scroll.js";

describe("longReplyScrollTop", () => {
  const viewport = { top: 20, height: 500, scrollTop: 400 };

  it("positions the first line below the header even after the reply grows below it", () => {
    expect(longReplyScrollTop(viewport, { top: -25, height: 700 }, 64)).toBe(291);
    expect(longReplyScrollTop(viewport, { top: -25, height: 1_200 }, 64)).toBe(291);
  });

  it("keeps the normal tail-follow behavior for replies that fit", () => {
    expect(longReplyScrollTop(viewport, { top: 40, height: 436 }, 64)).toBeUndefined();
    expect(
      longReplyScrollTop({ ...viewport, height: 0 }, { top: 40, height: 700 }, 64),
    ).toBeUndefined();
  });
});

describe("transcriptIsNearEnd", () => {
  it("follows only while the viewport is within 80px of the latest message", () => {
    expect(transcriptIsNearEnd({ scrollHeight: 1_000, scrollTop: 421, clientHeight: 500 })).toBe(
      true,
    );
    expect(transcriptIsNearEnd({ scrollHeight: 1_000, scrollTop: 420, clientHeight: 500 })).toBe(
      false,
    );
  });
});

describe("transcriptCanSnapAfterFrame", () => {
  it("does not snap after the reader moves while the frame is queued", () => {
    const transcript = { scrollTop: 950 };
    expect(transcriptCanSnapAfterFrame(transcript, transcript, 950)).toBe(true);
    transcript.scrollTop = 920;
    expect(transcriptCanSnapAfterFrame(transcript, transcript, 950)).toBe(false);
  });

  it("does not snap a replacement transcript", () => {
    const queuedTranscript = { scrollTop: 950 };
    const replacementTranscript = { scrollTop: 950 };
    expect(transcriptCanSnapAfterFrame(replacementTranscript, queuedTranscript, 950)).toBe(false);
  });
});

describe("transcriptMovedDown", () => {
  it("does not treat an uninitialized baseline as downward movement", () => {
    expect(transcriptMovedDown(null, 920)).toBe(false);
    expect(transcriptMovedDown(950, 920)).toBe(false);
    expect(transcriptMovedDown(920, 950)).toBe(true);
  });
});

describe("estimateTranscriptRowHeight", () => {
  it("estimates compact user bubbles near the minimum row height", () => {
    const height = estimateTranscriptRowHeight({
      kind: "message",
      message: { role: "user", blocks: [{ kind: "text", text: "ok" }] },
    });
    expect(height).toBeGreaterThanOrEqual(44);
    expect(height).toBeLessThanOrEqual(64);
  });

  it("scales proportionally for long markdown replies with tables", () => {
    const tableRows = Array.from(
      { length: 12 },
      (_, i) => `| Item ${i} | Details value ${i} |`,
    ).join("\n");
    const height = estimateTranscriptRowHeight({
      kind: "message",
      message: {
        role: "bot",
        blocks: [
          { kind: "text", text: `${"Paragraph line of explanation.\n".repeat(40)}${tableRows}` },
        ],
      },
    });
    expect(height).toBeGreaterThan(1_000);
    expect(height).toBeLessThanOrEqual(4_500);
  });

  it("accounts for ask, image, steps, dividers, and voice chats", () => {
    const voice = estimateTranscriptRowHeight(
      { kind: "voiceChat" },
      { hasSeparator: true, hasUnreadDivider: true },
    );
    expect(voice).toBe(192);

    const askNoTools = estimateTranscriptRowHeight(
      {
        kind: "message",
        message: { role: "bot", blocks: [{ kind: "steps", steps: [1, 2] }, { kind: "ask" }] },
      },
      { showToolActivity: false },
    );
    const askWithTools = estimateTranscriptRowHeight(
      {
        kind: "message",
        message: { role: "bot", blocks: [{ kind: "steps", steps: [1, 2] }, { kind: "ask" }] },
      },
      { showToolActivity: true },
    );
    expect(askWithTools).toBe(askNoTools + 48);

    const imageHeight = estimateTranscriptRowHeight({
      kind: "message",
      message: { role: "bot", blocks: [{ kind: "image" }] },
    });
    expect(imageHeight).toBeGreaterThanOrEqual(260);
  });
});

describe("isLinuxWebKit", () => {
  it("matches Linux WebKitGTK while excluding Chromium, Firefox, macOS, Windows, Android, and jsdom", () => {
    expect(
      isLinuxWebKit(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
      ),
    ).toBe(true);
    expect(
      isLinuxWebKit(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      ),
    ).toBe(false);
    expect(
      isLinuxWebKit("Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0"),
    ).toBe(false);
    expect(
      isLinuxWebKit(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
      ),
    ).toBe(false);
    expect(
      isLinuxWebKit(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Edg/126.0.0.0",
      ),
    ).toBe(false);
    expect(
      isLinuxWebKit(
        "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Mobile Safari/537.36",
      ),
    ).toBe(false);
    expect(
      isLinuxWebKit("Mozilla/5.0 (linux) AppleWebKit/537.36 (KHTML, like Gecko) jsdom/24.0.0"),
    ).toBe(false);
  });
});

describe("scaleLinuxWebKitWheelDelta", () => {
  it("boosts small pixel ticks, tapers larger deltas, handles line/page modes, and caps extremes", () => {
    expect(scaleLinuxWebKitWheelDelta(0, 0, 600)).toBe(0);
    expect(scaleLinuxWebKitWheelDelta(40, 0, 600)).toBe(100);
    expect(scaleLinuxWebKitWheelDelta(53, 0, 600)).toBe(132.5);
    expect(scaleLinuxWebKitWheelDelta(-53, 0, 600)).toBe(-132.5);
    expect(scaleLinuxWebKitWheelDelta(120, 0, 600)).toBe(240);
    expect(scaleLinuxWebKitWheelDelta(-1, 1, 600)).toBe(-100);
    expect(scaleLinuxWebKitWheelDelta(-1, 2, 600)).toBe(-450);
    expect(scaleLinuxWebKitWheelDelta(-2000, 0, 600)).toBe(-450);
  });
});

describe("shouldDelegateWheelToChild", () => {
  it("delegates only when an inner scrollable container can still move in deltaY direction", () => {
    const scroller = document.createElement("div");
    const child = document.createElement("div");
    const inner = document.createElement("span");
    child.style.overflowY = "auto";
    child.append(inner);
    scroller.append(child);

    Object.defineProperties(child, {
      clientHeight: { value: 100, configurable: true },
      scrollHeight: { value: 300, configurable: true },
    });

    child.scrollTop = 50;
    expect(shouldDelegateWheelToChild(inner, scroller, -20)).toBe(true);
    expect(shouldDelegateWheelToChild(inner, scroller, 20)).toBe(true);

    child.scrollTop = 0;
    expect(shouldDelegateWheelToChild(inner, scroller, -20)).toBe(false);
    expect(shouldDelegateWheelToChild(inner, scroller, 20)).toBe(true);

    child.scrollTop = 200;
    expect(shouldDelegateWheelToChild(inner, scroller, 20)).toBe(false);
    expect(shouldDelegateWheelToChild(inner, scroller, -20)).toBe(true);

    const nonScrollable = document.createElement("div");
    const nonScrollableInner = document.createElement("span");
    nonScrollable.style.overflowY = "visible";
    Object.defineProperties(nonScrollable, {
      clientHeight: { value: 100, configurable: true },
      scrollHeight: { value: 300, configurable: true },
    });
    nonScrollable.scrollTop = 50;
    nonScrollable.append(nonScrollableInner);
    scroller.append(nonScrollable);
    expect(shouldDelegateWheelToChild(nonScrollableInner, scroller, -20)).toBe(false);
  });
});
