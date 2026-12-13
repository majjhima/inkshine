import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import {
  type AppError,
  type GitDiffAdapter,
  type GitDiffFileStat,
  type Result,
  err,
  ok,
} from "@inkshine/contracts";

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 16 * 1024 * 1024;
const MAX_UNTRACKED_COUNT_BYTES = 2 * 1024 * 1024;

async function runGit(
  cwd: string,
  args: readonly string[],
): Promise<{ ok: true; stdout: string } | { ok: false; code?: number | string; stderr: string }> {
  try {
    const safeArgs = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args];
    const { stdout } = await execFileAsync("git", safeArgs, {
      cwd,
      maxBuffer: MAX_BUFFER,
      encoding: "utf8",
    });
    return { ok: true, stdout };
  } catch (cause) {
    const e = cause as { code?: number | string; stderr?: string; message?: string };
    return { ok: false, code: e.code, stderr: e.stderr ?? e.message ?? String(cause) };
  }
}

function isWithinRoot(rootDir: string, absTarget: string): boolean {
  const rel = path.relative(rootDir, absTarget);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

async function confineGitPath(resolvedRoot: string, targetPath: string): Promise<string | null> {
  const candidate = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(resolvedRoot, targetPath);
  if (!isWithinRoot(resolvedRoot, candidate)) {
    return null;
  }

  try {
    const real = await fs.realpath(candidate);
    return isWithinRoot(resolvedRoot, real) ? real : null;
  } catch {
    // Missing leaf (e.g. deleted file): resolve the closest existing ancestor directory
    let parent = path.dirname(candidate);
    const tail: string[] = [path.basename(candidate)];
    while (true) {
      try {
        const realParent = await fs.realpath(parent);
        const effective = path.join(realParent, ...tail.reverse());
        return isWithinRoot(resolvedRoot, effective) ? effective : null;
      } catch {
        const nextParent = path.dirname(parent);
        if (nextParent === parent) return null;
        tail.push(path.basename(parent));
        parent = nextParent;
      }
    }
  }
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

function parseNumstatZ(stdout: string): Map<string, { added: number; removed: number }> {
  const map = new Map<string, { added: number; removed: number }>();
  const tokens = stdout.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    const parts = token.split("\t");
    if (parts.length < 3) continue;
    const added = parts[0] === "-" ? 0 : Number.parseInt(parts[0] ?? "0", 10) || 0;
    const removed = parts[1] === "-" ? 0 : Number.parseInt(parts[1] ?? "0", 10) || 0;
    let filePath = parts.slice(2).join("\t");
    // In `git diff --numstat -z`, renames emit `added\tremoved\t\0oldPath\0newPath\0`
    if (filePath === "" && i + 2 < tokens.length) {
      i += 2;
      filePath = tokens[i] ?? "";
    }
    if (!filePath) continue;
    const prev = map.get(filePath) ?? { added: 0, removed: 0 };
    map.set(filePath, { added: prev.added + added, removed: prev.removed + removed });
  }
  return map;
}

interface ParsedStatusEntry {
  readonly repoRelPath: string;
  readonly origRepoRelPath?: string;
  readonly status: GitDiffFileStat["status"];
  readonly staged: boolean;
}

function parsePorcelainZ(stdout: string): ParsedStatusEntry[] {
  const entries: ParsedStatusEntry[] = [];
  const tokens = stdout.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const x = token[0] ?? " ";
    const y = token[1] ?? " ";
    const repoRelPath = token.slice(3);
    if (!repoRelPath) continue;

    let origRepoRelPath: string | undefined;
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      origRepoRelPath = tokens[i + 1];
      i += 1;
    }

    let status: GitDiffFileStat["status"] = "M";
    if (x === "?" && y === "?") status = "?";
    else if (x === "R" || y === "R") status = "R";
    else if (x === "A" || y === "A") status = "A";
    else if (x === "D" || y === "D") status = "D";
    else status = "M";

    const staged = x !== " " && x !== "?";
    entries.push({ repoRelPath, origRepoRelPath, status, staged });
  }
  return entries;
}

async function countFileLines(absPath: string, resolvedRoot: string): Promise<number> {
  try {
    const confined = await confineGitPath(resolvedRoot, absPath);
    if (!confined) return 0;
    const st = await fs.stat(confined);
    if (!st.isFile() || st.size === 0 || st.size > MAX_UNTRACKED_COUNT_BYTES) return 0;
    const content = await fs.readFile(confined, "utf8");
    if (content.includes("\0")) return 0;
    const lines = content.split(/\r?\n/);
    return content.endsWith("\n") ? Math.max(0, lines.length - 1) : lines.length;
  } catch {
    return 0;
  }
}

export class LocalGitDiffAdapter implements GitDiffAdapter {
  private async resolveTopLevel(rootPath: string): Promise<string | null> {
    const res = await runGit(rootPath, ["rev-parse", "--show-toplevel"]);
    if (!res.ok) return null;
    const trimmed = res.stdout.trim();
    if (!trimmed) return null;
    return fs.realpath(trimmed).catch(() => path.resolve(trimmed));
  }

