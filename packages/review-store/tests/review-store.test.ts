import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CentralReviewStore } from "../src/index.ts";

let tmpDir = "";

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "inkshine-review-test-"));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("@inkshine/review-store", () => {
  it("persists comments centrally, resolves them, and exports structured Markdown prompts", async () => {
    const store = new CentralReviewStore({
      config: path.join(tmpDir, "cfg"),
      data: path.join(tmpDir, "data"),
      cache: path.join(tmpDir, "cache"),
    });
    const repo = path.join(tmpDir, "my-repo");

    const added = await store.addComment(repo, {
      filePath: "plans/plan.md",
      context: "file",
      startLine: 10,
      endLine: 12,
      excerpt: "Use SQLite for caching",
      body: "Keep v1 database-free",
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;

    const prompt = await store.exportPrompt(repo);
    expect(prompt.ok && prompt.value).toContain("### `plans/plan.md` (lines 10–12)");
    expect(prompt.ok && prompt.value).toContain("Keep v1 database-free");

    const exportedFile = await store.exportReviewFile(repo);
    expect(exportedFile.ok).toBe(true);
    if (exportedFile.ok) {
      expect(exportedFile.value.filePath.endsWith("latest-review.md")).toBe(true);
      const onDisk = await fs.readFile(exportedFile.value.filePath, "utf8");
      expect(onDisk).toContain("Keep v1 database-free");
    }

    const resolved = await store.setStatus(repo, added.value.id, "resolved");
    expect(resolved.ok && resolved.value.status).toBe("resolved");

    const afterResolve = await store.exportPrompt(repo);
    expect(afterResolve.ok && afterResolve.value).toBe("No open review comments.");
  });
});
