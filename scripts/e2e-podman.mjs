#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const requiredBuilds = [
  path.join(repoRoot, "packages", "shell", "dist", "main.cjs"),
  path.join(repoRoot, "packages", "ui", "dist", "index.html"),
];

for (const artifact of requiredBuilds) {
  if (!fs.existsSync(artifact)) {
    console.error('Missing build artifacts. Run "pnpm build" first.');
    process.exit(1);
  }
}

const podmanCheck = spawnSync("podman", ["--version"], { stdio: "ignore" });
if (podmanCheck.status !== 0) {
  console.error("Podman is required for containerized E2E tests (`pnpm test:e2e:container`).");
  process.exit(1);
}

const containerfilePath = path.join(repoRoot, "tests", "container", "Containerfile.e2e");
const packagingDir = path.join(repoRoot, "packaging");
const hashInputs = [
  containerfilePath,
  path.join(packagingDir, "package.json"),
  path.join(packagingDir, "pnpm-workspace.yaml"),
  path.join(packagingDir, "pnpm-lock.yaml"),
];

const hasher = crypto.createHash("sha256");
for (const file of hashInputs) {
  hasher.update(file);
  hasher.update("\0");
  hasher.update(fs.readFileSync(file));
}
const imageTag = `localhost/inkshine-e2e:${hasher.digest("hex").slice(0, 12)}`;

const forceRebuild = process.env.INKSHINE_E2E_REBUILD === "1";
const imageExists =
  !forceRebuild &&
  spawnSync("podman", ["image", "exists", imageTag], { stdio: "ignore" }).status === 0;

if (!imageExists) {
  console.error(`Building headless E2E container ${imageTag}...`);
  const buildRes = spawnSync(
    "podman",
    ["build", "-f", containerfilePath, "-t", imageTag, packagingDir],
    { stdio: "inherit" },
  );
  if (buildRes.status !== 0) {
    process.exit(buildRes.status ?? 1);
  }
}

const runArgs = [
  "run",
  "--rm",
  "--init",
  "--read-only",
  "--network=none",
  "--shm-size=512m",
  "--userns=keep-id",
  "--tmpfs",
  "/tmp:rw,exec,mode=1777,size=512m",
  "--tmpfs",
  "/run:rw,mode=1777,size=64m",
  "-v",
  `${repoRoot}:/workspace:ro`,
  "-w",
  "/workspace",
  "-e",
  "HOME=/tmp",
  "-e",
  "XDG_CACHE_HOME=/tmp/xdg-cache",
  "-e",
  "WAYLAND_DISPLAY=",
  "-e",
  "ELECTRON_OZONE_PLATFORM_HINT=x11",
  "-e",
  "INKSHINE_E2E_NO_SANDBOX=1",
  "-e",
  "INKSHINE_E2E_DISABLE_GPU=1",
  "-e",
  "INKSHINE_ELECTRON_BIN=/opt/inkshine-e2e/node_modules/electron/dist/electron",
  imageTag,
  "xvfb-run",
  "--auto-servernum",
  "--server-args=-screen 0 1280x900x24",
  "node",
  "tests/e2e-electron.mjs",
];

const runRes = spawnSync("podman", runArgs, { stdio: "inherit" });
process.exit(runRes.status ?? 1);
