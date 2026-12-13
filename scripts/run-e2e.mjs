#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function runScript(relPath) {
  const res = spawnSync(process.execPath, [path.join(repoRoot, relPath)], {
    stdio: "inherit",
    env: process.env,
  });
  process.exit(res.status ?? 1);
}

const useHostDirectly =
  process.env.INKSHINE_E2E_HOST === "1" ||
  process.env.CI === "true" ||
  process.platform !== "linux";

if (useHostDirectly) {
  runScript("tests/e2e-electron.mjs");
}

const hasPodman = spawnSync("podman", ["--version"], { stdio: "ignore" }).status === 0;
if (hasPodman) {
  runScript("scripts/e2e-podman.mjs");
}

console.error("podman not found; falling back to host display for Electron E2E");
runScript("tests/e2e-electron.mjs");
