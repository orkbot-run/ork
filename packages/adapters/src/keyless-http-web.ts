// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited web fetching is preserved. Bounded article parsing follows LICENSE.md.

import { Readability } from "@mozilla/readability";
import type {
  AdapterContext,
  WebFetchRequest,
  WebFetchResult,
  WebProvider,
  WebSearchHit,
  WebSearchRequest,
} from "@orkbot/adapter-kit";
import { urlSite } from "@orkbot/core/egress";
import { JSDOM } from "jsdom";
import { clampMaxChars, clampMaxResults, clampOffset, pageWindow } from "./web-limits.js";
import type { ResolveHostname } from "./web-ssrf.js";
import { fetchSafeWebText } from "./web-ssrf.js";

export {
  clampMaxChars,
  clampMaxResults,
  DEFAULT_WEB_FETCH_MAX_CHARS,
  DEFAULT_WEB_SEARCH_MAX_RESULTS,
  MAX_WEB_FETCH_MAX_CHARS,
  MAX_WEB_SEARCH_RESULTS,
  MIN_WEB_FETCH_MAX_CHARS,
} from "./web-limits.js";

const DEFAULT_SEARCH_ENDPOINT = "https://html.duckduckgo.com/html/";
// Large pages use a linear text scan before spending time building a DOM.
const MAX_READABILITY_ELEMENTS = 10_000;
const MAX_READABILITY_SOURCE_LENGTH = 512 * 1024;

export type KeylessHtmlSearchBackend = {
  id: string;
  endpoint: string;
  parse(html: string, maxResults: number): WebSearchHit[];
};

export type KeylessHttpWebOptions = {
  fetch?: typeof globalThis.fetch;
  resolveHostname?: ResolveHostname;
  searchBackend?: KeylessHtmlSearchBackend;
  searchTimeoutMs?: number;
  fetchTimeoutMs?: number;
  maxBufferBytes?: number;
  userAgent?: string;
};

/** HTML search backend using DuckDuckGo’s public HTML form. One keyless option, not the interface. */
export const duckDuckGoHtmlSearchBackend: KeylessHtmlSearchBackend = {
  id: "duckduckgo-html",
  endpoint: DEFAULT_SEARCH_ENDPOINT,
  parse: parseDuckDuckGoResults,
};

/** No API key, no sandbox, no JS execution. */
export class KeylessHttpWebProvider implements WebProvider {
  private readonly fetchImpl?: typeof globalThis.fetch;
  private readonly resolveHostname?: ResolveHostname;
  private readonly searchBackend: KeylessHtmlSearchBackend;
  private readonly searchTimeoutMs: number;
  private readonly fetchTimeoutMs: number;
  private readonly maxBufferBytes: number;
  private readonly userAgent: string;

  constructor(options: KeylessHttpWebOptions = {}) {
    this.fetchImpl = options.fetch;
    this.resolveHostname = options.resolveHostname;
    this.searchBackend = options.searchBackend ?? duckDuckGoHtmlSearchBackend;
    this.searchTimeoutMs = options.searchTimeoutMs ?? 15_000;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? 15_000;
    this.maxBufferBytes = options.maxBufferBytes ?? 5 * 1024 * 1024;
    this.userAgent = options.userAgent ?? "Ork/0.1 (+https://github.com/orkbot-run/ork; web tools)";
  }

  describe() {
    return {
      id: "keyless-http",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: {
        search: true,
        fetch: true,
        keyless: true,
        native: false,
        readability: true,
      },
    };
  }

  async search(request: WebSearchRequest, context: AdapterContext): Promise<WebSearchHit[]> {
    const query = request.query.trim();
    if (!query) throw new Error("query is required");
    const maxResults = clampMaxResults(request.maxResults);
    const searchUrl = new URL(this.searchBackend.endpoint);
    searchUrl.searchParams.set("q", query);
    const { body } = await fetchSafeWebText(searchUrl.href, {
      fetch: this.fetchImpl,
      resolveHostname: this.resolveHostname,
      timeoutMs: this.searchTimeoutMs,
      maxBytes: 1024 * 1024,
      userAgent: this.userAgent,
      signal: request.signal ?? context.signal,
    });
    return this.searchBackend.parse(body, maxResults);
  }

