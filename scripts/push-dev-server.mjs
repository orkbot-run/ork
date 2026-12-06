#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createGzip } from "node:zlib";

const execFileAsync = promisify(execFile);

const DEFAULT_CONFIG_FILE = ".ork-dev-deploy.local.json";
const DEFAULT_PLATFORM = "linux/amd64";
const DEFAULT_APP_IMAGE = "ghcr.io/orkbot-run/ork/app";
const DOCKER_TAG_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

const RESERVED_EXACT_TAGS = new Set([
  "latest",
  "edge",
  "main",
  "master",
  "prod",
  "production",
  "stable",
  "beta",
  "release",
  "canary",
]);

const RESERVED_TAG_PATTERNS = [/^v\d/i, /^sha-/i, /^release-/i, /^prod-/i];

export function assertSafeDevTag(tag) {
  if (typeof tag !== "string" || tag.length === 0) {
    throw new Error("Docker tag must be a non-empty string.");
  }
  if (!DOCKER_TAG_PATTERN.test(tag)) {
    throw new Error(
      `Invalid Docker tag "${tag}". Use 1-128 characters matching [A-Za-z0-9_][A-Za-z0-9_.-]*.`,
    );
  }
  const normalized = tag.toLowerCase();
  if (
    RESERVED_EXACT_TAGS.has(normalized) ||
    RESERVED_TAG_PATTERNS.some((pattern) => pattern.test(tag))
  ) {
    throw new Error(
      `Refusing tag "${tag}": this tag is reserved for production, CI, or updater releases. Use a dev tag such as "dev" or "--branch".`,
    );
  }
  return tag;
}

export function sanitizeBranchTag(branchName) {
  if (typeof branchName !== "string") return "dev";
  const trimmed = branchName.trim();
  if (!trimmed || trimmed === "HEAD") return "dev";

  let cleaned = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");
  cleaned = cleaned.replace(/^dev-+/, "").replace(/^[.-]+|[.-]+$/g, "");
  if (!cleaned) return "dev";

  const candidate = `dev-${cleaned}`.slice(0, 64).replace(/[.-]+$/g, "");
  if (!candidate || candidate === "dev-") return "dev";
  try {
    return assertSafeDevTag(candidate);
  } catch {
    return "dev";
  }
}

function normalizeImageRepo(repo, label) {
  const trimmed = repo.trim().replace(/\/+$/, "");
  if (!trimmed || /\s/.test(trimmed) || trimmed.includes("@")) {
    throw new Error(`Invalid ${label} repository "${repo}". Pass a repository without a tag.`);
  }
  const lastSegment = trimmed.split("/").pop() ?? "";
  if (lastSegment.includes(":")) {
    throw new Error(
      `Invalid ${label} repository "${repo}": omit the ":tag" suffix (pass it with --tag instead).`,
    );
  }
  return trimmed;
}

export function resolveImageRepositories({ imageRepo, computerImageRepo, remoteUrl } = {}) {
  let app = DEFAULT_APP_IMAGE;
  if (imageRepo !== undefined && imageRepo.trim() !== "") {
    app = normalizeImageRepo(imageRepo, "app image");
  } else if (typeof remoteUrl === "string" && remoteUrl.trim() !== "") {
    const cleanedRemote = remoteUrl.trim().replace(/\/+$/, "");
    const match = cleanedRemote.match(/github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?$/i);
    if (match) {
      app = `ghcr.io/${match[1].toLowerCase()}/app`;
    }
  }

  let computer;
  if (computerImageRepo !== undefined && computerImageRepo.trim() !== "") {
    computer = normalizeImageRepo(computerImageRepo, "computer image");
  } else if (app.endsWith("/app")) {
    computer = `${app.slice(0, -"/app".length)}/computer`;
  } else {
    computer = `${app}-computer`;
  }

  return { app, computer };
}

export function shellQuote(value) {
  const text = String(value);
  return `'${text.replace(/'/g, "'\\''")}'`;
}

function envValue(name) {
  return process.env[name]?.trim() || undefined;
}

function hasWhitespaceOrControlChars(value) {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (/\s/.test(ch) || code < 32 || code === 127) return true;
  }
  return false;
}

