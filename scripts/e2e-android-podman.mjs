#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const debugApkPath = path.join(
  repoRoot,
  "android",
  "app",
  "build",
  "outputs",
  "apk",
  "debug",
  "app-debug.apk",
);
const hostBundlePath = path.join(repoRoot, "packages", "host-server", "dist", "inkshine-host.cjs");

if (!fs.existsSync(debugApkPath) || !fs.existsSync(hostBundlePath)) {
  console.error('Missing build artifacts. Run "pnpm android:build" first.');
  process.exit(1);
}

const podmanCheck = spawnSync("podman", ["--version"], { stdio: "ignore" });
if (podmanCheck.status !== 0) {
  console.error(
    "Podman is required for containerized Android E2E (`pnpm test:e2e:android:container`).",
  );
  process.exit(1);
}

try {
  fs.accessSync("/dev/kvm", fs.constants.R_OK | fs.constants.W_OK);
} catch {
  console.error(
    "/dev/kvm is required and must be read/write accessible for headless Android Emulator E2E.",
  );
  process.exit(1);
}

const containerfilePath = path.join(repoRoot, "tests", "container", "Containerfile.android-e2e");
const hasher = crypto.createHash("sha256");
hasher.update(fs.readFileSync(containerfilePath));
const imageTag = `localhost/inkshine-android-e2e:${hasher.digest("hex").slice(0, 12)}`;

const forceRebuild = process.env.INKSHINE_ANDROID_E2E_REBUILD === "1";
const imageExists =
  !forceRebuild &&
  spawnSync("podman", ["image", "exists", imageTag], { stdio: "ignore" }).status === 0;

if (!imageExists) {
  console.error(`Building headless Android E2E container ${imageTag}...`);
  const emptyContext = fs.mkdtempSync(path.join(os.tmpdir(), "inkshine-android-e2e-ctx-"));
  try {
    const buildRes = spawnSync(
      "podman",
      ["build", "-f", containerfilePath, "-t", imageTag, emptyContext],
      { stdio: "inherit" },
    );
    if (buildRes.status !== 0) {
      process.exit(buildRes.status ?? 1);
    }
  } finally {
    fs.rmSync(emptyContext, { recursive: true, force: true });
  }
}

const rawArgs = process.argv.slice(2);
const extraMounts = [];
const forwardedArgs = [];
for (let i = 0; i < rawArgs.length; i += 1) {
  const arg = rawArgs[i];
  if (arg === "--screenshot" && rawArgs[i + 1]) {
    const hostShot = path.resolve(rawArgs[i + 1]);
    fs.mkdirSync(path.dirname(hostShot), { recursive: true });
    extraMounts.push("-v", `${path.dirname(hostShot)}:/out:rw`);
    forwardedArgs.push("--screenshot", `/out/${path.basename(hostShot)}`);
    i += 1;
  } else {
    forwardedArgs.push(arg);
  }
}

const runArgs = [
  "run",
  "--rm",
  "--init",
  "--network=none",
  "--device",
  "/dev/kvm",
  "--shm-size=1g",
  "-v",
  `${repoRoot}:/workspace:ro`,
  ...extraMounts,
  "-w",
  "/workspace",
  imageTag,
  "node",
  "/workspace/tests/container/android-e2e-entrypoint.mjs",
  ...forwardedArgs,
];

const res = spawnSync("podman", runArgs, { stdio: "inherit" });
process.exit(res.status ?? 1);