  async fetch(request: WebFetchRequest, context: AdapterContext): Promise<WebFetchResult> {
    const maxChars = clampMaxChars(request.maxChars);
    const offset = clampOffset(request.offset);
    const { url, body, contentType } = await fetchSafeWebText(request.url, {
      fetch: this.fetchImpl,
      resolveHostname: this.resolveHostname,
      timeoutMs: this.fetchTimeoutMs,
      maxBytes: this.maxBufferBytes,
      userAgent: this.userAgent,
      signal: request.signal ?? context.signal,
    });
    if (!body.trim()) throw new Error(`Failed to fetch content from ${url}`);
    const mediaType = contentType?.split(";", 1)[0]?.trim().toLowerCase();
    const preserveBody =
      mediaType === "text/plain" ||
      mediaType === "text/markdown" ||
      mediaType === "application/json" ||
      (mediaType?.includes("/") && mediaType.endsWith("+json"));
    const extracted = preserveBody
      ? { title: "Untitled", text: body }
      : extractReadableText(body, url);
    return {
      url,
      title: extracted.title,
      ...pageWindow(extracted.text.slice(offset), maxChars, offset),
    };
  }
}

export function parseDuckDuckGoResults(html: string, maxResults: number): WebSearchHit[] {
  const dom = new JSDOM(html, { url: DEFAULT_SEARCH_ENDPOINT });
  try {
    const document = dom.window.document;
    const results: WebSearchHit[] = [];

    for (const node of Array.from(document.querySelectorAll(".result"))) {
      const link = node.querySelector("a.result__a");
      if (!link) continue;
      const title = normalizeWhitespace(link.textContent ?? "");
      let url: string;
      try {
        url = unwrapDuckDuckGoUrl(link.getAttribute("href") ?? "");
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
        url = parsed.href;
      } catch {
        continue;
      }
      const snippet = normalizeWhitespace(
        node.querySelector(".result__snippet")?.textContent ?? "",
      );
      if (title && url) results.push({ title, url, snippet });
      if (results.length >= maxResults) break;
    }
    if (
      results.length === 0 &&
      document.querySelector(".anomaly-modal, #challenge-form, form[action*='challenge']") !== null
    ) {
      throw new Error("Web search is temporarily unavailable; fetch a known URL directly instead.");
    }
    return results;
  } finally {
    dom.window.close();
  }
}

function unwrapDuckDuckGoUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl, DEFAULT_SEARCH_ENDPOINT);
    const target = parsed.searchParams.get("uddg");
    if (target) return target;
    return parsed.href;
  } catch {
    return rawUrl;
  }
}

export function extractReadableText(html: string, url: string): { title: string; text: string } {
  const readable = extractWithReadability(html, url);
  if (readable) return readable;
  return stripHtmlFallback(html);
}

const PROSE_BLOCK_TAGS = new Set([
  "ARTICLE",
  "BLOCKQUOTE",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "P",
  "PRE",
  "SECTION",
]);

const COMPACT_BLOCK_TAGS = new Set([
  "ADDRESS",
  "ASIDE",
  "DD",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "HEADER",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "TABLE",
  "TR",
  "UL",
]);

const SKIPPED_DOM_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "TEMPLATE"]);
const MAX_HUB_LINKS = 25;
const MAX_HUB_LINK_LABEL_CHARS = 120;

function structuredDomText(root: Element): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const text = node.nodeValue?.replace(/\s+/g, " ");
      if (text) parts.push(text);
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    const tag = element.tagName;
    if (SKIPPED_DOM_TAGS.has(tag)) return;
    if (tag === "BR" || tag === "HR") {
      parts.push("\n");
      return;
    }
    const boundary = PROSE_BLOCK_TAGS.has(tag) ? "\n\n" : COMPACT_BLOCK_TAGS.has(tag) ? "\n" : "";
    if (boundary) parts.push(boundary);
    for (const child of Array.from(element.childNodes)) walk(child);
    if (tag === "TD" || tag === "TH") parts.push(" ");
    else if (boundary) parts.push(boundary);
  };
  walk(root);
  return normalizeArticleText(parts.join(""))
    .replace(/\n[ \t]/g, "\n")
    .trim();
}

function collectSameSiteLinks(
  root: Element,
  pageUrl: string,
): Array<{ label: string; href: string }> {
  const pageSite = urlSite(pageUrl);
  if (!pageSite) return [];
  const seen = new Set<string>();
  const links: Array<{ label: string; href: string }> = [];
  for (const anchor of Array.from(root.querySelectorAll("a[href]"))) {
    const href = (anchor as HTMLAnchorElement).href;
    if (!href || href === pageUrl || seen.has(href) || urlSite(href) !== pageSite) continue;
    const label = normalizeWhitespace(anchor.textContent ?? "");
    if (!label || label.length > MAX_HUB_LINK_LABEL_CHARS) continue;
    seen.add(href);
    links.push({ label, href });
    if (links.length >= MAX_HUB_LINKS) break;
  }
  return links;
}