export function assertSafeSshTarget(host) {
  if (typeof host !== "string" || host.length === 0) {
    throw new Error("SSH target must be a non-empty host or user@host string.");
  }
  if (hasWhitespaceOrControlChars(host)) {
    throw new Error(
      `Invalid SSH target "${host}": whitespace and control characters are not allowed.`,
    );
  }
  if (host.startsWith("-")) {
    throw new Error(`Invalid SSH target "${host}": host must not start with "-".`);
  }
  return host;
}

function splitListValues(value, flagName) {
  const items = value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (items.length === 0) {
    throw new Error(`${flagName} requires at least one non-empty value.`);
  }
  for (const item of items) {
    if (item.startsWith("-")) {
      throw new Error(`Invalid value "${item}" for ${flagName}.`);
    }
  }
  return items;
}

export function parseArgs(argv) {
  const options = {
    tag: undefined,
    branch: false,
    image: undefined,
    computerImage: undefined,
    withComputer: false,
    platform: DEFAULT_PLATFORM,
    noPush: false,
    push: false,
    skipCheck: false,
    noCache: false,
    ssh: undefined,
    sshDirect: undefined,
    remoteDir: undefined,
    composeFiles: [],
    envFile: undefined,
    services: [],
    sudo: false,
    setTag: false,
    targets: [],
    configPath: undefined,
    configExplicit: false,
    initConfig: false,
    dryRun: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index++) {
    const rawArg = argv[index];
    if (rawArg === "--") continue;
    if (rawArg === "--help" || rawArg === "-h") {
      options.help = true;
      continue;
    }
    if (rawArg === "--branch") {
      options.branch = true;
      continue;
    }
    if (rawArg === "--with-computer") {
      options.withComputer = true;
      continue;
    }
    if (rawArg === "--no-push") {
      options.noPush = true;
      continue;
    }
    if (rawArg === "--push") {
      options.push = true;
      continue;
    }
    if (rawArg === "--skip-check") {
      options.skipCheck = true;
      continue;
    }
    if (rawArg === "--no-cache") {
      options.noCache = true;
      continue;
    }
    if (rawArg === "--sudo") {
      options.sudo = true;
      continue;
    }
    if (rawArg === "--set-tag") {
      options.setTag = true;
      continue;
    }
    if (rawArg === "--init-config") {
      options.initConfig = true;
      continue;
    }
    if (rawArg === "--dry-run") {
      options.dryRun = true;
      continue;
    }

    let flag = rawArg;
    let inlineValue;
    const eqIndex = rawArg.indexOf("=");
    if (rawArg.startsWith("--") && eqIndex !== -1) {
      flag = rawArg.slice(0, eqIndex);
      inlineValue = rawArg.slice(eqIndex + 1);
    }

    const readValue = () => {
      if (inlineValue !== undefined) {
        if (!inlineValue) throw new Error(`${flag} requires a value.`);
        return inlineValue;
      }
      const next = argv[index + 1];
      if (next === undefined || (next.startsWith("-") && next !== "-")) {
        throw new Error(`${flag} requires a value.`);
      }
      index += 1;
      return next;
    };

    switch (flag) {
      case "--tag":
        options.tag = assertSafeDevTag(readValue());
        break;
      case "--image":
        options.image = readValue();
        break;
      case "--computer-image":
        options.computerImage = readValue();
        break;
      case "--platform":
        options.platform = readValue();
        break;
      case "--ssh":
        options.ssh = assertSafeSshTarget(readValue());
        break;
      case "--ssh-direct":
        options.sshDirect = assertSafeSshTarget(readValue());
        break;
      case "--remote-dir":
        options.remoteDir = readValue();
        break;
      case "--compose-file":
        options.composeFiles.push(...splitListValues(readValue(), "--compose-file"));
        break;
      case "--env-file":
        options.envFile = readValue();
        break;
      case "--services":
        options.services.push(...splitListValues(readValue(), "--services"));
        break;
      case "--target":
        options.targets.push(readValue());
        break;
      case "--config":
        options.configPath = readValue();
        options.configExplicit = true;
        break;
      default:
        throw new Error(
          rawArg.startsWith("-")
            ? `Unknown option "${rawArg}". Run with --help for usage.`
            : `Unexpected positional argument "${rawArg}". Run with --help for usage.`,
        );
    }
  }

  if (options.tag && options.branch) {
    throw new Error("Cannot combine --tag and --branch.");
  }
  if (options.ssh && options.sshDirect) {
    throw new Error("Cannot combine --ssh and --ssh-direct.");
  }
  if (options.push && options.noPush) {
    throw new Error("Cannot combine --push and --no-push.");
  }
  if (options.targets.length > 0 && (options.ssh || options.sshDirect)) {
    throw new Error("Cannot combine --target with --ssh or --ssh-direct.");
  }
  if (options.ssh && !options.remoteDir) {
    throw new Error("--ssh requires --remote-dir <path>.");
  }

  return options;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertOptionalString(value, fieldName) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Config field "${fieldName}" must be a non-empty string.`);
  }
  return value.trim();
}

function assertOptionalStringArray(value, fieldName) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error(`Config field "${fieldName}" must be an array of strings.`);
  }
  return value.map((item, idx) => {
    if (typeof item !== "string" || item.trim() === "" || item.trim().startsWith("-")) {
      throw new Error(`Config field "${fieldName}[${idx}]" must be a valid non-empty string.`);
    }
    return item.trim();
  });
}

function assertOptionalBoolean(value, fieldName) {
  if (value === undefined) return false;
  if (typeof value !== "boolean") {
    throw new Error(`Config field "${fieldName}" must be a boolean.`);
  }
  return value;
}

export function loadDeployConfig(configPath, { required = false } = {}) {
  if (!existsSync(configPath)) {
    if (required) {
      throw new Error(
        `Deploy config not found at ${configPath}. Run --init-config for a template.`,
      );
    }
    return null;
  }

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    throw new Error(
      `Invalid JSON in deploy config ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  if (!isPlainObject(parsed)) {
    throw new Error(`Deploy config ${configPath} must be a JSON object.`);
  }

  const defaultTag =
    parsed.defaultTag === undefined
      ? undefined
      : assertSafeDevTag(assertOptionalString(parsed.defaultTag, "defaultTag"));
  const image = assertOptionalString(parsed.image, "image");
  const computerImage = assertOptionalString(parsed.computerImage, "computerImage");
  const platform = assertOptionalString(parsed.platform, "platform");

  const targets = {};
  if (parsed.targets !== undefined) {
    if (!isPlainObject(parsed.targets)) {
      throw new Error(`Config field "targets" in ${configPath} must be an object.`);
    }
    for (const [name, rawTarget] of Object.entries(parsed.targets)) {
      if (!name || name === "all") {
        throw new Error(`Invalid target name "${name}" in ${configPath}.`);
      }
      if (!isPlainObject(rawTarget)) {
        throw new Error(`Target "${name}" in ${configPath} must be an object.`);
      }
      const mode = rawTarget.mode;
      if (mode !== "ssh" && mode !== "ssh-direct") {
        throw new Error(
          `Target "${name}" has invalid mode "${String(mode)}" (use "ssh" or "ssh-direct").`,
        );
      }
      const ssh = assertSafeSshTarget(rawTarget.ssh);
      const remoteDir = assertOptionalString(rawTarget.remoteDir, `targets.${name}.remoteDir`);
      if (mode === "ssh" && !remoteDir) {
        throw new Error(`Target "${name}" with mode "ssh" requires remoteDir.`);
      }
      const tag =
        rawTarget.tag === undefined
          ? undefined
          : assertSafeDevTag(assertOptionalString(rawTarget.tag, `targets.${name}.tag`));

      targets[name] = {
        name,
        mode,
        ssh,
        remoteDir,
        composeFiles: assertOptionalStringArray(
          rawTarget.composeFiles,
          `targets.${name}.composeFiles`,
        ),
        envFile: assertOptionalString(rawTarget.envFile, `targets.${name}.envFile`),
        services: assertOptionalStringArray(rawTarget.services, `targets.${name}.services`),
        sudo: assertOptionalBoolean(rawTarget.sudo, `targets.${name}.sudo`),
        setTag: assertOptionalBoolean(rawTarget.setTag, `targets.${name}.setTag`),
        tag,
      };
    }
  }

  return {
    defaultTag,
    image,
    computerImage,
    platform,
    targets,
  };
}

