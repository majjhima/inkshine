import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalGitDiffAdapter } from "../src/index.ts";

const execFileAsync = promisify(execFile);

async function git(cwd: string, ...args: string[]) {
  await execFileAsync("git", ["-c", "core.autocrlf=false", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Inkshine Test",
      GIT_AUTHOR_EMAIL: "test@inkshine.local",
      GIT_COMMITTER_NAME: "Inkshine Test",
      GIT_COMMITTER_EMAIL: "test@inkshine.local",
    },
  });
}

let tmpDir = "";

beforeEach(async () => {
  tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "inkshine-git-test-")));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("@inkshine/git-diff LocalGitDiffAdapter", () => {
  const adapter = new LocalGitDiffAdapter();

  it("reports non-git directories cleanly", async () => {
    expect(await adapter.isGitRepo(tmpDir)).toBe(false);
    const stats = await adapter.getWorkingTreeStats(tmpDir);
    expect(stats.ok).toBe(true);
    if (stats.ok) expect(stats.value).toEqual([]);
  });

  it("tracks modified, staged, untracked, deleted, and renamed files with line stats and diff pairs", async () => {
    await git(tmpDir, "init");
    await fs.writeFile(path.join(tmpDir, "README.md"), "line 1\nline 2\nline 3\n", "utf8");
    await fs.writeFile(path.join(tmpDir, "delete-me.txt"), "gone\n", "utf8");
    await fs.writeFile(path.join(tmpDir, "old-name.md"), "alpha\nbeta\n", "utf8");
    await git(tmpDir, "add", ".");
    await git(tmpDir, "commit", "-m", "init");

    expect(await adapter.isGitRepo(tmpDir)).toBe(true);

    // Modify tracked file
    await fs.writeFile(
      path.join(tmpDir, "README.md"),
      "line 1\nline 2 changed\nline 3\nline 4 added\n",
      "utf8",
    );
    // Stage a new file
    await fs.writeFile(path.join(tmpDir, "staged.ts"), "export const x = 1;\n", "utf8");
    await git(tmpDir, "add", "staged.ts");
    // Untracked file
    await fs.writeFile(path.join(tmpDir, "notes.md"), "a\nb\nc\n", "utf8");
    // Delete tracked file
    await fs.unlink(path.join(tmpDir, "delete-me.txt"));
    // Rename tracked file
    await git(tmpDir, "mv", "old-name.md", "new-name.md");

    const statsRes = await adapter.getWorkingTreeStats(tmpDir);
    expect(statsRes.ok).toBe(true);
    if (!statsRes.ok) return;

    const byPath = new Map(statsRes.value.map((s) => [s.filePath, s]));
    expect(byPath.get("README.md")).toMatchObject({
      status: "M",
      staged: false,
      added: 2,
      removed: 1,
    });
    expect(byPath.get("staged.ts")).toMatchObject({
      status: "A",
      staged: true,
      added: 1,
      removed: 0,
    });
    expect(byPath.get("notes.md")).toMatchObject({
      status: "?",
      staged: false,
      added: 3,
      removed: 0,
    });
    expect(byPath.get("delete-me.txt")).toMatchObject({
      status: "D",
      removed: 1,
    });
    expect(byPath.get("new-name.md")?.status).toBe("R");

    // Diff pair for modified file
    const modPair = await adapter.getFileDiffPair(tmpDir, "README.md");
    expect(modPair.ok).toBe(true);
    if (modPair.ok) {
      expect(modPair.value.original).toBe("line 1\nline 2\nline 3\n");
      expect(modPair.value.modified).toBe("line 1\nline 2 changed\nline 3\nline 4 added\n");
    }

    // Diff pair for untracked file has empty original
    const newPair = await adapter.getFileDiffPair(tmpDir, "notes.md");
    expect(newPair.ok && newPair.value.original).toBe("");
    expect(newPair.ok && newPair.value.modified).toBe("a\nb\nc\n");

    // Diff pair for deleted file has empty modified
    const delPair = await adapter.getFileDiffPair(tmpDir, "delete-me.txt");
    expect(delPair.ok && delPair.value.original).toBe("gone\n");
    expect(delPair.ok && delPair.value.modified).toBe("");

    // Diff pair for renamed file compares against original HEAD path
    const renPair = await adapter.getFileDiffPair(tmpDir, "new-name.md");
    expect(renPair.ok && renPair.value.original).toBe("alpha\nbeta\n");

    // Rejects path traversal outside workspace root
    const escapeRes = await adapter.getFileDiffPair(tmpDir, "../outside.txt");
    expect(escapeRes.ok).toBe(false);
    if (!escapeRes.ok) expect(escapeRes.error._tag).toBe("PathEscapeError");

    // Rejects symlink escaping outside git workspace in both fileDiffPair and line counting
    const outsideTarget = path.join(path.dirname(tmpDir), "outside-secret.txt");
    await fs.writeFile(outsideTarget, "secret-line-1\nsecret-line-2\n", "utf8");
    const outsideDir = path.join(path.dirname(tmpDir), "outside-secret-dir");
    let leakRel = "leak-link.txt";
    try {
      try {
        await fs.symlink(outsideTarget, path.join(tmpDir, leakRel));
      } catch (err) {
        if (process.platform !== "win32" || (err as NodeJS.ErrnoException).code !== "EPERM") {
          throw err;
        }
        await fs.mkdir(outsideDir, { recursive: true });
        await fs.writeFile(
          path.join(outsideDir, "secret.txt"),
          "secret-line-1\nsecret-line-2\n",
          "utf8",
        );
        await fs.symlink(outsideDir, path.join(tmpDir, "leak-dir"), "junction");
        leakRel = "leak-dir/secret.txt";
      }

      const symDiff = await adapter.getFileDiffPair(tmpDir, leakRel);
      expect(symDiff.ok).toBe(false);
      if (!symDiff.ok) expect(symDiff.error._tag).toBe("PathEscapeError");

      const symStats = await adapter.getWorkingTreeStats(tmpDir);
      expect(symStats.ok).toBe(true);
      if (symStats.ok) {
        const entry = symStats.value.find((s) => s.filePath === leakRel);
        expect(entry?.added ?? 0).toBe(0);
      }
    } finally {
      await fs.rm(outsideTarget, { force: true });
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });
});
