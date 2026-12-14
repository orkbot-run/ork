// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache-2.0 tests are preserved; portal extraction, hub link discovery, and search challenge tests follow LICENSE.md.

import type { AdapterContext } from "@orkbot/adapter-kit";
import { describe, expect, it } from "vitest";
import { FakeWebProvider } from "./fake-web.js";
import {
  extractReadableText,
  KeylessHttpWebProvider,
  parseDuckDuckGoResults,
} from "./keyless-http-web.js";
import {
  clampMaxChars,
  clampMaxResults,
  clampOffset,
  MAX_WEB_FETCH_OFFSET,
  pageWindow,
} from "./web-limits.js";
import { createWebProvider, resolveWebProviderKind } from "./web-provider-factory.js";
import { webFetchFromTool, webSearchFromTool } from "./web-tools.js";

const ctx: AdapterContext = {
  operationId: "1",
  traceId: "1",
  spaceId: "w",
  userId: "u",
  signal: new AbortController().signal,
};

const publicResolver = async () => [{ address: "203.0.113.10", family: 4 as const }];

describe("web provider factory", () => {
  it("defaults to keyless-http", () => {
    expect(resolveWebProviderKind({})).toBe("keyless-http");
    expect(createWebProvider().describe().id).toBe("keyless-http");
    expect(createWebProvider("fake").describe().id).toBe("fake");
  });
});

