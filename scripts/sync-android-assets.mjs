#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const noBuild = process.argv.includes("--no-build");
if (!noBuild) {
  const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  execFileSync(pnpmCmd, ["--filter", "@inkshine/ui", "build"], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  execFileSync(pnpmCmd, ["--filter", "@inkshine/host-server", "build"], {
    cwd: repoRoot,
    stdio: "inherit",
  });
}

const uiDist = path.join(repoRoot, "packages", "ui", "dist");
const hostBundle = path.join(repoRoot, "packages", "host-server", "dist", "inkshine-host.cjs");

if (!fs.existsSync(path.join(uiDist, "index.html"))) {
  throw new Error(`Missing built UI bundle at ${uiDist}`);
}
if (!fs.existsSync(hostBundle)) {
  throw new Error(`Missing built host-server bundle at ${hostBundle}`);
}

const assetsRoot = path.join(repoRoot, "android", "app", "src", "main", "assets");
const wwwDest = path.join(assetsRoot, "www");
const hostDestDir = path.join(assetsRoot, "host");
const hostDest = path.join(hostDestDir, "inkshine-host.cjs");

fs.rmSync(wwwDest, { recursive: true, force: true });
fs.mkdirSync(wwwDest, { recursive: true });
fs.cpSync(uiDist, wwwDest, { recursive: true });

fs.mkdirSync(hostDestDir, { recursive: true });
fs.copyFileSync(hostBundle, hostDest);

if (!fs.existsSync(path.join(wwwDest, "index.html")) || !fs.existsSync(hostDest)) {
  throw new Error("Android asset sync verification failed");
}

console.log(`Synced Android assets:\n  www  -> ${wwwDest}\n  host -> ${hostDest}`);
