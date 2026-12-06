// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertSafeDevTag,
  assertSafeSshTarget,
  buildDockerBuildArgs,
  buildRemoteComposeCommand,
  loadDeployConfig,
  parseArgs,
  resolveImageRepositories,
  sanitizeBranchTag,
  shellQuote,
} from "./push-dev-server.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT_PATH = path.join(REPO_ROOT, "scripts", "push-dev-server.mjs");

test("assertSafeDevTag accepts dev tags and rejects production/CI tags", () => {
  for (const valid of ["dev", "dev-test", "feature_1.2", "qa-2026"]) {
    assert.equal(assertSafeDevTag(valid), valid);
  }

  for (const forbidden of [
    "latest",
    "edge",
    "EDGE",
    "v1.2.3",
    "v0.7.0-beta.1",
    "sha-abc1234",
    "main",
    "master",
    "prod",
    "production",
    "stable",
    "beta",
    "release",
    "canary",
    "release-1",
    "prod-1",
  ]) {
    assert.throws(() => assertSafeDevTag(forbidden), /reserved/);
  }

  for (const invalid of ["", null, undefined, "-bad", "bad:tag", "bad tag", "a".repeat(129)]) {
    assert.throws(() => assertSafeDevTag(invalid));
  }
});

test("sanitizeBranchTag normalizes branch names into safe dev tags", () => {
  assert.equal(sanitizeBranchTag("feat/fast_server-push"), "dev-feat-fast_server-push");
  assert.equal(sanitizeBranchTag("Codex/Central-Gmail"), "dev-codex-central-gmail");
  assert.equal(sanitizeBranchTag("dev/my-feature"), "dev-my-feature");
  assert.equal(sanitizeBranchTag("dev-already"), "dev-already");
  assert.equal(sanitizeBranchTag("main"), "dev-main");
  assert.equal(sanitizeBranchTag("HEAD"), "dev");
  assert.equal(sanitizeBranchTag(""), "dev");
  assert.equal(sanitizeBranchTag("///..."), "dev");

  const longTag = sanitizeBranchTag(`feature/${"x".repeat(100)}`);
  assert.ok(longTag.startsWith("dev-feature-"));
  assert.ok(longTag.length <= 64);
  assert.equal(assertSafeDevTag(longTag), longTag);
});

test("resolveImageRepositories handles HTTPS, SSH, fallback, and overrides", () => {
  assert.deepEqual(resolveImageRepositories({ remoteUrl: "https://github.com/Acme/Ork.git" }), {
    app: "ghcr.io/acme/ork/app",
    computer: "ghcr.io/acme/ork/computer",
  });
  assert.deepEqual(resolveImageRepositories({ remoteUrl: "git@github.com:orkbot-run/ork.git" }), {
    app: "ghcr.io/orkbot-run/ork/app",
    computer: "ghcr.io/orkbot-run/ork/computer",
  });
  assert.deepEqual(resolveImageRepositories({ remoteUrl: "" }), {
    app: "ghcr.io/orkbot-run/ork/app",
    computer: "ghcr.io/orkbot-run/ork/computer",
  });
  assert.deepEqual(
    resolveImageRepositories({
      imageRepo: "localhost:5000/ork-server/",
      computerImageRepo: "localhost:5000/ork-computer",
    }),
    {
      app: "localhost:5000/ork-server",
      computer: "localhost:5000/ork-computer",
    },
  );
  assert.deepEqual(
    resolveImageRepositories({
      imageRepo: "registry.example.test:5000/ork-server",
    }),
    {
      app: "registry.example.test:5000/ork-server",
      computer: "registry.example.test:5000/ork-server-computer",
    },
  );
  assert.throws(
    () => resolveImageRepositories({ imageRepo: "ghcr.io/orkbot-run/ork/app:edge" }),
    /omit the ":tag"/,
  );
});