export function buildDockerBuildArgs({
  dockerfile,
  context,
  platform,
  ref,
  gitSha,
  noCache = false,
  legacy = false,
}) {
  const args = legacy ? ["build"] : ["buildx", "build", "--load"];
  if (platform) args.push("--platform", platform);
  args.push("--file", dockerfile);
  if (noCache) args.push("--no-cache");
  if (gitSha) args.push("--build-arg", `GIT_SHA=${gitSha}`);
  args.push("--tag", ref, context);
  return args;
}

export function buildRemoteComposeCommand({
  mode,
  remoteDir,
  composeFiles = [],
  envFile,
  services = [],
  sudo = false,
  tag,
  setTag = false,
  withComputer = false,
}) {
  if (!remoteDir) {
    throw new Error("remoteDir is required to build a remote docker compose command.");
  }
  if (mode !== "ssh" && mode !== "ssh-direct") {
    throw new Error(`Unsupported target mode "${mode}".`);
  }

  const prefixParts = [];
  if (sudo) prefixParts.push("sudo");
  if (setTag && tag) {
    if (sudo) prefixParts.push("env");
    prefixParts.push(`ORKBOT_IMAGE_TAG=${shellQuote(tag)}`);
    if (withComputer) {
      prefixParts.push(`ORKBOT_COMPUTER_IMAGE_TAG=${shellQuote(tag)}`);
    }
  }

  const composeArgs = ["docker", "compose"];
  if (envFile) composeArgs.push("--env-file", shellQuote(envFile));
  for (const file of composeFiles) {
    composeArgs.push("-f", shellQuote(file));
  }

  const cmdPrefix = [...prefixParts, ...composeArgs].join(" ");
  const serviceSuffix = services.length > 0 ? ` ${services.map(shellQuote).join(" ")}` : "";

  const composeAction =
    mode === "ssh"
      ? `${cmdPrefix} pull${serviceSuffix} && ${cmdPrefix} up -d${serviceSuffix}`
      : `${cmdPrefix} up -d --pull never${serviceSuffix}`;

  return `cd ${shellQuote(remoteDir)} && ${composeAction}`;
}

