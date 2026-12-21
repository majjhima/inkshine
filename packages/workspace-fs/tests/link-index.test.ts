import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LinkIndex } from "../src/index.ts";

let root = "";
let index: LinkIndex;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "inkshine-links-test-")));
  index = new LinkIndex();
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const p = (rel: string) => path.join(root, rel);
let clock = Date.now() / 1000;
async function put(rel: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(p(rel)), { recursive: true });
  await fs.writeFile(p(rel), content);
  // Explicit, always-increasing mtime so a same-millisecond rewrite still counts as a change
  clock += 10;
  await fs.utimes(p(rel), clock, clock);
}
async function backlinks(rel: string) {
  const res = await index.backlinks(root, p(rel));
  if (!res.ok) throw new Error(JSON.stringify(res.error));
  return res.value.map((b) => ({ ...b, filePath: path.relative(root, b.filePath) }));
}

describe("LinkIndex", () => {
  it("finds backlinks with line and trimmed text, skipping self-links", async () => {
    await put("target.md", "# Target\n[[target]] self link\n");
    await put("a.md", "intro\n  see [[Target]] here  \nmore\n[[target]] again\n");
    await put("b.markdown", "[[target.md]]\n");
    await put("c.md", "[[other]]\n");
    expect(await backlinks("target.md")).toEqual([
      { filePath: "a.md", line: 2, text: "see [[Target]] here" },
      { filePath: "a.md", line: 4, text: "[[target]] again" },
      { filePath: "b.markdown", line: 1, text: "[[target.md]]" },
    ]);
  });

  it("handles alias, heading, embed and path-suffix forms, ignores code", async () => {
    await put("notes/deep/plan.md", "x");
    await put("other/plan.md", "y");
    await put("img/pic.png", "png");
    await put(
      "a.md",
      [
        "[[plan#Goals|the plan]]",
        "[[deep/plan]]",
        "[[other/plan]]",
        "```",
        "[[deep/plan]]",
        "```",
        "`[[deep/plan]]` inline",
        "![[pic.png]]",
      ].join("\n"),
    );
    // Bare "plan" resolves to the shortest path: other/plan.md
    expect((await backlinks("notes/deep/plan.md")).map((b) => b.line)).toEqual([2]);
    expect((await backlinks("other/plan.md")).map((b) => b.line)).toEqual([1, 3]);
    expect((await backlinks("img/pic.png")).map((b) => b.line)).toEqual([8]);
  });

  it("reflects adds, edits, renames and deletes on the next call", async () => {
    await put("target.md", "t");
    await put("a.md", "nothing yet");
    expect(await backlinks("target.md")).toEqual([]);

    await put("a.md", "now [[target]]");
    expect((await backlinks("target.md")).map((b) => b.filePath)).toEqual(["a.md"]);

    await put("a.md", "line\nmoved [[target]]");
    expect((await backlinks("target.md")).map((b) => b.line)).toEqual([2]);

    await put("b.md", "[[target]] and [[renamed]]");
    await fs.rename(p("target.md"), p("renamed.md"));
    expect(await backlinks("target.md")).toEqual([]);
    expect((await backlinks("renamed.md")).map((b) => b.filePath)).toEqual(["b.md"]);

    await fs.rm(p("b.md"));
    expect(await backlinks("renamed.md")).toEqual([]);
  });

  it("indexes 2,000 notes fast and re-checks unchanged notes faster", async () => {
    await Promise.all(
      Array.from({ length: 2000 }, (_, i) =>
        put(
          `dir${i % 20}/note${i}.md`,
          `# Note ${i}\n\nSee [[note${(i + 1) % 2000}]] and [[note0|home]].\n\n${"filler text ".repeat(50)}\n`,
        ),
      ),
    );
    let t = performance.now();
    const first = await backlinks("dir0/note0.md");
    const firstMs = performance.now() - t;
    t = performance.now();
    const second = await backlinks("dir0/note0.md");
    const secondMs = performance.now() - t;
    console.log(
      `link index 2,000 notes: first ${firstMs.toFixed(0)} ms, second ${secondMs.toFixed(0)} ms`,
    );
    const isWindowsOrCi = process.platform === "win32" || Boolean(process.env.CI);
    expect(first).toHaveLength(2000); // 1999 [[note0|home]] + note1999's [[note0]]
    expect(second).toEqual(first);
    expect(secondMs).toBeLessThan(firstMs);
    expect(firstMs).toBeLessThan(isWindowsOrCi ? 3000 : 1000);
    expect(secondMs).toBeLessThan(isWindowsOrCi ? 1000 : 300);
  }, 15_000);
});
