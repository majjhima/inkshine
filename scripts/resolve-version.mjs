import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultRepoRoot = path.resolve(__dirname, "..");

const DESCRIBE_RE = /^v(.+)-(\d+)-g([0-9a-f]+)(-dirty)?$/;

export function computeVersionCode(version) {
  const base = String(version).split("-")[0]?.split("+")[0] ?? "0.0.0";
  const [majRaw, minRaw, patRaw] = base.split(".");
  const maj = Number.parseInt(majRaw ?? "0", 10) || 0;
  const min = Number.parseInt(minRaw ?? "0", 10) || 0;
  const pat = Number.parseInt(patRaw ?? "0", 10) || 0;
  const code = maj * 10000 + min * 100 + pat;
  return code > 0 ? code : 1;
}

export function resolveVersionFromInputs({
  baseVersion,
  envVersion = null,
  gitDescribe = null,
  gitSha = null,
  gitCommitCount = null,
  gitDirty = false,
}) {
  const cleanBase = String(baseVersion || "0.0.0-dev").trim();
  const cleanEnv = typeof envVersion === "string" ? envVersion.trim() : "";

  if (cleanEnv) {
    return {
      version: cleanEnv,
      baseVersion: cleanBase,
      versionCode: computeVersionCode(cleanEnv),
      isDev: cleanEnv.includes("-dev."),
      tagVersion: null,
      commitsAhead: null,
      gitSha: null,
      dirty: cleanEnv.includes(".dirty"),
    };
  }

  const describeText = typeof gitDescribe === "string" ? gitDescribe.trim() : "";
  const match = DESCRIBE_RE.exec(describeText);
  if (match) {
    const tagVersion = match[1] ?? cleanBase;
    const commitsAhead = Number.parseInt(match[2] ?? "0", 10);
    const sha = match[3] ?? "";
    const dirty = Boolean(match[4]);
    const isExactCleanBaseTag =
      commitsAhead === 0 &&
      !dirty &&
      (tagVersion === cleanBase || tagVersion.startsWith(`${cleanBase}-`));

    if (isExactCleanBaseTag) {
      return {
        version: tagVersion,
        baseVersion: cleanBase,
        versionCode: computeVersionCode(tagVersion),
        isDev: false,
        tagVersion,
        commitsAhead: 0,
        gitSha: sha,
        dirty: false,
      };
    }

    const version = `${cleanBase}-dev.${commitsAhead}.g${sha}${dirty ? ".dirty" : ""}`;
    return {
      version,
      baseVersion: cleanBase,
      versionCode: computeVersionCode(cleanBase),
      isDev: true,
      tagVersion,
      commitsAhead,
      gitSha: sha,
      dirty,
    };
  }

  const cleanSha = typeof gitSha === "string" ? gitSha.trim() : "";
  if (cleanSha) {
    const commitsAhead =
      typeof gitCommitCount === "number" && Number.isFinite(gitCommitCount) ? gitCommitCount : 0;
    const dirty = Boolean(gitDirty);
    const version = `${cleanBase}-dev.${commitsAhead}.g${cleanSha}${dirty ? ".dirty" : ""}`;
    return {
      version,
      baseVersion: cleanBase,
      versionCode: computeVersionCode(cleanBase),
      isDev: true,
      tagVersion: null,
      commitsAhead,
      gitSha: cleanSha,
      dirty,
    };
  }

  return {
    version: cleanBase,
    baseVersion: cleanBase,
    versionCode: computeVersionCode(cleanBase),
    isDev: false,
    tagVersion: null,
    commitsAhead: null,
    gitSha: null,
    dirty: false,
  };
}

function runGit(repoRoot, args) {
  try {
    return execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export function resolveVersion(options = {}) {
  const repoRoot = options.repoRoot ? path.resolve(options.repoRoot) : defaultRepoRoot;
  const env = options.env ?? process.env;
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const baseVersion = typeof pkg.version === "string" ? pkg.version : "0.0.0-dev";
  const envVersion = env.INKSHINE_VERSION;

  if (typeof envVersion === "string" && envVersion.trim()) {
    return resolveVersionFromInputs({ baseVersion, envVersion });
  }

  const gitDescribe = runGit(repoRoot, [
    "describe",
    "--tags",
    "--long",
    "--match",
    "v*",
    "--dirty",
  ]);
  if (gitDescribe) {
    return resolveVersionFromInputs({ baseVersion, gitDescribe });
  }

  const gitSha = runGit(repoRoot, ["rev-parse", "--short", "HEAD"]);
  if (gitSha) {
    const countRaw = runGit(repoRoot, ["rev-list", "--count", "HEAD"]);
    const gitCommitCount = countRaw !== null ? Number.parseInt(countRaw, 10) : 0;
    const status = runGit(repoRoot, ["status", "--porcelain"]);
    const gitDirty = Boolean(status);
    return resolveVersionFromInputs({ baseVersion, gitSha, gitCommitCount, gitDirty });
  }

  return resolveVersionFromInputs({ baseVersion });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const info = resolveVersion();
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(info, null, 2));
  } else {
    console.log(info.version);
  }
}