export function exampleDeployConfig() {
  return {
    defaultTag: "dev",
    platform: "linux/amd64",
    targets: {
      "test-registry": {
        mode: "ssh",
        ssh: "deploy@bot-test-1.example.test",
        remoteDir: "/srv/orkbot",
        composeFiles: ["docker-compose.images.yml"],
        envFile: ".env",
        services: ["api", "worker", "web", "supervisor"],
        sudo: false,
        setTag: true,
      },
      "test-direct": {
        mode: "ssh-direct",
        ssh: "deploy@bot-test-2.example.test",
        remoteDir: "/srv/orkbot",
        composeFiles: ["docker-compose.images.yml"],
        envFile: ".env",
        services: ["api", "worker", "web", "supervisor"],
        sudo: true,
        setTag: true,
      },
    },
  };
}

function helpText() {
  return `Usage: pnpm server:push -- [options]

Build and ship bot server Docker images directly from your local checkout,
skipping GitHub Actions tests, arm64, updater, SBOM, and provenance.

Production tags (latest, edge, main, master, prod, stable, beta, release, canary,
v*, sha-*, release-*, prod-*) are unconditionally rejected.

Options:
  --tag <tag>              Dev image tag (default: "dev")
  --branch                 Derive dev-<branch> tag from current git branch
  --image <repo>           App repository (default: ghcr.io/<owner>/<repo>/app)
  --computer-image <repo>  Computer sandbox repository
  --with-computer          Also build infra/sandboxes/computer/Dockerfile
  --platform <platform>    Target Docker platform (default: linux/amd64)
  --no-push                Build and scan locally without pushing or SSH rollout
  --push                   Also push to registry when using --ssh-direct
  --skip-check             Skip infra/compose/check-image.sh credential scan
  --no-cache               Pass --no-cache to Docker build
  --ssh <user@host>        Push to registry, then run compose pull && up over SSH
  --ssh-direct <user@host> Stream gzipped image over SSH (docker save | docker load)
  --remote-dir <path>      Remote directory for docker compose (required for --ssh)
  --compose-file <file>    Compose file on remote host (repeatable or comma-separated)
  --env-file <file>        Env file for remote docker compose
  --services <csv>         Services to pull/restart (repeatable or comma-separated)
  --sudo                   Prefix remote docker/compose commands with sudo
  --set-tag                Export ORKBOT_IMAGE_TAG=<tag> on remote docker compose
  --target <name>          Named target from config file (repeatable, or "all")
  --config <path>          Config path (default: ${DEFAULT_CONFIG_FILE})
  --init-config            Print an example ${DEFAULT_CONFIG_FILE} and exit
  --dry-run                Print planned actions without running Docker or SSH
  -h, --help               Show this help
`;
}

