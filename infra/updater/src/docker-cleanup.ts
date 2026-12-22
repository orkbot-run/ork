// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import {
  IMAGE_TAG_ENV,
  isValidImageName,
  isValidImageTag,
  PREVIOUS_IMAGE_TAG_ENV,
} from "@orkbot/core";
import type { UpdaterCommandRunner } from "./index.js";
import type { UpdaterConfig } from "./updater-logic.js";
import {
  DEFAULT_COMPUTER_IMAGE,
  DEFAULT_UPDATER_IMAGE,
  readEnvAssignment,
  truncateOutput,
} from "./updater-logic.js";

const CONTAINER_ID = /^[a-f0-9]{12,64}$/;
const LIST_TIMEOUT_MS = 30_000;
const REMOVE_CONTAINERS_TIMEOUT_MS = 60_000;
const REMOVE_IMAGES_TIMEOUT_MS = 180_000;
const PRUNE_TIMEOUT_MS = 300_000;

export function selectExitedContainerIds(stdout: string): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const token of stdout.split(/\s+/)) {
    if (!CONTAINER_ID.test(token) || seen.has(token)) continue;
    seen.add(token);
    ids.push(token);
  }
  return ids;
}

export function selectStaleImageRefs(
  stdout: string,
  repository: string,
  keepTags: ReadonlySet<string>,
): string[] {
  const seen = new Set<string>();
  const refs: string[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    const idx = line.lastIndexOf(":");
    if (idx <= 0) continue;
    const repo = line.slice(0, idx);
    const tag = line.slice(idx + 1);
    if (repo !== repository || tag === "<none>" || !isValidImageTag(tag) || keepTags.has(tag)) {
      continue;
    }
    const ref = `${repo}:${tag}`;
    if (seen.has(ref)) continue;
    seen.add(ref);
    refs.push(ref);
  }
  return refs;
}

export function resolveCleanupTargets(input: {
  config: Pick<UpdaterConfig, "image" | "computerImage" | "updaterImage">;
  envContents: string;
  keepTags: readonly (string | null | undefined)[];
}): { repositories: string[]; keepTags: Set<string> } {
  const repoCandidates = [
    input.config.image,
    input.config.computerImage ?? DEFAULT_COMPUTER_IMAGE,
    input.config.updaterImage ?? DEFAULT_UPDATER_IMAGE,
    readEnvAssignment(input.envContents, "ORKBOT_IMAGE"),
    readEnvAssignment(input.envContents, "ORKBOT_COMPUTER_IMAGE"),
    readEnvAssignment(input.envContents, "ORKBOT_UPDATER_IMAGE"),
  ];
  const seenRepos = new Set<string>();
  const repositories: string[] = [];
  for (const candidate of repoCandidates) {
    if (typeof candidate !== "string" || !isValidImageName(candidate) || seenRepos.has(candidate)) {
      continue;
    }
    seenRepos.add(candidate);
    repositories.push(candidate);
  }

  const tagCandidates = [
    ...input.keepTags,
    readEnvAssignment(input.envContents, IMAGE_TAG_ENV),
    readEnvAssignment(input.envContents, PREVIOUS_IMAGE_TAG_ENV),
    readEnvAssignment(input.envContents, "ORKBOT_COMPUTER_IMAGE_TAG"),
    readEnvAssignment(input.envContents, "ORKBOT_UPDATER_IMAGE_TAG"),
  ];
  const keepTags = new Set<string>();
  for (const candidate of tagCandidates) {
    if (typeof candidate === "string" && isValidImageTag(candidate)) {
      keepTags.add(candidate);
    }
  }
  return { repositories, keepTags };
}

export async function cleanupOldDockerResources(input: {
  run: UpdaterCommandRunner;
  cwd: string;
  projectName: string;
  repositories: readonly string[];
  keepTags: ReadonlySet<string>;
  buildCacheKeepStorageGb: number;
}): Promise<{ ok: boolean; exitCode: number | null; output: string }> {
  const lines: string[] = [];
  const warnings: string[] = [];
  let lastExitCode: number | null = null;

  const recordFailure = (label: string, result: { exitCode: number | null; output: string }) => {
    lastExitCode = result.exitCode;
    const message = result.output ? `${label}: ${result.output}` : label;
    warnings.push(message);
    lines.push(message);
  };

  // 1. Remove exited bot-team containers for this project (never --force, never touch volumes).
  const psResult = await input.run(
    "docker",
    [
      "ps",
      "-a",
      "--filter",
      `name=^/${input.projectName}-bot-team-`,
      "--filter",
      "status=exited",
      "--format",
      "{{.ID}}",
    ],
    { cwd: input.cwd, timeoutMs: LIST_TIMEOUT_MS },
  );
  if (!psResult.ok) {
    recordFailure("Could not list exited bot-team containers", psResult);
  } else {
    const containerIds = selectExitedContainerIds(psResult.stdout);
    if (containerIds.length > 0) {
      const rmResult = await input.run("docker", ["rm", ...containerIds], {
        cwd: input.cwd,
        timeoutMs: REMOVE_CONTAINERS_TIMEOUT_MS,
      });
      if (!rmResult.ok) {
        recordFailure("Could not remove exited bot-team containers", rmResult);
      } else {
        lines.push(`Removed ${containerIds.length} exited bot-team container(s).`);
      }
    }
  }

  // 2. Remove stale tags across Ork repositories, keeping active/rollback tags (never --force).
  const staleSeen = new Set<string>();
  const staleRefs: string[] = [];
  for (const repo of input.repositories) {
    const imagesResult = await input.run(
      "docker",
      ["images", "--format", "{{.Repository}}:{{.Tag}}", repo],
      { cwd: input.cwd, timeoutMs: LIST_TIMEOUT_MS },
    );
    if (!imagesResult.ok) {
      recordFailure(`Could not list images for ${repo}`, imagesResult);
      continue;
    }
    for (const ref of selectStaleImageRefs(imagesResult.stdout, repo, input.keepTags)) {
      if (staleSeen.has(ref)) continue;
      staleSeen.add(ref);
      staleRefs.push(ref);
    }
  }
  if (staleRefs.length > 0) {
    const rmiResult = await input.run("docker", ["rmi", ...staleRefs], {
      cwd: input.cwd,
      timeoutMs: REMOVE_IMAGES_TIMEOUT_MS,
    });
    if (!rmiResult.ok) {
      recordFailure("Could not remove some stale images", rmiResult);
    } else {
      lines.push(`Removed ${staleRefs.length} stale image tag(s).`);
    }
  }

  // 3. Prune dangling (<none>) images only (never -a, never volumes).
  const imagePrune = await input.run("docker", ["image", "prune", "--force"], {
    cwd: input.cwd,
    timeoutMs: PRUNE_TIMEOUT_MS,
  });
  if (!imagePrune.ok) {
    recordFailure("Dangling image prune failed", imagePrune);
  } else if (imagePrune.output) {
    lines.push(imagePrune.output);
  }

  // 4. Trim Docker build cache.
  const builderPrune = await input.run(
    "docker",
    ["builder", "prune", "--force", "--keep-storage", `${input.buildCacheKeepStorageGb}GB`],
    { cwd: input.cwd, timeoutMs: PRUNE_TIMEOUT_MS },
  );
  if (!builderPrune.ok) {
    recordFailure("Build cache prune failed", builderPrune);
  } else if (builderPrune.output) {
    lines.push(builderPrune.output);
  }

  return {
    ok: warnings.length === 0,
    exitCode: warnings.length === 0 ? 0 : lastExitCode,
    output: truncateOutput(lines.join("\n")),
  };
}
