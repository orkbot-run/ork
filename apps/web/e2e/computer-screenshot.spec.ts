// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { captureScreenshot, completeOnboarding, signup } from "./helpers";
import { expect, test } from "./renderer-test";

test("computer_screenshot attaches the current computer image into chat and opens preview", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  await signup(page, `computer-shot-${stamp}@orkbot.test`, "password12", "Screenshot Proof");
  await completeOnboarding(page);

  const composer = page.getByPlaceholder(/Message/);
  await composer.fill("take a computer screenshot named desktop-proof.png");
  await page.keyboard.press("Enter");

  const thumbnail = page.locator('img[alt="desktop-proof.png"]').first();
  await expect(thumbnail).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() =>
      thumbnail.evaluate(
        (img: HTMLImageElement) => img.complete && img.naturalWidth > 0 && img.naturalHeight > 0,
      ),
    )
    .toBe(true);
  await expect(
    page
      .getByTestId("message-bot-bubble")
      .getByText("Here is the current computer screenshot.")
      .last(),
  ).toBeVisible({
    timeout: 30_000,
  });
  await captureScreenshot(page, testInfo, "chat-screenshot-bubble");

  await thumbnail.locator("xpath=ancestor::button[1]").click();
  const dialog = page.getByRole("dialog", { name: "desktop-proof.png" });
  await expect(dialog).toBeVisible();
  const fullImage = dialog.locator('img[alt="desktop-proof.png"]');
  await expect(fullImage).toBeVisible();
  await expect
    .poll(() => fullImage.evaluate((img: HTMLImageElement) => img.naturalWidth > 0))
    .toBe(true);
  await captureScreenshot(page, testInfo, "chat-screenshot-lightbox");
});