function runGit(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function inspectRepo(cwd) {
  const root = runGit(cwd, ["rev-parse", "--show-toplevel"]);
  const sha = runGit(root, ["rev-parse", "HEAD"]);
  const branch = runGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  let remoteUrl = "";
  try {
    remoteUrl = runGit(root, ["config", "--get", "remote.origin.url"]);
  } catch {
    remoteUrl = "";
  }
  const dirty = runGit(root, ["status", "--porcelain"]).length > 0;
  return { root, sha, branch, remoteUrl, dirty };
}

function hasBuildx() {
  try {
    execFileSync("docker", ["buildx", "version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function runInherit(command, args, { cwd, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0) resolve();
      else {
        reject(
          new Error(
            signal
              ? `${command} terminated by signal ${signal}`
              : `${command} exited with code ${code}`,
          ),
        );
      }
    });
  });
}

async function resolveGhcrUser() {
  const fromEnv = envValue("GHCR_USER") || envValue("GITHUB_ACTOR");
  if (fromEnv) return fromEnv;
  try {
    const { stdout } = await execFileAsync("gh", ["api", "user", "-q", ".login"], {
      encoding: "utf8",
    });
    const login = stdout.trim();
    if (login) return login;
  } catch {
    // Fall back to a generic token user; GHCR accepts any non-empty username with a PAT.
  }
  return "x-access-token";
}

async function loginGhcrWithToken(token) {
  const user = await resolveGhcrUser();
  await new Promise((resolve, reject) => {
    const child = spawn("docker", ["login", "ghcr.io", "-u", user, "--password-stdin"], {
      stdio: ["pipe", "inherit", "inherit"],
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`docker login ghcr.io failed with exit code ${code}`));
    });
    child.stdin.end(`${token}\n`);
  });
}

async function pushImage(ref) {
  try {
    await runInherit("docker", ["push", ref]);
  } catch (error) {
    if (ref.startsWith("ghcr.io/")) {
      console.error(
        [
          "",
          "GHCR push failed. If your Docker login lacks package write permissions, refresh and log in:",
          '  gh auth refresh -s write:packages && gh auth token | docker login ghcr.io -u "$(gh api user -q .login)" --password-stdin',
        ].join("\n"),
      );
    }
    throw error;
  }
}