describe("keyless HTTP web provider", () => {
  it.each(["Text/Plain; charset=utf-8", "text/markdown"])(
    "preserves literal %s content through the fetch tool",
    async (contentType) => {
      const body = "Use <project-root>/src &amp; keep  spacing\n  indented\n";
      const provider = new KeylessHttpWebProvider({
        fetch: async () => new Response(body, { headers: { "content-type": contentType } }),
        resolveHostname: publicResolver,
      });

      await expect(
        webFetchFromTool(provider, ctx, { url: "https://example.test/doc" }),
      ).resolves.toEqual({
        url: "https://example.test/doc",
        title: "Untitled",
        text: body,
        truncated: false,
      });
    },
  );

  it("uses the final response's MIME type after a redirect", async () => {
    const provider = new KeylessHttpWebProvider({
      fetch: async (input) =>
        String(input).endsWith("/start")
          ? new Response(null, {
              status: 302,
              headers: { location: "/final", "content-type": "text/html" },
            })
          : new Response("Use <project-root>/src", {
              headers: { "content-type": "text/plain; charset=UTF-8" },
            }),
      resolveHostname: publicResolver,
    });
    await expect(
      webFetchFromTool(provider, ctx, { url: "https://example.test/start" }),
    ).resolves.toMatchObject({
      url: "https://example.test/final",
      text: "Use <project-root>/src",
    });
  });

  it.each([
    "Application/JSON; charset=UTF-8",
    "application/vnd.example+json",
    "application/problem+JSON",
  ])("preserves %s formatting, Unicode and literal markup", async (contentType) => {
    const body = ' {\n  "message": "Zażółć <main> &amp; 日本語"\n}\n';
    const provider = new KeylessHttpWebProvider({
      fetch: async () => new Response(body, { headers: { "content-type": contentType } }),
      resolveHostname: publicResolver,
    });
    await expect(
      webFetchFromTool(provider, ctx, { url: "https://example.test/doc" }),
    ).resolves.toEqual({
      url: "https://example.test/doc",
      title: "Untitled",
      text: body,
      truncated: false,
    });
  });

  it.each(["text/plain", "application/json"])("paginates preserved %s", async (contentType) => {
    const value = "<x>  ".repeat(50);
    const body = contentType === "application/json" ? JSON.stringify({ value }, null, 2) : value;
    const provider = new KeylessHttpWebProvider({
      fetch: async () => new Response(body, { headers: { "content-type": contentType } }),
      resolveHostname: publicResolver,
    });
    await expect(
      webFetchFromTool(provider, ctx, { url: "https://example.test/doc", maxChars: 100 }),
    ).resolves.toMatchObject({
      text: `${body.slice(0, 100)}\n\n[Content truncated; continue with offset 100]`,
      truncated: true,
    });
    await expect(
      webFetchFromTool(provider, ctx, {
        url: "https://example.test/doc",
        maxChars: 100,
        offset: 200,
      }),
    ).resolves.toMatchObject({ text: body.slice(200), truncated: false });
  });

  it.each(["text/plain", "application/json"])(
    "keeps the byte limit for %s",
    async (contentType) => {
      const value = "<x>".repeat(40);
      const body = contentType === "application/json" ? JSON.stringify({ value }) : value;
      const provider = new KeylessHttpWebProvider({
        fetch: async () => new Response(body, { headers: { "content-type": contentType } }),
        resolveHostname: publicResolver,
        maxBufferBytes: 100,
      });
      await expect(
        webFetchFromTool(provider, ctx, { url: "https://example.test/doc" }),
      ).resolves.toEqual({
        error: "Response is too large",
      });
    },
  );

  it("cancels an ongoing plain text read", async () => {
    const controller = new AbortController();
    let bodyStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      bodyStarted = resolve;
    });
    const provider = new KeylessHttpWebProvider({
      fetch: async () =>
        new Response(
          new ReadableStream({
            start() {
              bodyStarted();
            },
          }),
          {
            headers: { "content-type": "text/plain" },
          },
        ),
      resolveHostname: publicResolver,
    });
    const pending = webFetchFromTool(
      provider,
      { ...ctx, signal: controller.signal },
      { url: "https://example.test/doc" },
    );
    await started;
    controller.abort(new Error("cancelled"));
    await expect(pending).resolves.toEqual({ error: "cancelled" });
  });

  it("still extracts HTML and does not treat similar media types as plain text", async () => {
    for (const contentType of ["text/html; charset=utf-8", "text/plain-extra"]) {
      const provider = new KeylessHttpWebProvider({
        fetch: async () =>
          new Response("<title>Doc</title><p>hello <b>world</b></p>", {
            headers: { "content-type": contentType },
          }),
        resolveHostname: publicResolver,
      });
      const result = await webFetchFromTool(provider, ctx, { url: "https://example.test/doc" });
      expect(result).toMatchObject({ title: "Doc", text: "hello world", truncated: false });
    }
  });

  it("searches via the HTML backend without a vendor API key", async () => {
    const html = `
      <div class="result">
        <a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.test%2Fa">Alpha</a>
        <a class="result__snippet">Snippet A</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://example.test/b">Beta</a>
        <div class="result__snippet">Snippet B</div>
      </div>
    `;
    const fetchMock: typeof fetch = async () =>
      new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    const provider = new KeylessHttpWebProvider({
      fetch: fetchMock,
      resolveHostname: publicResolver,
    });
    const results = await provider.search({ query: "alpha", maxResults: 5 }, ctx);
    expect(results).toEqual([
      { title: "Alpha", url: "https://example.test/a", snippet: "Snippet A" },
      { title: "Beta", url: "https://example.test/b", snippet: "Snippet B" },
    ]);
  });

  it("fetches readable page text with truncation", async () => {
    const long = Array.from({ length: 100 }, (_, i) => `w${i}`).join(" ");
    const html = `<html><head><title>Doc</title></head><body><article><p>${long}</p></article></body></html>`;
    const fetchMock: typeof fetch = async () =>
      new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    const provider = new KeylessHttpWebProvider({
      fetch: fetchMock,
      resolveHostname: publicResolver,
    });
    const result = await provider.fetch({ url: "https://example.test/doc", maxChars: 120 }, ctx);
    expect(result.title).toBeTruthy();
    expect(result.url).toBe("https://example.test/doc");
    expect(result.truncated).toBe(true);
    expect(result.text).toBe(
      `${long.slice(0, 120)}\n\n[Content truncated; continue with offset 120]`,
    );

    const next = await provider.fetch(
      { url: "https://example.test/doc", maxChars: 120, offset: 120 },
      ctx,
    );
    expect(next.text).toBe(
      `${long.slice(120, 240)}\n\n[Content truncated; continue with offset 240]`,
    );

    const last = await provider.fetch(
      { url: "https://example.test/doc", maxChars: 120, offset: 360 },
      ctx,
    );
    expect(last).toMatchObject({ text: long.slice(360), truncated: false });
  });

  it("falls back to HTML strip when Readability finds nothing", () => {
    const extracted = extractReadableText(
      "<html><title>Plain</title><body><div>just text here</div></body></html>",
      "https://example.test/",
    );
    expect(extracted.title).toBe("Plain");
    expect(extracted.text).toContain("just text here");
  });

  it("keeps text from a page that is too large for article parsing", () => {
    const html =
      `<!doctype html><title>Large catalogue</title><nav>Navigation marker</nav>` +
      `<main>${"<span>Listing</span>".repeat(10_001)}<p>Last item</p></main>`;
    const started = performance.now();
    const extracted = extractReadableText(html, "https://example.test/");
    expect(extracted.title).toBe("Large catalogue");
    expect(extracted.text).toContain("Navigation marker");
    expect(extracted.text).toContain("Last item");
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("keeps the HTML strip fallback's output", () => {
    const html = [
      "<frameset><TITLE lang=en>A  <b>page</b></title><style>p{}</style>",
      "<script type=x>var a = '<p>no</p>';</SCRIPT>keep 1 < 2 and <> too",
      "<p>one</p>   \n\n\n\n<div>two</div><script>unclosed</frameset>",
    ].join("");
    expect(extractReadableText(html, "https://example.test/")).toEqual({
      title: "A <b>page</b>",
      text: "A page keep 1 too one\n\n two unclosed",
    });
  });

  it.each([
    ["unclosed tags", "<a".repeat(60_000)],
    ["unclosed scripts", "<script>".repeat(40_000)],
    ["unclosed titles", "<title>".repeat(40_000)],
    ["unclosed styles", "<style>".repeat(40_000)],
    ["whitespace runs", `<p>a${" ".repeat(60_000)}b</p>`],
  ])("extracts a page full of %s in linear time", (_name, html) => {
    const started = performance.now();
    extractReadableText(html, "https://example.test/");
    expect(performance.now() - started).toBeLessThan(1_500);
  });

  it("parses HTML search results with a cap", () => {
    const html = Array.from({ length: 12 }, (_, i) => {
      return `<div class="result"><a class="result__a" href="https://example.test/${i}">T${i}</a><div class="result__snippet">S${i}</div></div>`;
    }).join("");
    expect(parseDuckDuckGoResults(html, 3)).toHaveLength(3);
  });

  it("extracts portal headlines from main instead of returning only a long footer legal disclaimer", () => {
    const disclaimer =
      "Automated scraping, text and data mining (TDM), crawling, or AI training on content from this website without explicit written authorization from the publisher is strictly prohibited under applicable terms and copyright rules.";
    const html = `
      <!doctype html>
      <html>
        <head><title>Daily News Portal</title></head>
        <body>
          <main>
            <section>
              <h2><a href="https://news.example.test/story-1">Central bank holds interest rates steady after inflation report</a></h2>
              <h2><a href="https://news.example.test/story-2">Regional rail line reopens after overnight track repairs</a></h2>
              <h2><a href="https://news.example.test/story-3">Coastal storm warning issued for northern ports this evening</a></h2>
              <h2><a href="https://news.example.test/story-4">Energy ministry announces new grid storage tender</a></h2>
            </section>
          </main>
          <footer>
            <p>${disclaimer}</p>
          </footer>
        </body>
      </html>
    `;
    const extracted = extractReadableText(html, "https://news.example.test/");
    expect(extracted.title).toBe("Daily News Portal");
    expect(extracted.text).toContain("Central bank holds interest rates steady");
    expect(extracted.text).toContain("Regional rail line reopens");
    expect(extracted.text).toContain("Coastal storm warning issued");
    expect(extracted.text).toContain("Energy ministry announces new grid storage tender");
    expect(extracted.text).not.toContain("Automated scraping, text and data mining");
  });

  it("keeps same-site section links on sparse JS-shell homepages and omits external ads and footers", () => {
    const html = `
      <!doctype html>
      <html>
        <head><title>Portal Home</title></head>
        <body>
          <nav>
            <a href="https://news.example.test/">News</a>
            <a href="https://sport.example.test/">Sport</a>
            <a href="https://ads.other.test/">Sponsored Deal</a>
          </nav>
          <section>
            <h2>Subscribe to Plus</h2>
            <p>Read more</p>
          </section>
          <footer>
            <p>Text and data mining (TDM) and automated web scraping without prior consent are forbidden on this portal.</p>
          </footer>
        </body>
      </html>
    `;
    const extracted = extractReadableText(html, "https://www.example.test/");
    expect(extracted.title).toBe("Portal Home");
    expect(extracted.text).not.toContain("automated web scraping without prior consent");
    expect(extracted.text).toContain("Links:");
    expect(extracted.text).toContain("- News: https://news.example.test/");
    expect(extracted.text).toContain("- Sport: https://sport.example.test/");
    expect(extracted.text).not.toContain("ads.other.test");
  });

  it("reports an error on search bot-challenge pages while keeping genuine empty results empty", async () => {
    const challengeHtml = `
      <div class="anomaly-modal">
        <form id="challenge-form" action="/challenge">
          <p>Select all squares containing a duck</p>
        </form>
      </div>
    `;
    const challengeProvider = new KeylessHttpWebProvider({
      fetch: async () =>
        new Response(challengeHtml, { status: 202, headers: { "content-type": "text/html" } }),
      resolveHostname: publicResolver,
    });
    await expect(webSearchFromTool(challengeProvider, ctx, { query: "news" })).resolves.toEqual({
      error: "Web search is temporarily unavailable; fetch a known URL directly instead.",
    });

    const emptyHtml = `<div class="no-results">No results</div>`;
    const emptyProvider = new KeylessHttpWebProvider({
      fetch: async () =>
        new Response(emptyHtml, { status: 200, headers: { "content-type": "text/html" } }),
      resolveHostname: publicResolver,
    });
    await expect(webSearchFromTool(emptyProvider, ctx, { query: "rare query" })).resolves.toEqual({
      results: [],
    });
  });

  it("skips fragment DuckDuckGo hits, SVG/script children inside anchors, userinfo links, and extracts noscript hubs", () => {
    const ddgHtml = `
      <div class="result">
        <a class="result__a" href="#section-only">Jump</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.test%2Fpost">Post</a>
        <div class="result__snippet">Read more</div>
      </div>
    `;
    expect(parseDuckDuckGoResults(ddgHtml, 5)).toEqual([
      { title: "Post", url: "https://example.test/post", snippet: "Read more" },
    ]);

    const hubHtml = `
      <html>
        <head><title>Portal</title></head>
        <body>
          <a href="#top">Back to top</a>
          <a href="https://user:pass@example.test/secret">Bad creds link</a>
          <a href="/docs#intro"><svg><title>Icon</title></svg>Documentation</a>
          <a href="/docs#second">Documentation duplicate</a>
          <a href="/pricing" aria-label="Pricing"><svg aria-hidden="true"></svg></a>
        </body>
      </html>
    `;
    const extracted = extractReadableText(hubHtml, "https://example.test/#main");
    expect(extracted.title).toBe("Portal");
    const linksSection = extracted.text.split("\n\nLinks:\n")[1] ?? "";
    expect(linksSection).toContain("- Documentation: https://example.test/docs");
    expect(linksSection).toContain("- Pricing: https://example.test/pricing");
    expect(linksSection).not.toContain("Icon");
    expect(linksSection).not.toContain("user:pass");
    expect(linksSection).not.toContain("duplicate");

    const noscriptHubHtml = `
      <html>
        <head><title>Empty Portal</title></head>
        <body>
          <noscript><p>Enable JS</p></noscript>
          <a href="/docs" aria-label="Docs"><svg><title>Icon</title></svg></a>
        </body>
      </html>
    `;
    const noscriptExtracted = extractReadableText(noscriptHubHtml, "https://example.test/");
    expect(noscriptExtracted).toEqual({
      title: "Empty Portal",
      text: "Links:\n- Docs: https://example.test/docs",
    });
  });
});