test("parseArgs parses options and enforces conflicts and safety checks", () => {
  const parsed = parseArgs([
    "--tag=qa-1",
    "--compose-file",
    "a.yml,b.yml",
    "--compose-file",
    "c.yml",
    "--target",
    "eu-1",
    "--target",
    "all",
    "--services",
    "api,worker",
    "--with-computer",
    "--dry-run",
  ]);
  assert.equal(parsed.tag, "qa-1");
  assert.deepEqual(parsed.composeFiles, ["a.yml", "b.yml", "c.yml"]);
  assert.deepEqual(parsed.targets, ["eu-1", "all"]);
  assert.deepEqual(parsed.services, ["api", "worker"]);
  assert.equal(parsed.withComputer, true);
  assert.equal(parsed.dryRun, true);

  assert.throws(() => parseArgs(["--tag", "dev", "--branch"]), /Cannot combine --tag and --branch/);
  assert.throws(
    () => parseArgs(["--ssh", "a@b", "--ssh-direct", "a@b", "--remote-dir", "/srv/ork"]),
    /Cannot combine --ssh and --ssh-direct/,
  );
  assert.throws(() => parseArgs(["--push", "--no-push"]), /Cannot combine --push and --no-push/);
  assert.throws(() => parseArgs(["--ssh", "deploy@host"]), /requires --remote-dir/);
  assert.throws(() => parseArgs(["--unknown-flag"]), /Unknown option/);
  assert.throws(() => parseArgs(["--tag"]), /requires a value/);
  assert.throws(() => parseArgs(["--ssh=-oProxyCommand=evil"]), /must not start with "-"/);
  assert.throws(() => assertSafeSshTarget("-oProxyCommand=evil"), /must not start with "-"/);
  assert.throws(() => assertSafeSshTarget("user@host rm -rf /"), /whitespace/);
});