function extractWithReadability(html: string, url: string): { title: string; text: string } | null {
  if (html.length > MAX_READABILITY_SOURCE_LENGTH) return null;
  let openings = 0;
  for (const _ of html.matchAll(/<[a-z]/gi)) {
    if (++openings > MAX_READABILITY_ELEMENTS) return null;
  }
  try {
    const dom = new JSDOM(html, { url });
    try {
      const doc = dom.window.document;
      if (!doc.body || doc.body.tagName === "FRAMESET") return null;
      const pageTitle = normalizeWhitespace(doc.title ?? "") || "Untitled";
      const bodyWithoutFooter = doc.body.cloneNode(true) as Element;
      for (const footer of Array.from(
        bodyWithoutFooter.querySelectorAll('footer, [role="contentinfo"]'),
      )) {
        footer.remove();
      }
      const nonFooterText = structuredDomText(bodyWithoutFooter);
      const fullBodyText = structuredDomText(doc.body);
      const hasNonFooter = nonFooterText.length >= 20;
      const baseText = hasNonFooter ? nonFooterText : fullBodyText;

      const readerDoc = doc.cloneNode(true) as Document;
      if (hasNonFooter) {
        for (const footer of Array.from(
          readerDoc.querySelectorAll('footer, [role="contentinfo"]'),
        )) {
          footer.remove();
        }
      }
      const article = new Readability(readerDoc, {
        maxElemsToParse: MAX_READABILITY_ELEMENTS,
      }).parse();
      const articleText = article?.textContent ? normalizeArticleText(article.textContent) : "";
      const readabilityTooSparse =
        (baseText.length >= 200 && articleText.length < baseText.length * 0.35) ||
        (articleText.length < 80 &&
          baseText.length > articleText.length &&
          articleText.length < baseText.length * 0.65);
      const useArticle = Boolean(articleText) && !readabilityTooSparse;
      const title = useArticle ? article?.title?.trim() || pageTitle : pageTitle;
      let text = useArticle ? articleText : baseText;
      if (!text) return null;
      if (nonFooterText.length < 4_000 && (!useArticle || articleText.length < 400)) {
        const links = collectSameSiteLinks(bodyWithoutFooter, url);
        if (links.length > 0) {
          text = `${text}\n\nLinks:\n${links.map((l) => `- ${l.label}: ${l.href}`).join("\n")}`;
        }
      }
      return { title, text };
    } finally {
      dom.window.close();
    }
  } catch {
    return null;
  }
}

// These scans give the same result as the obvious regexes (/<title[^>]*>([\s\S]*?)<\/title>/i,
// /<script[^>]*>[\s\S]*?<\/script>/gi, /<[^>]+>/g), which backtrack quadratically on unclosed tags.
function stripHtmlFallback(html: string): { title: string; text: string } {
  const titleOpen = forwardSearch(html, "<title")(0);
  const titleEnd = titleOpen === -1 ? -1 : html.indexOf(">", titleOpen);
  const titleClose = titleEnd === -1 ? -1 : forwardSearch(html, "</title>")(titleEnd + 1);
  const title = titleClose === -1 ? "" : html.slice(titleEnd + 1, titleClose);
  return {
    title: normalizeWhitespace(title) || "Untitled",
    text: normalizeArticleText(stripTags(removeElements(removeElements(html, "script"), "style"))),
  };
}

/** Finds a case-insensitive literal at or after `from`; calls must not move backwards. */
function forwardSearch(text: string, literal: string): (from: number) => number {
  const pattern = new RegExp(literal, "gi");
  let found = -2;
  return (from) => {
    if (found === -1 || found >= from) return found;
    pattern.lastIndex = from;
    found = pattern.exec(text)?.index ?? -1;
    return found;
  };
}

function removeElements(html: string, name: string): string {
  const open = forwardSearch(html, `<${name}`);
  const end = forwardSearch(html, ">");
  const close = forwardSearch(html, `</${name}>`);
  let kept = "";
  let position = 0;
  for (;;) {
    const start = open(position);
    const startEnd = start === -1 ? -1 : end(start);
    const finish = startEnd === -1 ? -1 : close(startEnd + 1);
    // A later opener cannot find a closer this one missed.
    if (finish === -1) break;
    kept += html.slice(position, start);
    position = finish + name.length + 3;
  }
  return kept + html.slice(position);
}

function stripTags(html: string): string {
  let text = "";
  let position = 0;
  for (;;) {
    const start = html.indexOf("<", position);
    const end = start === -1 ? -1 : html.indexOf(">", start + 1);
    if (end === -1) break;
    // "<>" is text, not an empty tag.
    text += end === start + 1 ? html.slice(position, end) : `${html.slice(position, start)} `;
    position = end === start + 1 ? end : end + 1;
  }
  return text + html.slice(position);
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function normalizeArticleText(text: string): string {
  // Collapse runs before trimming line ends: /[ \t]+\n/ rescans long runs quadratically.
  return text
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
