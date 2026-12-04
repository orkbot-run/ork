// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited Apache-2.0 coverage checks are preserved. Native Accounts callback classification is an Ork addition.

import { access, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadIosScreenshotCatalog } from "./ios-screenshot-catalog.js";

const mobileDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../apps/mobile",
);
const catalogDir = path.join(mobileDir, "e2e", "ios-screenshots");

/** Routes without standalone screenshot coverage, and why. */
const UNCOVERED: Record<string, string> = {
  "integration-setup": "redirects to Integrations",
  "organization-vault":
    "requires a verified organization administrator session; screenshot fixtures use local password sessions",
  "organization-workspaces":
    "requires a verified organization administrator session; screenshot fixtures use local password sessions",
  "oauth2/callback": "native Accounts consumes this callback before redirecting; no standalone UI",
  mail: "requires external IMAP/SMTP accounts; screenshot fixtures do not provision external mail servers",
  meetings:
    "requires an enabled meeting provider; the iOS screenshot backend has no meeting provider",
  share: "Android only: iOS has no share extension yet",
  updates:
    "requires private operator delegation and a verified native Accounts session; screenshot fixtures use local password sessions",
};

/** Route names under app/, without route groups, layouts, or Expo Router hooks. */
async function appRoutes(dir: string, prefix = ""): Promise<string[]> {
  const routes: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const group = /^\(.*\)$/.test(entry.name);
      routes.push(
        ...(await appRoutes(
          path.join(dir, entry.name),
          group ? prefix : `${prefix}${entry.name}/`,
        )),
      );
    } else if (/\.tsx$/.test(entry.name) && !/^[_+]/.test(entry.name)) {
      routes.push(`${prefix}${entry.name.replace(/\.tsx$/, "")}`);
    }
  }
  return routes;
}

describe("iOS screenshot catalog", () => {
  it("lists named sections whose flow files exist", async () => {
    const sections = await loadIosScreenshotCatalog(catalogDir);
    for (const section of sections) {
      await access(path.join(catalogDir, section.flow));
    }
  });

  it("captures every app screen or says why not", async () => {
    const routes = (await appRoutes(path.join(mobileDir, "app"))).sort();
    const captured = new Set(
      (await loadIosScreenshotCatalog(catalogDir)).flatMap((section) => section.screens),
    );
    expect(routes.filter((route) => !captured.has(route) && !UNCOVERED[route])).toEqual([]);
    expect(
      [...captured, ...Object.keys(UNCOVERED)].filter((route) => !routes.includes(route)),
    ).toEqual([]);
    expect(Object.keys(UNCOVERED).filter((route) => captured.has(route))).toEqual([]);
  });
});
