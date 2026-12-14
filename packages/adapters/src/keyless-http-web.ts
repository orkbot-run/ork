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
      title: extracted.title.slice(0, 512),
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
      const rawHref = link.getAttribute("href")?.trim();
      if (!rawHref || rawHref.startsWith("#")) continue;
      const title = normalizeWhitespace(link.textContent ?? "");
      let url: string;
      try {
        url = unwrapDuckDuckGoUrl(rawHref);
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
const LINK_LABEL_SKIPPED_TAGS = new Set(["SCRIPT", "STYLE", "SVG", "TEMPLATE"]);
const MAX_HUB_LINKS = 25;
const MAX_HUB_LINK_LABEL_CHARS = 120;

function anchorLabelText(anchor: Element): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      if (node.nodeValue) parts.push(node.nodeValue);
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = (node as Element).tagName.toUpperCase();
    if (LINK_LABEL_SKIPPED_TAGS.has(tag)) return;
    for (const child of Array.from(node.childNodes)) walk(child);
  };
  walk(anchor);
  const visible = normalizeWhitespace(parts.join(" "));
  if (visible) return visible;
  return normalizeWhitespace(anchor.getAttribute("aria-label") ?? "");
}

function normalizeHttpCandidateUrl(raw: string, baseUrl: string): string | null {
  try {
    const parsed = new URL(raw, baseUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    parsed.hash = "";
    return parsed.href;
  } catch {
    return null;
  }
}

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
    const tag = element.tagName.toUpperCase();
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
  const baseUrl = root.ownerDocument.baseURI || pageUrl;
  const normalizedPage = normalizeHttpCandidateUrl(pageUrl, pageUrl) ?? pageUrl;
  const pageSite = urlSite(normalizedPage);
  if (!pageSite) return [];
  const seen = new Set<string>([normalizedPage]);
  const links: Array<{ label: string; href: string }> = [];
  for (const anchor of Array.from(root.querySelectorAll("a[href]"))) {
    const rawHref = anchor.getAttribute("href")?.trim();
    if (!rawHref || rawHref.startsWith("#")) continue;
    const href = normalizeHttpCandidateUrl(rawHref, baseUrl);
    if (!href || seen.has(href) || urlSite(href) !== pageSite) continue;
    const label = anchorLabelText(anchor);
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
      const hasNonFooter = nonFooterText.length >= 20;
      const baseText = hasNonFooter ? nonFooterText : structuredDomText(doc.body);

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
      const useArticle = Boolean(articleText) && Boolean(baseText) && !readabilityTooSparse;
      const title = useArticle ? article?.title?.trim() || pageTitle : pageTitle;
      const rawText = useArticle ? articleText : baseText;
      const links =
        nonFooterText.length < 4_000 && (!useArticle || articleText.length < 400)
          ? collectSameSiteLinks(bodyWithoutFooter, url)
          : [];
      if (!rawText && links.length === 0) return null;
      const text = links.length
        ? `${rawText ? `${rawText}\n\n` : ""}Links:\n${links.map((l) => `- ${l.label}: ${l.href}`).join("\n")}`
        : rawText;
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
  const rawTitle = extractTitle(html);
  const title = normalizeWhitespace(rawTitle).slice(0, 512);
  return {
    title: title || "Untitled",
    text: normalizeArticleText(stripTags(removeElements(removeElements(html, "script"), "style"))),
  };
}

function isTagBoundary(ch: string | undefined): boolean {
  return ch !== undefined && (ch === ">" || ch === "/" || /\s/.test(ch));
}

/** Finds a case-insensitive `<tag` opening whose name ends at whitespace, `>`, or `/`. */
function findOpenTag(html: string, tag: string, from: number): number {
  const needle = `<${tag}`;
  const lower = html.toLowerCase();
  let pos = from;
  for (;;) {
    const idx = lower.indexOf(needle, pos);
    if (idx === -1) return -1;
    if (isTagBoundary(html[idx + needle.length])) return idx;
    pos = idx + needle.length;
  }
}

/** Finds a case-insensitive `</tag>` or `</tag >` closing tag at or after `from`. */
function findCloseTag(
  html: string,
  tag: string,
  from: number,
): { start: number; end: number } | null {
  const needle = `</${tag}`;
  const lower = html.toLowerCase();
  let pos = from;
  for (;;) {
    const idx = lower.indexOf(needle, pos);
    if (idx === -1) return null;
    let cursor = idx + needle.length;
    while (cursor < html.length && /\s/.test(html[cursor]!)) cursor += 1;
    if (html[cursor] === ">") return { start: idx, end: cursor + 1 };
    pos = idx + needle.length;
  }
}

function extractTitle(html: string): string {
  let pos = 0;
  for (;;) {
    const open = findOpenTag(html, "title", pos);
    if (open === -1) return "";
    const tagEnd = html.indexOf(">", open + 6);
    if (tagEnd === -1) return "";
    if (
      html
        .slice(open + 6, tagEnd)
        .trimEnd()
        .endsWith("/")
    ) {
      pos = tagEnd + 1;
      continue;
    }
    const close = findCloseTag(html, "title", tagEnd + 1);
    return close ? html.slice(tagEnd + 1, close.start) : "";
  }
}

function removeElements(html: string, name: string): string {
  const prefixLen = 1 + name.length;
  let kept = "";
  let position = 0;
  for (;;) {
    const start = findOpenTag(html, name, position);
    if (start === -1) break;
    const startEnd = html.indexOf(">", start + prefixLen);
    if (startEnd === -1) break;
    if (
      html
        .slice(start + prefixLen, startEnd)
        .trimEnd()
        .endsWith("/")
    ) {
      kept += html.slice(position, start);
      position = startEnd + 1;
      continue;
    }
    const close = findCloseTag(html, name, startEnd + 1);
    if (!close) break;
    kept += html.slice(position, start);
    position = close.end;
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
