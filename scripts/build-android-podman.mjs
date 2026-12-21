#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveVersion } from "./resolve-version.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const androidDir = path.join(repoRoot, "android");
const resolvedVersion = resolveVersion({ repoRoot });

const args = new Set(process.argv.slice(2));
const isRelease = args.has("--release");
const skipTests = args.has("--no-test");
const skipSync = args.has("--no-sync");
const forceRebuild = args.has("--rebuild") || process.env.INKSHINE_ANDROID_REBUILD === "1";

const podmanCheck = spawnSync("podman", ["--version"], { stdio: "ignore" });
if (podmanCheck.status !== 0) {
  console.error("Podman is required for containerized Android APK builds (`pnpm android:build`).");
  process.exit(1);
}

if (!skipSync) {
  const syncRes = spawnSync(
    process.execPath,
    [path.join(repoRoot, "scripts", "sync-android-assets.mjs")],
    { cwd: repoRoot, stdio: "inherit" },
  );
  if (syncRes.status !== 0) {
    process.exit(syncRes.status ?? 1);
  }
}

const containerfilePath = path.join(androidDir, "Containerfile");
const wrapperPropsPath = path.join(androidDir, "gradle", "wrapper", "gradle-wrapper.properties");
const hasher = crypto.createHash("sha256");
for (const file of [containerfilePath, wrapperPropsPath]) {
  hasher.update(file);
  hasher.update("\0");
  hasher.update(fs.readFileSync(file));
}
const imageTag = `localhost/inkshine-android-builder:${hasher.digest("hex").slice(0, 12)}`;

const imageExists =
  !forceRebuild &&
  spawnSync("podman", ["image", "exists", imageTag], { stdio: "ignore" }).status === 0;

if (!imageExists) {
  console.error(`Building Android builder container ${imageTag}...`);
  const emptyContext = fs.mkdtempSync(path.join(os.tmpdir(), "inkshine-android-ctx-"));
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

const xdgCache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
const gradleCacheDir = path.join(xdgCache, "inkshine-android-gradle");
fs.mkdirSync(gradleCacheDir, { recursive: true });

const gradleTasks = [
  ...(skipTests ? [] : ["testDebugUnitTest"]),
  isRelease ? "assembleRelease" : "assembleDebug",
];

const podmanRunArgs = [
  "run",
  "--rm",
  "--init",
  "--userns=keep-id",
  "-v",
  `${androidDir}:/workspace/android:rw`,
  "-v",
  `${gradleCacheDir}:/gradle-home:rw`,
  "-w",
  "/workspace/android",
  "-e",
  "HOME=/gradle-home",
  "-e",
  "GRADLE_USER_HOME=/gradle-home",
  "-e",
  "ANDROID_HOME=/opt/android-sdk",
  "-e",
  "ANDROID_SDK_ROOT=/opt/android-sdk",
  "-e",
  "JAVA_TOOL_OPTIONS=-Djava.net.preferIPv4Stack=true",
];

const keystorePath = process.env.ANDROID_KEYSTORE_PATH;
if (isRelease && keystorePath && fs.existsSync(keystorePath)) {
  podmanRunArgs.push(
    "-v",
    `${path.resolve(keystorePath)}:/run/keystore.jks:ro`,
    "-e",
    "ANDROID_KEYSTORE_PATH=/run/keystore.jks",
  );
  for (const key of ["ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS", "ANDROID_KEY_PASSWORD"]) {
    if (process.env[key]) {
      podmanRunArgs.push("-e", key);
    }
  }
}

podmanRunArgs.push(
  imageTag,
  "gradle",
  "-p",
  "/workspace/android",
  "--no-daemon",
  `-PversionName=${resolvedVersion.version}`,
  `-PversionCode=${resolvedVersion.versionCode}`,
  ...gradleTasks,
);

const runRes = spawnSync("podman", podmanRunArgs, { stdio: "inherit" });
if (runRes.status !== 0) {
  process.exit(runRes.status ?? 1);
}

const apkCandidates = isRelease
  ? [
      path.join(androidDir, "app", "build", "outputs", "apk", "release", "app-release.apk"),
      path.join(
        androidDir,
        "app",
        "build",
        "outputs",
        "apk",
        "release",
        "app-release-unsigned.apk",
      ),
    ]
  : [path.join(androidDir, "app", "build", "outputs", "apk", "debug", "app-debug.apk")];

const builtApk = apkCandidates.find((p) => fs.existsSync(p));
if (!builtApk) {
  console.error("Gradle completed, but expected APK output was not found.");
  process.exit(1);
}

const sizeMb = (fs.statSync(builtApk).size / (1024 * 1024)).toFixed(2);
console.log(`\nBuilt APK: ${builtApk} (${sizeMb} MB)`);
if (!isRelease) {
  console.log(`Waydroid install: waydroid app install ${path.relative(repoRoot, builtApk)}`);
}
