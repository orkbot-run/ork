// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache-2.0 tests are preserved. Native renderer entry selection is an Ork addition.

import { readFileSync } from "node:fs";
import { completeOnboarding, signup } from "./helpers";
import { expect, test } from "./renderer-test";

// Cached public catalog artwork keeps visual coverage offline and repeatable.
const apps = ["gmail", "notion", "github"];
const catalogApps = ["gmail", "obscure-app", "notion", "github"];
test.use({ deviceScaleFactor: 3 });

for (const theme of ["light", "dark"]) {
  test(`familiar app suggestions share a plate and separating ring in ${theme}`, async ({
    page,
  }, testInfo) => {
    await page.addInitScript((theme) => localStorage.setItem("orkbot.uiAppearance", theme), theme);
    for (const app of catalogApps) {
      await page.route(`https://logos.composio.dev/api/${app}`, (route) =>
        route.fulfill({
          contentType: "image/svg+xml",
          body: readFileSync(
            new URL(
              `./fixtures/app-marks/${app === "obscure-app" ? "notion" : app}.svg`,
              import.meta.url,
            ),
          ),
        }),
      );
    }
    await page.route("**/rpc/connections/catalog", (route) =>
      route.fulfill({
        json: {
          json: catalogApps.map((slug) => ({
            connectorId: "composio",
            slug,
            name: slug,
            connected: false,
            noAuth: false,
            logo: `https://logos.composio.dev/api/${slug}`,
          })),
        },
      }),
    );
    await signup(page, `app-marks-${theme}-${Date.now()}@orkbot.test`, "password12", "Demo User");
    await completeOnboarding(page);
    await page.getByTestId("user-menu-trigger").click();
    const menu = page.locator('[data-slot="popover-content"]');
    const pill = menu.getByRole("button", { name: "Connect apps", exact: true });
    const tiles = pill.locator('span[aria-hidden="true"] > span');
    await expect(tiles).toHaveCount(3);
    const images = tiles.locator("img");
    await expect(images).toHaveCount(apps.length);
    for (const index of apps.keys()) {
      await expect(images.nth(index)).toHaveAttribute(
        "src",
        `https://logos.composio.dev/api/${apps[index]}`,
      );
      await expect
        .poll(() => images.nth(index).evaluate((el) => (el as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0);
    }
    const popoverBg = await menu.evaluate((el) => getComputedStyle(el).backgroundColor);
    for (const hover of [false, true]) {
      if (hover) await pill.hover();
      else await page.mouse.move(1000, 400);
      // Button colors transition after pointer/theme changes; compare against the popover surface.
      await expect
        .poll(() =>
          pill.evaluate((el) => {
            const tile = el.querySelector('span[aria-hidden="true"] > span')!;
            return getComputedStyle(tile).boxShadow;
          }),
        )
        .toContain(popoverBg);
      const boxes = await tiles.evaluateAll((els) =>
        els.map((el) => {
          const style = getComputedStyle(el);
          const box = el.getBoundingClientRect();
          return {
            x: box.x,
            y: box.y,
            width: box.width,
            height: box.height,
            background: style.backgroundColor,
            shadow: style.boxShadow,
            padding: style.padding,
            zIndex: style.zIndex,
          };
        }),
      );
      for (const [index, box] of boxes.entries()) {
        expect(box).toMatchObject({
          width: 24,
          height: 24,
          background: "rgb(255, 255, 255)",
          padding: "4px",
          zIndex: String(index),
        });
        expect(box.shadow).toContain(popoverBg);
        expect(box.y).toBe(boxes[0]!.y);
        if (index) expect(box.x - boxes[index - 1]!.x).toBe(22);
      }
      const path = testInfo.outputPath(`app-marks-${theme}${hover ? "-hover" : ""}.png`);
      await menu.screenshot({ path, animations: "disabled" });
      await testInfo.attach(`app-marks-${theme}${hover ? "-hover" : ""}`, {
        path,
        contentType: "image/png",
      });
    }
  });
}
