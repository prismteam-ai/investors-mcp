#!/usr/bin/env node

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ALLOWED_PREFIX = "ONBOARDING_";

function usage() {
  return [
    "Usage:",
    "  node scripts/vercel/sync-onboarding-env.mjs --file docs/onboarding/vercel-env.local --env production",
    "",
    "Options:",
    "  --file <path>            Input KEY=VALUE file (required)",
    "  --env <name>             Vercel environment (production|preview|development). Repeatable.",
    "  --scope <team-or-user>   Optional Vercel scope",
    "  --token <token>          Optional Vercel token (or use VERCEL_TOKEN env var)",
    "  --dry-run                Print actions without mutating Vercel env vars",
    "  --allow-non-onboarding   Also upload non-ONBOARDING_ keys from file",
  ].join("\n");
}

function parseArgs(argv) {
  const options = {
    file: "",
    envs: [],
    scope: "",
    token: process.env.VERCEL_TOKEN || "",
    dryRun: false,
    allowNonOnboarding: false,
  };

  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];

    if (arg === "--help" || arg === "-h") {
      process.stdout.write(`${usage()}\n`);
      process.exit(0);
    }

    if (arg === "--file" && next) {
      options.file = next;
      i += 1;
      continue;
    }
    if (arg === "--env" && next) {
      options.envs.push(next);
      i += 1;
      continue;
    }
    if (arg === "--scope" && next) {
      options.scope = next;
      i += 1;
      continue;
    }
    if (arg === "--token" && next) {
      options.token = next;
      i += 1;
      continue;
    }
    if (arg === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (arg === "--allow-non-onboarding") {
      options.allowNonOnboarding = true;
      continue;
    }

    throw new Error(`Unknown arg: ${arg}\n\n${usage()}`);
  }

  if (!options.file) {
    throw new Error(`Missing --file\n\n${usage()}`);
  }

  if (options.envs.length === 0) {
    options.envs = ["production"];
  }

  return options;
}

function unquote(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\n/g, "\n");
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseEnvFile(pathname) {
  const resolved = resolve(pathname);
  if (!existsSync(resolved)) {
    throw new Error(`Env file not found: ${resolved}`);
  }

  const lines = readFileSync(resolved, "utf8").split(/\r?\n/);
  const entries = [];

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;

    const idx = raw.indexOf("=");
    if (idx <= 0) {
      throw new Error(`Invalid line ${i + 1} in ${resolved}: ${raw}`);
    }

    const key = raw.slice(0, idx).trim();
    const value = unquote(raw.slice(idx + 1));
    if (!key) {
      throw new Error(`Missing key on line ${i + 1} in ${resolved}`);
    }
    entries.push({ key, value });
  }

  return entries;
}

function buildGlobalFlags(options) {
  const flags = [];
  if (options.scope) flags.push("--scope", options.scope);
  if (options.token) flags.push("--token", options.token);
  return flags;
}

function runVercel(args, options = {}) {
  const result = spawnSync("npx", ["-y", "vercel", ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    input: options.input || "",
  });

  return {
    ok: result.status === 0,
    status: result.status,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
  };
}

function ensureVercelAvailable(flags) {
  const probe = runVercel(["whoami", ...flags]);
  if (!probe.ok) {
    const details = [probe.stdout.trim(), probe.stderr.trim()].filter(Boolean).join("\n");
    throw new Error(`Vercel auth/project context check failed.\n${details}`);
  }
}

function syncKeyForEnv(entry, environment, flags, dryRun) {
  const removeArgs = ["env", "rm", entry.key, environment, "--yes", ...flags];
  const addArgs = ["env", "add", entry.key, environment, ...flags];

  if (dryRun) {
    return {
      key: entry.key,
      environment,
      dryRun: true,
      removed: false,
      added: false,
    };
  }

  // Ignore remove failures when variable does not yet exist.
  runVercel(removeArgs);

  const addResult = runVercel(addArgs, { input: `${entry.value}\n` });
  if (!addResult.ok) {
    const details = [addResult.stdout.trim(), addResult.stderr.trim()]
      .filter(Boolean)
      .join("\n");
    throw new Error(`Failed to set ${entry.key} for ${environment}.\n${details}`);
  }

  return {
    key: entry.key,
    environment,
    dryRun: false,
    removed: true,
    added: true,
  };
}

function main() {
  const options = parseArgs(process.argv);
  const rawEntries = parseEnvFile(options.file);
  const entries = rawEntries.filter((entry) =>
    options.allowNonOnboarding ? true : entry.key.startsWith(ALLOWED_PREFIX)
  );

  if (entries.length === 0) {
    throw new Error(
      options.allowNonOnboarding
        ? "No variables found in input file."
        : "No ONBOARDING_* variables found in input file."
    );
  }

  const flags = buildGlobalFlags(options);
  ensureVercelAvailable(flags);

  const results = [];
  for (const environment of options.envs) {
    for (const entry of entries) {
      const outcome = syncKeyForEnv(entry, environment, flags, options.dryRun);
      results.push(outcome);
      const marker = options.dryRun ? "DRY-RUN" : "OK";
      process.stdout.write(`${marker} ${environment} ${entry.key}\n`);
    }
  }

  process.stdout.write(
    `${options.dryRun ? "Planned" : "Applied"} ${results.length} variable updates.\n`
  );
}

try {
  main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