test("loadDeployConfig validates targets, modes, and reserved tags", () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ork-dev-deploy-config-"));
  try {
    const missing = path.join(tmpDir, "missing.json");
    assert.equal(loadDeployConfig(missing, { required: false }), null);
    assert.throws(() => loadDeployConfig(missing, { required: true }), /not found/);

    const validPath = path.join(tmpDir, "valid.json");
    writeFileSync(
      validPath,
      JSON.stringify({
        defaultTag: "dev-team",
        targets: {
          registry: {
            mode: "ssh",
            ssh: "deploy@host-a.example.test",
            remoteDir: "/srv/orkbot",
            composeFiles: ["docker-compose.images.yml"],
            envFile: ".env",
            services: ["api", "worker"],
            sudo: true,
            setTag: true,
          },
          direct: {
            mode: "ssh-direct",
            ssh: "deploy@host-b.example.test",
            tag: "dev-b",
          },
        },
      }),
    );
    const loaded = loadDeployConfig(validPath, { required: true });
    assert.equal(loaded.defaultTag, "dev-team");
    assert.equal(loaded.targets.registry.mode, "ssh");
    assert.equal(loaded.targets.direct.tag, "dev-b");

    const badModePath = path.join(tmpDir, "bad-mode.json");
    writeFileSync(
      badModePath,
      JSON.stringify({
        targets: { broken: { mode: "easypanel", ssh: "a@b.test" } },
      }),
    );
    assert.throws(() => loadDeployConfig(badModePath, { required: true }), /invalid mode/);

    const badTagPath = path.join(tmpDir, "bad-tag.json");
    writeFileSync(
      badTagPath,
      JSON.stringify({
        targets: { prodlike: { mode: "ssh-direct", ssh: "a@b.test", tag: "edge" } },
      }),
    );
    assert.throws(() => loadDeployConfig(badTagPath, { required: true }), /reserved/);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("buildDockerBuildArgs and buildRemoteComposeCommand format args and quoting safely", () => {
  assert.deepEqual(
    buildDockerBuildArgs({
      dockerfile: "infra/compose/Dockerfile",
      context: ".",
      platform: "linux/amd64",
      ref: "ghcr.io/orkbot-run/ork/app:dev",
      gitSha: "0123456789abcdef",
      noCache: true,
    }),
    [
      "buildx",
      "build",
      "--load",
      "--platform",
      "linux/amd64",
      "--file",
      "infra/compose/Dockerfile",
      "--no-cache",
      "--build-arg",
      "GIT_SHA=0123456789abcdef",
      "--tag",
      "ghcr.io/orkbot-run/ork/app:dev",
      ".",
    ],
  );

  assert.equal(shellQuote("/srv/my 'app'/ork"), "'/srv/my '\\''app'\\''/ork'");

  const sshCmd = buildRemoteComposeCommand({
    mode: "ssh",
    remoteDir: "/srv/my 'ork' dir",
    composeFiles: ["docker-compose.images.yml", "docker-compose.override.yml"],
    envFile: ".env.dev",
    services: ["api", "worker"],
    sudo: true,
    tag: "dev-1",
    setTag: true,
  });
  assert.equal(
    sshCmd,
    "cd '/srv/my '\\''ork'\\'' dir' && sudo env ORKBOT_IMAGE_TAG='dev-1' docker compose --env-file '.env.dev' -f 'docker-compose.images.yml' -f 'docker-compose.override.yml' pull 'api' 'worker' && sudo env ORKBOT_IMAGE_TAG='dev-1' docker compose --env-file '.env.dev' -f 'docker-compose.images.yml' -f 'docker-compose.override.yml' up -d 'api' 'worker'",
  );

  const directCmd = buildRemoteComposeCommand({
    mode: "ssh-direct",
    remoteDir: "/srv/orkbot",
    composeFiles: ["docker-compose.images.yml"],
    services: ["api"],
    sudo: false,
    tag: "dev",
    setTag: false,
  });
  assert.equal(
    directCmd,
    "cd '/srv/orkbot' && docker compose -f 'docker-compose.images.yml' up -d --pull never 'api'",
  );

  const sshWithComputerCmd = buildRemoteComposeCommand({
    mode: "ssh",
    remoteDir: "/srv/orkbot",
    composeFiles: ["docker-compose.images.yml"],
    envFile: ".env",
    services: ["api", "supervisor"],
    sudo: true,
    tag: "dev",
    setTag: true,
    withComputer: true,
  });
  assert.equal(
    sshWithComputerCmd,
    "cd '/srv/orkbot' && sudo env ORKBOT_IMAGE_TAG='dev' ORKBOT_COMPUTER_IMAGE_TAG='dev' docker compose --env-file '.env' -f 'docker-compose.images.yml' pull 'api' 'supervisor' && sudo env ORKBOT_IMAGE_TAG='dev' ORKBOT_COMPUTER_IMAGE_TAG='dev' docker compose --env-file '.env' -f 'docker-compose.images.yml' up -d 'api' 'supervisor'",
  );

  const directWithComputerCmd = buildRemoteComposeCommand({
    mode: "ssh-direct",
    remoteDir: "/srv/orkbot",
    composeFiles: ["docker-compose.images.yml"],
    envFile: ".env",
    services: ["api", "supervisor"],
    sudo: false,
    tag: "dev-feature",
    setTag: true,
    withComputer: true,
  });
  assert.equal(
    directWithComputerCmd,
    "cd '/srv/orkbot' && ORKBOT_IMAGE_TAG='dev-feature' ORKBOT_COMPUTER_IMAGE_TAG='dev-feature' docker compose --env-file '.env' -f 'docker-compose.images.yml' up -d --pull never 'api' 'supervisor'",
  );
});

test("CLI smoke checks for help, init-config, dry-run, reserved tag rejection, and ssh-direct", () => {
  const helpOut = execFileSync("node", [SCRIPT_PATH, "--help"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  assert.match(helpOut, /Usage: pnpm server:push/);

  const initOut = execFileSync("node", [SCRIPT_PATH, "--init-config"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  const initJson = JSON.parse(initOut);
  assert.equal(initJson.defaultTag, "dev");
  assert.ok(initJson.targets);

  const dryOut = execFileSync("node", [SCRIPT_PATH, "--dry-run"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  assert.match(dryOut, /infra\/compose\/Dockerfile/);
  assert.match(dryOut, /ghcr\.io\/orkbot-run\/ork\/app:dev/);
  assert.match(dryOut, /check-image\.sh/);
  assert.match(dryOut, /docker push ghcr\.io\/orkbot-run\/ork\/app:dev/);

  assert.throws(
    () =>
      execFileSync("node", [SCRIPT_PATH, "--dry-run", "--tag", "edge"], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    (err) => err.status !== 0 && /edge.*reserved/i.test(String(err.stderr)),
  );

  const directDryOut = execFileSync(
    "node",
    [
      SCRIPT_PATH,
      "--dry-run",
      "--ssh-direct",
      "user@host.example",
      "--remote-dir",
      "/srv/orkbot",
      "--sudo",
      "--set-tag",
    ],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
    },
  );
  assert.match(directDryOut, /docker save ghcr\.io\/orkbot-run\/ork\/app:dev/);
  assert.match(directDryOut, /gunzip \| docker load/);
  assert.match(directDryOut, /--pull never/);
  assert.match(directDryOut, /sudo env ORKBOT_IMAGE_TAG='\\''dev'\\''/);
  assert.doesNotMatch(directDryOut, /ORKBOT_COMPUTER_IMAGE_TAG=/);
  assert.doesNotMatch(directDryOut, /docker push /);

  const withComputerDryOut = execFileSync(
    "node",
    [
      SCRIPT_PATH,
      "--dry-run",
      "--with-computer",
      "--ssh-direct",
      "user@host.example",
      "--remote-dir",
      "/srv/orkbot",
      "--set-tag",
    ],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
    },
  );
  assert.match(
    withComputerDryOut,
    /docker save ghcr\.io\/orkbot-run\/ork\/app:dev ghcr\.io\/orkbot-run\/ork\/computer:dev/,
  );
  assert.match(
    withComputerDryOut,
    /ORKBOT_IMAGE_TAG='\\''dev'\\'' ORKBOT_COMPUTER_IMAGE_TAG='\\''dev'\\''/,
  );
});
