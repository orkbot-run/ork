import { describe, expect, it } from "vitest";
import {
  formatChatLanguageInstruction,
  formatCurrentTimeInstruction,
  formatUserLanguageInstruction,
} from "./current-time.js";

describe("formatCurrentTimeInstruction", () => {
  it("anchors the present moment in UTC with the weekday and no sub-second noise", () => {
    const line = formatCurrentTimeInstruction(new Date("2026-09-17T14:55:41.123Z"));
    expect(line).toContain("Current date and time: Thursday, 2026-09-17T14:55:41Z (UTC).");
    expect(line).not.toContain(".123");
  });

  it("tells the model not to guess the date from training data or quoted timestamps", () => {
    const line = formatCurrentTimeInstruction(new Date("2026-01-01T00:00:00Z"));
    expect(line).toContain("Never infer today's date from your training data");
    expect(line).toContain("write absolute dates");
  });

  it("leads with the user's local time when their timezone is known", () => {
    // 09:15 UTC is 22:15 the same day in Auckland during daylight time (UTC+13).
    const line = formatCurrentTimeInstruction(new Date("2026-10-17T09:15:30Z"), "Pacific/Auckland");
    expect(line).toContain(
      "Current date and time for the user: Saturday, 2026-10-17 22:15 (UTC+13:00) (Pacific/Auckland). That is 2026-10-17T09:15:30Z (UTC).",
    );
    expect(line).toContain("Use the user's time zone for times you mention");
  });

  it("uses the local calendar date when it differs from UTC", () => {
    const line = formatCurrentTimeInstruction(new Date("2026-01-01T02:00:00Z"), "America/New_York");
    expect(line).toContain("Wednesday, 2025-12-31 21:00 (UTC-05:00) (America/New_York)");
  });

  it("falls back to UTC for a missing or unknown timezone", () => {
    const at = new Date("2026-09-17T14:55:41Z");
    const utc = "Current date and time: Thursday, 2026-09-17T14:55:41Z (UTC).";
    expect(formatCurrentTimeInstruction(at, null)).toContain(utc);
    expect(formatCurrentTimeInstruction(at, "Not/AZone")).toContain(utc);
  });

  it("defaults to the real clock", () => {
    const before = Date.now();
    const line = formatCurrentTimeInstruction();
    const match = /(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})Z/.exec(line);
    expect(match).not.toBeNull();
    const stamped = Date.parse(`${match![1]}Z`);
    expect(Math.abs(stamped - before)).toBeLessThan(5_000);
  });
});

describe("formatUserLanguageInstruction", () => {
  it("names the resolved app language for supported locales", () => {
    expect(formatUserLanguageInstruction("pl")).toContain("User's app language: Polish (pl).");
    expect(formatUserLanguageInstruction("pl-PL")).toContain("User's app language: Polish (pl).");
    expect(formatUserLanguageInstruction("zh-cmn-Hant-TW")).toContain(
      "User's app language: Traditional Chinese (zh-TW).",
    );
    expect(formatUserLanguageInstruction("en")).toContain("User's app language: English (en).");
  });

  it("returns undefined for missing or unrecognized locales", () => {
    expect(formatUserLanguageInstruction(null)).toBeUndefined();
    expect(formatUserLanguageInstruction(undefined)).toBeUndefined();
    expect(formatUserLanguageInstruction("")).toBeUndefined();
    expect(formatUserLanguageInstruction("xx-UNKNOWN")).toBeUndefined();
  });
});

describe("formatChatLanguageInstruction", () => {
  it("prefers organization default chat language over user locale and allows in-chat switching", () => {
    const line = formatChatLanguageInstruction({
      organizationDefaultLanguage: "pl",
      userLocale: "en",
    });
    expect(line).toContain("Organization default chat language: Polish (pl).");
    expect(line).toContain("by default");
    expect(line).toContain("if the user asks you to use another language");
    expect(line).toContain("for the rest of the messages in this chat");
  });

  it("falls back to the user locale when organization default language is unset or invalid", () => {
    expect(
      formatChatLanguageInstruction({
        organizationDefaultLanguage: null,
        userLocale: "de",
      }),
    ).toContain("User's app language: German (de).");
    expect(
      formatChatLanguageInstruction({
        organizationDefaultLanguage: "xx-INVALID",
        userLocale: "fr",
      }),
    ).toContain("User's app language: French (fr).");
  });

  it("returns undefined when neither language is recognized", () => {
    expect(
      formatChatLanguageInstruction({
        organizationDefaultLanguage: null,
        userLocale: null,
      }),
    ).toBeUndefined();
  });
});