  async isGitRepo(rootPath: string): Promise<boolean> {
    const res = await runGit(rootPath, ["rev-parse", "--is-inside-work-tree"]);
    return res.ok && res.stdout.trim() === "true";
  }

  async getWorkingTreeStats(
    rootPath: string,
  ): Promise<Result<readonly GitDiffFileStat[], AppError>> {
    const topLevel = await this.resolveTopLevel(rootPath);
    if (!topLevel) return ok([]);

    const resolvedRoot = await fs.realpath(rootPath).catch(() => path.resolve(rootPath));
    const [statusRes, unstagedRes, stagedRes] = await Promise.all([
      runGit(resolvedRoot, ["status", "--porcelain=v1", "-z", "-uall", "--", "."]),
      runGit(resolvedRoot, [
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--numstat",
        "-z",
        "--",
        ".",
      ]),
      runGit(resolvedRoot, [
        "diff",
        "--cached",
        "--no-ext-diff",
        "--no-textconv",
        "--numstat",
        "-z",
        "--",
        ".",
      ]),
    ]);

    if (!statusRes.ok) {
      return err({ _tag: "IoError", path: rootPath, cause: statusRes.stderr });
    }

    const unstagedStats = unstagedRes.ok ? parseNumstatZ(unstagedRes.stdout) : new Map();
    const stagedStats = stagedRes.ok ? parseNumstatZ(stagedRes.stdout) : new Map();
    const entries = parsePorcelainZ(statusRes.stdout);

    const results: GitDiffFileStat[] = [];
    for (const entry of entries) {
      const absPath = path.resolve(topLevel, entry.repoRelPath);
      if (!isWithinRoot(resolvedRoot, absPath)) continue;
      const relToRoot = path.relative(resolvedRoot, absPath);

      const u = unstagedStats.get(entry.repoRelPath);
      const s = stagedStats.get(entry.repoRelPath);
      let added = (u?.added ?? 0) + (s?.added ?? 0);
      const removed = (u?.removed ?? 0) + (s?.removed ?? 0);

      if (entry.status === "?" && added === 0) {
        added = await countFileLines(absPath, resolvedRoot);
      }

      results.push({
        filePath: toPosix(relToRoot),
        status: entry.status,
        staged: entry.staged,
        added,
        removed,
      });
    }

    results.sort((a, b) => a.filePath.localeCompare(b.filePath));
    return ok(results);
  }

  async getFileDiffPair(
    rootPath: string,
    filePath: string,
  ): Promise<Result<{ readonly original: string; readonly modified: string }, AppError>> {
    const topLevel = await this.resolveTopLevel(rootPath);
    if (!topLevel) {
      return err({ _tag: "UnsupportedError", message: "Folder is not a git repository" });
    }

    const resolvedRoot = await fs.realpath(rootPath).catch(() => path.resolve(rootPath));
    const lexicalTarget = path.isAbsolute(filePath)
      ? path.resolve(filePath)
      : path.resolve(resolvedRoot, filePath);
    const confinedTarget = await confineGitPath(resolvedRoot, filePath);
    if (!confinedTarget || !isWithinRoot(topLevel, confinedTarget)) {
      return err({ _tag: "PathEscapeError", path: filePath, root: rootPath });
    }

    const repoRel = toPosix(path.relative(topLevel, lexicalTarget));
    let original = "";
    const headShow = await runGit(topLevel, ["show", `HEAD:${repoRel}`]);
    if (headShow.ok) {
      original = headShow.stdout;
    } else {
      // Check if renamed in index (without pathspec so git's rename detector sees both paths)
      const statusCheck = await runGit(topLevel, ["status", "--porcelain=v1", "-z"]);
      if (statusCheck.ok) {
        const parsed = parsePorcelainZ(statusCheck.stdout);
        const origRel = parsed.find((entry) => entry.repoRelPath === repoRel)?.origRepoRelPath;
        if (origRel) {
          const origShow = await runGit(topLevel, ["show", `HEAD:${origRel}`]);
          if (origShow.ok) original = origShow.stdout;
        }
      }
    }

    let modified = "";
    try {
      modified = await fs.readFile(confinedTarget, "utf8");
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException)?.code !== "ENOENT") {
        return err({ _tag: "IoError", path: confinedTarget, cause: String(cause) });
      }
    }

    if (original.includes("\0") || modified.includes("\0")) {
      return err({ _tag: "UnsupportedError", message: "Binary diff is not supported" });
    }

    return ok({ original, modified });
  }
}

export function createLocalGitDiffAdapter(): GitDiffAdapter {
  return new LocalGitDiffAdapter();
}

/**
 * Legacy placeholder kept for callers/tests that explicitly construct an unsupported adapter.
 */
export function createStubGitDiffAdapter(): GitDiffAdapter {
  return {
    async isGitRepo() {
      return false;
    },
    async getWorkingTreeStats() {
      return err({ _tag: "UnsupportedError", message: "Git diff adapter unavailable" });
    },
    async getFileDiffPair() {
      return err({ _tag: "UnsupportedError", message: "Git diff adapter unavailable" });
    },
  };
}