async function streamImagesOverSsh(refs, target) {
  const remoteLoad = target.sudo
    ? "sudo sh -c 'gunzip | docker load'"
    : "sh -c 'gunzip | docker load'";

  const saveProc = spawn("docker", ["save", ...refs], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const sshProc = spawn("ssh", [target.ssh, remoteLoad], {
    stdio: ["pipe", "inherit", "inherit"],
  });
  const gzip = createGzip({ level: 1 });

  const waitFor = (proc, label) =>
    new Promise((resolve, reject) => {
      proc.on("error", reject);
      proc.on("close", (code, signal) => {
        if (code === 0) resolve();
        else {
          reject(
            new Error(
              signal
                ? `${label} terminated by signal ${signal}`
                : `${label} failed with exit code ${code}`,
            ),
          );
        }
      });
    });

  const saveDone = waitFor(saveProc, "docker save");
  const sshDone = waitFor(sshProc, `ssh ${target.ssh}`);

  try {
    await Promise.all([pipeline(saveProc.stdout, gzip, sshProc.stdin), saveDone, sshDone]);
  } catch (error) {
    if (!saveProc.killed) saveProc.kill("SIGTERM");
    if (!sshProc.killed) sshProc.kill("SIGTERM");
    throw error;
  }
}

function resolveTargets(options, config) {
  if (options.targets.length > 0) {
    const names = options.targets.includes("all")
      ? Object.keys(config?.targets ?? {})
      : [...new Set(options.targets)];
    if (names.length === 0) {
      throw new Error("No targets configured in deploy config.");
    }
    return names.map((name) => {
      const target = config?.targets?.[name];
      if (!target) {
        throw new Error(`Target "${name}" was not found in deploy config.`);
      }
      return {
        ...target,
        composeFiles: options.composeFiles.length > 0 ? options.composeFiles : target.composeFiles,
        envFile: options.envFile ?? target.envFile,
        services: options.services.length > 0 ? options.services : target.services,
        sudo: options.sudo || target.sudo,
        setTag: options.setTag || target.setTag,
        remoteDir: options.remoteDir ?? target.remoteDir,
      };
    });
  }

  if (options.ssh || options.sshDirect) {
    return [
      {
        name: "cli",
        mode: options.sshDirect ? "ssh-direct" : "ssh",
        ssh: options.sshDirect ?? options.ssh,
        remoteDir: options.remoteDir,
        composeFiles: options.composeFiles,
        envFile: options.envFile,
        services: options.services,
        sudo: options.sudo,
        setTag: options.setTag,
      },
    ];
  }

  return [];
}

function resolveEffectiveTag(options, config, targets, branch) {
  if (options.tag) return assertSafeDevTag(options.tag);
  if (options.branch) return sanitizeBranchTag(branch);

  const targetTags = [...new Set(targets.map((target) => target.tag).filter(Boolean))];
  if (targetTags.length > 1) {
    throw new Error(
      `Selected targets define conflicting tags (${targetTags.join(", ")}). Pass --tag or --branch to select one.`,
    );
  }
  if (targetTags.length === 1) return assertSafeDevTag(targetTags[0]);
  if (config?.defaultTag) return assertSafeDevTag(config.defaultTag);
  return "dev";
}

function formatSeconds(startMs) {
  return `${((Date.now() - startMs) / 1000).toFixed(1)}s`;
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(helpText());
    return;
  }
  if (options.initConfig) {
    process.stdout.write(`${JSON.stringify(exampleDeployConfig(), null, 2)}\n`);
    return;
  }

  const repo = inspectRepo(process.cwd());
  const configFile = options.configPath
    ? path.resolve(process.cwd(), options.configPath)
    : path.join(repo.root, DEFAULT_CONFIG_FILE);
  const config = loadDeployConfig(configFile, {
    required: options.configExplicit || options.targets.length > 0,
  });

  const targets = resolveTargets(options, config);
  const tag = resolveEffectiveTag(options, config, targets, repo.branch);
  const platform =
    options.platform !== DEFAULT_PLATFORM
      ? options.platform
      : (config?.platform ?? options.platform);

  const { app, computer } = resolveImageRepositories({
    imageRepo: options.image ?? envValue("ORK_DEV_IMAGE") ?? config?.image,
    computerImageRepo:
      options.computerImage ?? envValue("ORK_DEV_COMPUTER_IMAGE") ?? config?.computerImage,
    remoteUrl: repo.remoteUrl,
  });

  const appRef = `${app}:${tag}`;
  const computerRef = `${computer}:${tag}`;
  const refs = options.withComputer ? [appRef, computerRef] : [appRef];

  const allDirectTargets =
    targets.length > 0 && targets.every((target) => target.mode === "ssh-direct");
  const shouldPush = options.noPush ? false : options.push ? true : !allDirectTargets;

  if (!shouldPush && targets.some((target) => target.mode === "ssh")) {
    throw new Error(
      'Targets with mode "ssh" pull from a registry and cannot be used with --no-push.',
    );
  }

  const legacyBuild = options.dryRun ? false : !hasBuildx();
  const appBuildArgs = buildDockerBuildArgs({
    dockerfile: "infra/compose/Dockerfile",
    context: ".",
    platform,
    ref: appRef,
    gitSha: repo.sha,
    noCache: options.noCache,
    legacy: legacyBuild,
  });
  const computerBuildArgs = options.withComputer
    ? buildDockerBuildArgs({
        dockerfile: "infra/sandboxes/computer/Dockerfile",
        context: "infra/sandboxes/computer",
        platform,
        ref: computerRef,
        noCache: options.noCache,
        legacy: legacyBuild,
      })
    : null;

  console.log("=== Ork Dev Server Push ===");
  console.log(`Branch:   ${repo.branch} (${repo.sha.slice(0, 12)}${repo.dirty ? ", dirty" : ""})`);
  console.log(`Platform: ${platform}`);
  console.log(`Images:   ${refs.join(", ")}`);
  console.log(`Scan:     ${options.skipCheck ? "skipped" : "infra/compose/check-image.sh"}`);
  console.log(`Push:     ${shouldPush ? "yes" : "no"}`);
  if (targets.length > 0) {
    console.log(
      `Targets:  ${targets.map((target) => `${target.name} (${target.mode}:${target.ssh})`).join(", ")}`,
    );
  }

  if (options.dryRun) {
    console.log("\n[dry-run] Planned commands:");
    console.log(`  DOCKER_BUILDKIT=1 docker ${appBuildArgs.join(" ")}`);
    if (computerBuildArgs) {
      console.log(`  DOCKER_BUILDKIT=1 docker ${computerBuildArgs.join(" ")}`);
    }
    if (!options.skipCheck) {
      console.log(
        `  docker tag ${appRef} ork-dev-check/app:<pid>-<ts> && bash infra/compose/check-image.sh ork-dev-check/app:<pid>-<ts> ${platform}`,
      );
    }
    if (shouldPush) {
      for (const ref of refs) {
        console.log(`  docker push ${ref}`);
      }
    }
    for (const target of targets) {
      if (target.mode === "ssh-direct") {
        const loadCmd = target.sudo
          ? "sudo sh -c 'gunzip | docker load'"
          : "sh -c 'gunzip | docker load'";
        console.log(`  docker save ${refs.join(" ")} | gzip -1 | ssh ${target.ssh} "${loadCmd}"`);
      }
      if (target.remoteDir) {
        const composeCmd = buildRemoteComposeCommand({
          mode: target.mode,
          remoteDir: target.remoteDir,
          composeFiles: target.composeFiles,
          envFile: target.envFile,
          services: target.services,
          sudo: target.sudo,
          tag,
          setTag: target.setTag,
          withComputer: options.withComputer,
        });
        console.log(`  ssh ${target.ssh} ${shellQuote(composeCmd)}`);
      }
    }
    return;
  }

  const totalStart = Date.now();
  const buildEnv = { ...process.env, DOCKER_BUILDKIT: "1" };

  console.log(`\n--> Building ${appRef}...`);
  const appStart = Date.now();
  await runInherit("docker", appBuildArgs, { cwd: repo.root, env: buildEnv });
  console.log(`    Built ${appRef} in ${formatSeconds(appStart)}`);

  if (computerBuildArgs) {
    console.log(`\n--> Building ${computerRef}...`);
    const computerStart = Date.now();
    await runInherit("docker", computerBuildArgs, { cwd: repo.root, env: buildEnv });
    console.log(`    Built ${computerRef} in ${formatSeconds(computerStart)}`);
  }

  if (!options.skipCheck) {
    console.log("\n--> Checking built app image for credentials/checkout state...");
    const tempRef = `ork-dev-check/app:${process.pid}-${Date.now()}`;
    await runInherit("docker", ["tag", appRef, tempRef], { cwd: repo.root });
    try {
      await runInherit("bash", ["infra/compose/check-image.sh", tempRef, platform], {
        cwd: repo.root,
      });
    } finally {
      await execFileAsync("docker", ["rmi", tempRef]).catch(() => undefined);
    }
  }

  if (shouldPush) {
    const ghcrToken = envValue("GHCR_TOKEN");
    if (ghcrToken && refs.some((ref) => ref.startsWith("ghcr.io/"))) {
      console.log("\n--> Logging in to ghcr.io using GHCR_TOKEN...");
      await loginGhcrWithToken(ghcrToken);
    }
    for (const ref of refs) {
      console.log(`\n--> Pushing ${ref}...`);
      const pushStart = Date.now();
      await pushImage(ref);
      console.log(`    Pushed ${ref} in ${formatSeconds(pushStart)}`);
    }
  }

  for (const target of targets) {
    if (target.mode === "ssh-direct") {
      console.log(`\n--> Streaming ${refs.join(", ")} to ${target.ssh}...`);
      const streamStart = Date.now();
      await streamImagesOverSsh(refs, target);
      console.log(`    Loaded images on ${target.ssh} in ${formatSeconds(streamStart)}`);
    }
    if (target.remoteDir) {
      const composeCmd = buildRemoteComposeCommand({
        mode: target.mode,
        remoteDir: target.remoteDir,
        composeFiles: target.composeFiles,
        envFile: target.envFile,
        services: target.services,
        sudo: target.sudo,
        tag,
        setTag: target.setTag,
        withComputer: options.withComputer,
      });
      console.log(`\n--> Rolling out on ${target.ssh} (${target.remoteDir})...`);
      await runInherit("ssh", [target.ssh, composeCmd]);
    }
  }

  console.log(`\nDone in ${formatSeconds(totalStart)}.`);
  console.log(`Server image tag: ORKBOT_IMAGE_TAG=${tag}`);
  if (options.withComputer) {
    console.log(`Computer image tag: ORKBOT_COMPUTER_IMAGE_TAG=${tag}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
