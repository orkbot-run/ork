// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache-2.0 tests are preserved. Native renderer entry selection is an Ork addition.

import { activeBotId, captureScreenshot, completeOnboarding, rpc, signup } from "./helpers";
import { expect, test } from "./renderer-test";

test("user bubbles keep high-contrast monochrome surfaces in both themes", async ({
  page,
}, testInfo) => {
  await signup(page, `bubble-colors-${Date.now()}@orkbot.test`, "password12", "Bubble Demo");
  await completeOnboarding(page);
  await rpc(page, "bots/update", { botId: activeBotId(page), color: "#A855F7" });
  await page.reload();

  const message = "Let's plan the week ahead.";
  const composer = page.getByRole("combobox", { name: /^Message/ });
  await composer.fill(message);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const bubble = page.getByTestId("message-user-bubble").filter({ hasText: message });
  await expect(bubble).toBeVisible();

  for (const [theme, expected] of [
    ["dark", { color: "rgb(26, 26, 26)", background: "rgb(241, 241, 239)" }],
    ["light", { color: "rgb(255, 255, 255)", background: "rgb(28, 28, 28)" }],
  ] as const) {
    await page.evaluate((theme) => localStorage.setItem("orkbot.uiAppearance", theme), theme);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(bubble).toHaveCSS("color", expected.color);
    await expect(bubble).toHaveCSS("background-color", expected.background);
    await captureScreenshot(page, testInfo, `chat-bubble-white-text-${theme}`);
  }
});
