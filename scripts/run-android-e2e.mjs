#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const cliArgs = process.argv.slice(2);

function runScript(relPath) {
  const res = spawnSync(process.execPath, [path.join(repoRoot, relPath), ...cliArgs], {
    stdio: "inherit",
    env: process.env,
  });
  process.exit(res.status ?? 1);
}

const explicitSerialIdx = cliArgs.indexOf("--serial");
const hasExplicitSerial =
  Boolean(process.env.ANDROID_SERIAL) ||
  (explicitSerialIdx >= 0 && Boolean(cliArgs[explicitSerialIdx + 1]));

if (
  process.env.INKSHINE_ANDROID_E2E_HOST === "1" ||
  hasExplicitSerial ||
  process.platform !== "linux"
) {
  runScript("tests/e2e-android-waydroid.mjs");
}

const hasPodman = spawnSync("podman", ["--version"], { stdio: "ignore" }).status === 0;
let hasKvm = false;
try {
  fs.accessSync("/dev/kvm", fs.constants.R_OK | fs.constants.W_OK);
  hasKvm = true;
} catch {
  hasKvm = false;
}

if (hasPodman && hasKvm) {
  runScript("scripts/e2e-android-podman.mjs");
}

console.error("Podman with /dev/kvm not available; falling back to host ADB / Waydroid E2E.");
runScript("tests/e2e-android-waydroid.mjs");
