// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { readFileSync } from "node:fs";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

function runCookieBannerScript(
  html: string,
  setup?: (win: JSDOM["window"], clicks: string[]) => void,
) {
  const source = readFileSync(
    new URL("../../../infra/sandboxes/computer/orkbot-page-browser", import.meta.url),
    "utf8",
  );
  const script = source.match(/DISMISS_COOKIE_BANNER = r"""([\s\S]*?)"""/)?.[1];
  if (!script) throw new Error("DISMISS_COOKIE_BANNER script was not found");
  const dom = new JSDOM(
    `<!doctype html><html><head><title>Test</title></head><body>${html}</body></html>`,
    {
      url: "https://example.test/",
      pretendToBeVisual: true,
      runScripts: "outside-only",
    },
  );
  const win = dom.window;
  (win.Element.prototype as unknown as { getBoundingClientRect: unknown }).getBoundingClientRect =
    () => ({ width: 100, height: 32, top: 0, left: 0, right: 100, bottom: 32, x: 0, y: 0 });
  const clicks: string[] = [];
  win.document.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (target) clicks.push(target.id || target.textContent?.trim() || target.tagName);
  });
  setup?.(win, clicks);
  const runOnce = () => Boolean(vm.runInContext(script, dom.getInternalVMContext()));
  return { win, clicks, runOnce };
}

describe("cookie banner auto-dismissal in orkbot-page-browser", () => {
  it("clicks OneTrust accept button once per document", () => {
    const { clicks, runOnce } = runCookieBannerScript(`
      <div id="onetrust-banner-sdk">
        <p>We use cookies.</p>
        <button id="onetrust-pc-btn-handler" type="button">Cookie Settings</button>
        <button id="onetrust-accept-btn-handler" type="button">Accept All Cookies</button>
      </div>
    `);
    expect(runOnce()).toBe(true);
    expect(clicks).toEqual(["onetrust-accept-btn-handler"]);
    expect(runOnce()).toBe(false);
    expect(clicks).toEqual(["onetrust-accept-btn-handler"]);
  });

  it("clicks Polish cookie consent accept-all without clicking settings", () => {
    const { clicks, runOnce } = runCookieBannerScript(`
      <main><h1>Sklep</h1><button id="buy" type="button">Kup teraz</button></main>
      <div role="dialog" aria-label="Zgody na pliki cookie">
        <p>Ta strona używa plików cookie w celu personalizacji treści.</p>
        <button id="settings" type="button">Ustawienia</button>
        <button id="reject" type="button">Odrzuć wszystkie</button>
        <button id="accept-all" type="button">Zaakceptuj wszystkie</button>
      </div>
    `);
    expect(runOnce()).toBe(true);
    expect(clicks).toEqual(["accept-all"]);
  });

  it("clicks Shadow DOM CMP accept-all buttons", () => {
    const shadowClicks: string[] = [];
    const { clicks, runOnce } = runCookieBannerScript(
      `<div id="usercentrics-root"></div>`,
      (win) => {
        const host = win.document.getElementById("usercentrics-root")!;
        const shadow = host.attachShadow({ mode: "open" });
        shadow.innerHTML = `
          <div role="dialog">
            <p>We use cookies and similar technologies.</p>
            <button id="uc-deny" type="button">Deny</button>
            <button data-testid="uc-accept-all-button" type="button">Accept All</button>
          </div>
        `;
        shadow
          .querySelector('button[data-testid="uc-accept-all-button"]')
          ?.addEventListener("click", (event) => {
            event.stopPropagation();
            shadowClicks.push("uc-accept-all-button");
          });
      },
    );
    expect(runOnce()).toBe(true);
    expect(shadowClicks).toEqual(["uc-accept-all-button"]);
    expect(clicks).toEqual([]);
  });

  it("does not click non-cookie buttons in checkout or login forms", () => {
    const { clicks, runOnce } = runCookieBannerScript(`
      <form id="login-dialog" role="dialog" aria-label="Sign in">
        <label>Password <input type="password" /></label>
        <button id="submit-btn" type="button">Accept</button>
      </form>
      <div class="card-panel">
        <button id="ok-btn" type="button">OK</button>
      </div>
    `);
    expect(runOnce()).toBe(false);
    expect(clicks).toEqual([]);
  });

  it("does not click reject, manage, or policy buttons inside a cookie banner", () => {
    const { clicks, runOnce } = runCookieBannerScript(`
      <div id="cookie-notice" role="dialog">
        <p>This website uses cookies.</p>
        <a href="javascript:void(0)" id="policy">Cookie policy</a>
        <button id="manage" type="button">Manage preferences</button>
        <button id="essential" type="button">Essential only</button>
        <button id="reject" type="button">Reject all</button>
      </div>
    `);
    expect(runOnce()).toBe(false);
    expect(clicks).toEqual([]);
  });
});
