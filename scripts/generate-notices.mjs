#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function collectDirectProdDeps() {
  const pkgsDir = path.join(repoRoot, "packages");
  const names = new Set();
  for (const entry of fs.readdirSync(pkgsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgPath = path.join(pkgsDir, entry.name, "package.json");
    if (!fs.existsSync(pkgPath)) continue;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      if (!dep.startsWith("@inkshine/")) names.add(dep);
    }
  }
  return [...names].sort();
}

function findPackageJson(depName) {
  const candidates = [
    path.join(repoRoot, "node_modules", depName, "package.json"),
    ...fs
      .readdirSync(path.join(repoRoot, "packages"))
      .map((p) => path.join(repoRoot, "packages", p, "node_modules", depName, "package.json")),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  }
  return null;
}

function normalizeRepoUrl(raw) {
  if (!raw) return "";
  let url = raw
    .trim()
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^ssh:\/\/git@github\.com\//, "https://github.com/")
    .replace(/\.git$/, "");
  if (/^github:[^/]+\/[^/]+$/i.test(url)) {
    url = `https://github.com/${url.slice(7)}`;
  } else if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(url)) {
    url = `https://github.com/${url}`;
  }
  return url;
}

const deps = collectDirectProdDeps();
const rows = deps.map((name) => {
  const meta = findPackageJson(name);
  const version = meta?.version ?? "unknown";
  const license =
    typeof meta?.license === "string" ? meta.license : (meta?.license?.type ?? "See package");
  const repo =
    typeof meta?.repository === "string"
      ? meta.repository
      : (meta?.repository?.url ?? meta?.homepage ?? "");
  const cleanUrl = normalizeRepoUrl(repo);
  return `| \`${name}\` | ${version} | ${license} | ${cleanUrl ? `[Link](${cleanUrl})` : "—"} |`;
});

const out = [
  "# Third-Party Notices",
  "",
  "Inkshine is licensed under the [MIT License](LICENSE). It bundles or depends on the following direct open-source packages (generated via `pnpm notices`):",
  "",
  "| Package | Version | License | Source |",
  "| :--- | :--- | :--- | :--- |",
  ...rows,
  "",
].join("\n");

fs.writeFileSync(path.join(repoRoot, "THIRD_PARTY_NOTICES.md"), out, "utf8");
console.log(`Wrote THIRD_PARTY_NOTICES.md (${rows.length} packages)`);
