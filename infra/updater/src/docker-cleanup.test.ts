// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { describe, expect, it } from "vitest";
import {
  cleanupOldDockerResources,
  resolveCleanupTargets,
  selectExitedContainerIds,
  selectStaleImageRefs,
} from "./docker-cleanup.js";
import type { UpdaterCommandRunner } from "./index.js";

describe("selectExitedContainerIds", () => {
  it("keeps valid unique hex container IDs and drops blank or invalid tokens", () => {
    expect(
      selectExitedContainerIds(
        "a1b2c3d4e5f6\n\nnot-an-id\n0123456789abcdef01234567\na1b2c3d4e5f6\n$(rm -rf /)\n",
      ),
    ).toEqual(["a1b2c3d4e5f6", "0123456789abcdef01234567"]);
  });
});

describe("selectStaleImageRefs", () => {
  it("returns only stale valid tags for the matching repository", () => {
    const repo = "ghcr.io/orkbot-run/ork/app";
    const keepTags = new Set(["sha-current", "sha-previous", "v1.2.3"]);
    const stdout = [
      `${repo}:sha-current`,
      `${repo}:sha-previous`,
      `${repo}:sha-old1`,
      `${repo}:dev`,
      `${repo}:<none>`,
      `${repo}:sha-old1`,
      `${repo}:v1.2.3`,
      "ghcr.io/orkbot-run/ork/computer:sha-old2",
      "localhost:5000/other:sha-old3",
      `${repo}:-invalid`,
    ].join("\n");
    expect(selectStaleImageRefs(stdout, repo, keepTags)).toEqual([
      `${repo}:sha-old1`,
      `${repo}:dev`,
    ]);
  });
});

describe("resolveCleanupTargets", () => {
  it("merges config and .env repositories and active/rollback tags while ignoring invalid values", () => {
    const targets = resolveCleanupTargets({
      config: {
        image: "ghcr.io/orkbot-run/ork/app",
        computerImage: "ghcr.io/custom/computer",
        updaterImage: "ghcr.io/orkbot-run/ork/updater",
      },
      envContents: [
        "ORKBOT_IMAGE=ghcr.io/orkbot-run/ork/app",
        "ORKBOT_COMPUTER_IMAGE='ghcr.io/orkbot-run/ork/computer'",
        "ORKBOT_UPDATER_IMAGE='Bad Name'",
        "ORKBOT_IMAGE_TAG=sha-env-current",
        "ORKBOT_IMAGE_TAG_PREVIOUS=sha-env-prev",
        "ORKBOT_COMPUTER_IMAGE_TAG=sha-computer-active",
        "ORKBOT_UPDATER_IMAGE_TAG=sha-updater-active",
      ].join("\n"),
      keepTags: ["sha-to", "sha-from", null, undefined, "-invalid"],
    });
    expect(targets.repositories).toEqual([
      "ghcr.io/orkbot-run/ork/app",
      "ghcr.io/custom/computer",
      "ghcr.io/orkbot-run/ork/updater",
      "ghcr.io/orkbot-run/ork/computer",
    ]);
    expect([...targets.keepTags].sort()).toEqual([
      "sha-computer-active",
      "sha-env-current",
      "sha-env-prev",
      "sha-from",
      "sha-to",
      "sha-updater-active",
    ]);
  });
});

describe("cleanupOldDockerResources", () => {
  it("runs exact safe cleanup commands without touching volumes or using force flags on rm/rmi", async () => {
    const calls: string[][] = [];
    const run: UpdaterCommandRunner = async (command, args) => {
      expect(command).toBe("docker");
      calls.push(args);
      if (args[0] === "ps") {
        return {
          ok: true,
          exitCode: 0,
          stdout: "aaaaaaaaaaaa\nbbbbbbbbbbbb\n",
          output: "aaaaaaaaaaaa\nbbbbbbbbbbbb",
        };
      }
      if (args[0] === "images") {
        const repo = args.at(-1);
        const stdout =
          repo === "ghcr.io/orkbot-run/ork/app"
            ? `${repo}:sha-new\n${repo}:sha-prev\n${repo}:sha-old\n${repo}:<none>\n`
            : `${repo}:sha-comp-active\n${repo}:dev\n`;
        return { ok: true, exitCode: 0, stdout, output: stdout.trim() };
      }
      return { ok: true, exitCode: 0, stdout: "", output: "done" };
    };

    const result = await cleanupOldDockerResources({
      run,
      cwd: "/srv/orkbot",
      projectName: "orkbot",
      repositories: ["ghcr.io/orkbot-run/ork/app", "ghcr.io/orkbot-run/ork/computer"],
      keepTags: new Set(["sha-new", "sha-prev", "sha-comp-active"]),
      buildCacheKeepStorageGb: 4,
    });

    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(calls).toEqual([
      [
        "ps",
        "-a",
        "--filter",
        "name=^/orkbot-bot-team-",
        "--filter",
        "status=exited",
        "--format",
        "{{.ID}}",
      ],
      ["rm", "aaaaaaaaaaaa", "bbbbbbbbbbbb"],
      ["images", "--format", "{{.Repository}}:{{.Tag}}", "ghcr.io/orkbot-run/ork/app"],
      ["images", "--format", "{{.Repository}}:{{.Tag}}", "ghcr.io/orkbot-run/ork/computer"],
      ["rmi", "ghcr.io/orkbot-run/ork/app:sha-old", "ghcr.io/orkbot-run/ork/computer:dev"],
      ["image", "prune", "--force"],
      ["builder", "prune", "--force", "--keep-storage", "4GB"],
    ]);
    expect(
      calls.some((args) => args.includes("volume") || (args.includes("-a") && args[0] !== "ps")),
    ).toBe(false);
    expect(
      calls.some((args) => (args[0] === "rm" || args[0] === "rmi") && args.includes("--force")),
    ).toBe(false);
  });

  it("collects warnings without stopping remaining cleanup steps when a command fails", async () => {
    const calls: string[][] = [];
    const run: UpdaterCommandRunner = async (_command, args) => {
      calls.push(args);
      if (args[0] === "ps") {
        return { ok: false, exitCode: 1, stdout: "", output: "ps failed" };
      }
      if (args[0] === "images") {
        return {
          ok: true,
          exitCode: 0,
          stdout: "ghcr.io/orkbot-run/ork/app:sha-old\n",
          output: "ghcr.io/orkbot-run/ork/app:sha-old",
        };
      }
      if (args[0] === "rmi") {
        return { ok: false, exitCode: 1, stdout: "", output: "image in use" };
      }
      return { ok: true, exitCode: 0, stdout: "", output: "pruned" };
    };

    const result = await cleanupOldDockerResources({
      run,
      cwd: "/srv/orkbot",
      projectName: "orkbot",
      repositories: ["ghcr.io/orkbot-run/ork/app"],
      keepTags: new Set(["sha-new"]),
      buildCacheKeepStorageGb: 2,
    });

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("ps failed");
    expect(result.output).toContain("image in use");
    expect(calls.some((args) => args[0] === "image" && args[1] === "prune")).toBe(true);
    expect(calls.some((args) => args[0] === "builder" && args[1] === "prune")).toBe(true);
  });
});
