/**
 * Models have no clock. Without an explicit anchor they infer "now" from training data
 * or from timestamps that happen to appear in the conversation, and then reason about
 * deadlines, recency and scheduling from a stale date. Every turn states the real present
 * moment on the user message so that never has to be guessed; it stays out of the system
 * prompt so the cacheable prefix does not change every call.
 *
 * With the user's IANA timezone the user's local wall-clock time leads, so "tomorrow
 * morning" and "tonight" mean what the user means; the exact UTC instant stays alongside.
 * An unknown or invalid timezone falls back to UTC only.
 */
export function formatCurrentTimeInstruction(
  now: Date = new Date(),
  timeZone?: string | null,
): string {
  const iso = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  const local = timeZone ? localDateTime(now, timeZone) : undefined;
  const anchor = local
    ? `Current date and time for the user: ${local} (${timeZone}). That is ${iso} (UTC).`
    : `Current date and time: ${weekdayIn(now, "UTC")}, ${iso} (UTC).`;
  return [
    anchor,
    "Treat this as the present moment for everything you say and do.",
    local
      ? "Use the user's time zone for times you mention unless they ask otherwise, judge what is past, upcoming, or overdue from it, and write absolute dates rather than relative ones."
      : "Use it to judge what is past, upcoming, or overdue, convert it to the user's time zone when one is known, and write absolute dates rather than relative ones.",
    "Never infer today's date from your training data or from timestamps quoted in the conversation.",
  ].join(" ");
}

function weekdayIn(now: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone }).format(now);
}

export const APP_LOCALE_NAMES: Readonly<Record<string, string>> = {
  en: "English",
  pl: "Polish",
  de: "German",
  es: "Spanish",
  fr: "French",
  "pt-BR": "Portuguese (Brazil)",
  ja: "Japanese",
  ko: "Korean",
  "zh-CN": "Simplified Chinese",
  "zh-TW": "Traditional Chinese",
  ru: "Russian",
  tr: "Turkish",
  nl: "Dutch",
  he: "Hebrew",
  hi: "Hindi",
};

function resolveSupportedLanguage(raw: string): { code: string; name: string } | undefined {
  const normalized = raw.trim().replace(/_/g, "-");
  if (!normalized) return undefined;
  const direct = Object.keys(APP_LOCALE_NAMES).find(
    (code) => code.toLowerCase() === normalized.toLowerCase(),
  );
  if (direct) return { code: direct, name: APP_LOCALE_NAMES[direct]! };
  const parts = normalized.toLowerCase().split("-");
  const primary = parts[0] ?? "";
  let candidate = primary;
  if (primary === "pt") candidate = "pt-BR";
  else if (primary === "iw") candidate = "he";
  else if (primary === "zh") {
    candidate = ["hant", "tw", "hk", "mo"].includes(parts[1] ?? "") ? "zh-TW" : "zh-CN";
  }
  const name = APP_LOCALE_NAMES[candidate];
  return name ? { code: candidate, name } : undefined;
}

/**
 * Tell the model which language the user uses in the app so initial greetings, questions,
 * options, and generated profiles start in that language unless the user switches elsewhere.
 */
export function formatUserLanguageInstruction(locale?: string | null): string | undefined {
  if (!locale) return undefined;
  const resolved = resolveSupportedLanguage(locale);
  if (!resolved) return undefined;
  return `User's app language: ${resolved.name} (${resolved.code}). Reply and write questions, option labels, and newly generated bot descriptions or instructions in ${resolved.name} unless the conversation or the user's message uses or requests another language.`;
}

/** "Saturday, 2026-10-17 22:15 (UTC+13:00)", or undefined for an unusable timezone. */
export function localDateTime(now: Date, timeZone: string): string | undefined {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "long",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZoneName: "longOffset",
    }).formatToParts(now);
  } catch {
    return undefined;
  }
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  // "GMT+13:00" / "GMT" from longOffset, shown as UTC to match the instant beside it.
  const offset = part("timeZoneName").replace(/^GMT/, "UTC") || "UTC";
  return `${part("weekday")}, ${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")} (${offset === "UTC" ? "UTC+00:00" : offset})`;
}
