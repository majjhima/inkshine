#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveVersion } from "./resolve-version.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const shellDistDir = path.join(repoRoot, "packages", "shell", "dist");
const shellAssetsDir = path.join(repoRoot, "packages", "shell", "assets");
const uiDistDir = path.join(repoRoot, "packages", "ui", "dist");
const hostServerBundle = path.join(
  repoRoot,
  "packages",
  "host-server",
  "dist",
  "inkshine-host.cjs",
);
const stageDir = path.join(repoRoot, "dist", "desktop-app");

const requiredFiles = [
  path.join(shellDistDir, "main.cjs"),
  path.join(shellDistDir, "preload.cjs"),
  path.join(uiDistDir, "index.html"),
  hostServerBundle,
];

for (const file of requiredFiles) {
  if (!fs.existsSync(file)) {
    console.error(
      `Missing build artifact: ${path.relative(repoRoot, file)}. Run "pnpm build" first.`,
    );
    process.exit(1);
  }
}

const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
const resolvedVersion = resolveVersion({ repoRoot });
const appVersion = resolvedVersion.version;

fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(path.join(stageDir, "shell", "dist"), { recursive: true });
fs.mkdirSync(path.join(stageDir, "shell", "assets"), { recursive: true });
fs.mkdirSync(path.join(stageDir, "ui"), { recursive: true });
fs.mkdirSync(path.join(stageDir, "host"), { recursive: true });

for (const file of ["main.cjs", "preload.cjs"]) {
  fs.copyFileSync(path.join(shellDistDir, file), path.join(stageDir, "shell", "dist", file));
}

const stagedHostBundle = path.join(stageDir, "host", "inkshine-host.cjs");
fs.copyFileSync(hostServerBundle, stagedHostBundle);
fs.chmodSync(stagedHostBundle, 0o755);

for (const asset of ["inkshine.png", "inkshine.svg", "inkshine.desktop"]) {
  const src = path.join(shellAssetsDir, asset);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(stageDir, "shell", "assets", asset));
  }
}

fs.cpSync(uiDistDir, path.join(stageDir, "ui", "dist"), { recursive: true });

const stagedPkg = {
  name: rootPkg.name,
  version: appVersion,
  description: rootPkg.description,
  license: rootPkg.license,
  author: {
    name: "Matthew S. Moore",
    email: "majjhima@makaioshine.com",
  },
  homepage: "https://github.com/majjhima/inkshine",
  main: "shell/dist/main.cjs",
};

fs.writeFileSync(
  path.join(stageDir, "package.json"),
  `${JSON.stringify(stagedPkg, null, 2)}\n`,
  "utf8",
);

console.log(`Staged desktop app in ${path.relative(repoRoot, stageDir)} (v${appVersion})`);
