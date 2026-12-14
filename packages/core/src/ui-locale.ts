/**
 * Match a BCP-47 tag (`de-DE`, `pt`, `es-419`, `zh_Hans_CN`, legacy `iw`) to one of the
 * `supported` UI locales, else English. Each surface ships its own catalogs, so it passes its own
 * list.
 */
export function matchUiLocale<L extends string>(
  raw: string | null | undefined,
  supported: readonly L[],
): L | "en" {
  const candidate = uiLocaleCandidate(raw);
  return (supported as readonly string[]).includes(candidate) ? (candidate as L) : "en";
}

function uiLocaleCandidate(raw: string | null | undefined): string {
  if (!raw) return "en";
  const normalized = raw.trim().toLowerCase().replace(/_/g, "-");
  if (normalized === "pt" || normalized.startsWith("pt-")) return "pt-BR";
  if (normalized === "es" || normalized.startsWith("es-")) return "es";
  // `iw` is the legacy ISO 639 code for Hebrew that some browsers and Android still report.
  if (normalized === "iw" || normalized.startsWith("iw-")) return "he";
  // Explicit script takes precedence over region (for example zh-Hans-TW), and extlang tags can
  // precede the script/region (zh-cmn-Hant-TW). Ignore singleton extension sequences (`-u-`, `-x-`).
  const [language, ...rest] = normalized.split("-");
  if (language === "zh") {
    const primaryParts: string[] = [];
    for (const part of rest) {
      if (part.length <= 1) break;
      primaryParts.push(part);
    }
    if (primaryParts.includes("hans")) return "zh-CN";
    if (
      primaryParts.some(
        (part) => part === "hant" || part === "tw" || part === "hk" || part === "mo",
      )
    ) {
      return "zh-TW";
    }
    return "zh-CN";
  }
  return language ?? "";
}

/** Repair a language write overtaken by a local choice while the request was in flight. */
export async function reportUiLocale<L extends string>(
  current: () => L,
  write: (locale: L) => Promise<unknown>,
): Promise<void> {
  let locale: L;
  do {
    locale = current();
    await write(locale);
  } while (current() !== locale);
}
