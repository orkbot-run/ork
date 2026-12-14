// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache-2.0 tests are preserved. Native renderer entry selection is an Ork addition.

import { captureScreenshot, completeOnboarding, signup } from "./helpers";
import { expect, test } from "./renderer-test";

test("sidebar search opens from its icon and closes without moving chats mid-click", async ({
  page,
}, testInfo) => {
  await signup(page, `sidebar-search-${Date.now()}@orkbot.test`, "password12", "Search Sample");
  await completeOnboarding(page);
  const sidebar = page.locator("aside").first();
  const search = sidebar.getByRole("textbox", { name: "Search", exact: true });
  await expect(search).toBeVisible();
  await captureScreenshot(page, testInfo, "sidebar-search-open");

  // Leaving an empty field keeps the roster still, so a chat click lands.
  const chief = sidebar.getByRole("button", { name: /^Chief/ }).first();
  const before = await chief.boundingBox();
  await chief.click();
  await expect(search).toBeVisible();
  expect((await chief.boundingBox())?.y).toBe(before?.y);

  await search.fill("no roster matches");
  const originalSearch = (await search.elementHandle())!;
  // These synthetic keyboard events exercise the browser event flags; they do not start an OS IME.
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    await search.dispatchEvent("keydown", { key: "Escape", ...composition });
    await expect(search).toBeVisible();
    expect(await originalSearch.evaluate((element) => element.isConnected)).toBe(true);
    await expect(search).toHaveValue("no roster matches");
  }
  await captureScreenshot(page, testInfo, "sidebar-search-composing-escape");
  await search.press("Escape");
  await expect(search).toHaveValue("");

  await search.fill("kept");
  await search.press("Escape");
  await expect(search).toHaveValue("");

  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const runSearch = sidebar.getByRole("textbox", { name: "Search runs", exact: true });
  await expect(runSearch).toBeVisible();
  await runSearch.fill("kept activity search");
  const originalRunSearch = (await runSearch.elementHandle())!;
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    await runSearch.dispatchEvent("keydown", { key: "Escape", ...composition });
    await expect(runSearch).toBeVisible();
    expect(await originalRunSearch.evaluate((element) => element.isConnected)).toBe(true);
    await expect(runSearch).toHaveValue("kept activity search");
  }
  // Escape clears the run search while keeping the docked field ready.
  await runSearch.press("Escape");
  await expect(runSearch).toHaveValue("");
});

test("a failed space search says so instead of No results", async ({ page }, testInfo) => {
  await signup(
    page,
    `sidebar-search-failed-${Date.now()}@orkbot.test`,
    "password12",
    "Search Fail",
  );
  await completeOnboarding(page);
  let failSearch = true;
  await page.route("**/rpc/search/query", (route) =>
    failSearch ? route.fulfill({ status: 502 }) : route.fallback(),
  );
  const sidebar = page.locator("aside").first();
  const search = sidebar.getByRole("textbox", { name: "Search", exact: true });
  await search.fill("quarterly notes");

  const failure = sidebar.getByRole("alert");
  await expect(failure).toHaveText("Could not reach the server");
  await expect(sidebar.getByText("No results", { exact: true })).toHaveCount(0);
  await captureScreenshot(page, testInfo, "sidebar-search-failed");

  failSearch = false;
  const retried = page.waitForRequest("**/rpc/search/query");
  await sidebar.getByRole("button", { name: "Try again", exact: true }).click();
  expect((await retried).postData()).toContain("quarterly notes");
  await expect(sidebar.getByText("No results", { exact: true })).toBeVisible();
  await expect(failure).toHaveCount(0);
});