describe("web tool apply with fake provider", () => {
  it("returns injected search and fetch results", async () => {
    const fake = new FakeWebProvider();
    fake.searchHits = [
      { title: "One", url: "https://example.test/1", snippet: "s1" },
      { title: "Two", url: "https://example.test/2", snippet: "s2" },
    ];
    fake.fetchResult = {
      url: "https://example.test/1",
      title: "One",
      text: "Body text",
      truncated: false,
    };

    await expect(webSearchFromTool(fake, ctx, { query: "q", maxResults: 1 })).resolves.toEqual({
      results: [{ title: "One", url: "https://example.test/1", snippet: "s1" }],
    });
    expect(fake.lastSearch?.query).toBe("q");

    await expect(
      webFetchFromTool(fake, ctx, { url: "https://example.test/1", maxChars: 100 }),
    ).resolves.toEqual({
      url: "https://example.test/1",
      title: "One",
      text: "Body text",
      truncated: false,
    });
  });

  it("surfaces provider errors as tool errors", async () => {
    const fake = new FakeWebProvider();
    fake.searchError = new Error("boom");
    await expect(webSearchFromTool(fake, ctx, { query: "q" })).resolves.toEqual({
      error: "boom",
    });
  });
});

describe("web tool clamps", () => {
  it("clamps maxResults and maxChars", () => {
    expect(clampMaxResults(undefined)).toBe(5);
    expect(clampMaxResults(100)).toBe(10);
    expect(clampMaxResults(0)).toBe(1);
    expect(clampMaxChars(undefined)).toBe(8_000);
    expect(clampMaxChars(10)).toBe(100);
    expect(clampMaxChars(999_999)).toBe(50_000);
  });

  it("bounds offset and names the next read in a cut", () => {
    expect(clampOffset(undefined)).toBe(0);
    expect(clampOffset(-4)).toBe(0);
    expect(clampOffset(1.9)).toBe(1);
    expect(clampOffset(MAX_WEB_FETCH_OFFSET)).toBe(MAX_WEB_FETCH_OFFSET);
    expect(() => clampOffset(MAX_WEB_FETCH_OFFSET + 1)).toThrow(
      `web_fetch can skip at most ${MAX_WEB_FETCH_OFFSET} characters.`,
    );
    expect(pageWindow("cdefgh", 4, 2)).toEqual({
      text: "cdef\n\n[Content truncated; continue with offset 6]",
      truncated: true,
    });
    expect(pageWindow("ab", 4, 0)).toEqual({ text: "ab", truncated: false });
    expect(pageWindow("abcdef", 4, MAX_WEB_FETCH_OFFSET - 1)).toEqual({
      text: "abcd\n\n[Content truncated; stopped at the read limit]",
      truncated: true,
    });
  });

  it("reads the next fake window and ignores a negative offset", async () => {
    const fake = new FakeWebProvider();
    fake.fetchResult = { ...fake.fetchResult, text: "abcdefghij" };
    await expect(
      fake.fetch({ url: "https://example.test/1", maxChars: 4, offset: 2 }, ctx),
    ).resolves.toMatchObject({
      text: "cdef\n\n[Content truncated; continue with offset 6]",
      truncated: true,
    });
    await expect(
      fake.fetch({ url: "https://example.test/1", maxChars: 4, offset: -3 }, ctx),
    ).resolves.toMatchObject({
      text: "abcd\n\n[Content truncated; continue with offset 4]",
      truncated: true,
    });
    expect(fake.lastFetch?.offset).toBe(-3);

    const rejected = new FakeWebProvider();
    await expect(
      webFetchFromTool(rejected, ctx, {
        url: "https://example.test/1",
        offset: MAX_WEB_FETCH_OFFSET + 1,
      }),
    ).resolves.toEqual({
      error: `web_fetch can skip at most ${MAX_WEB_FETCH_OFFSET} characters.`,
    });
    expect(rejected.lastFetch).toBeUndefined();
  });
});
