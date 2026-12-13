import { EditorState, Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { detectFrontmatterRange } from "../src/index.ts";

const detect = (src: string) => detectFrontmatterRange(EditorState.create({ doc: src }).doc);

describe("detectFrontmatterRange", () => {
  it("detects a valid block and reports range, keys and quoted title", () => {
    const src = "---\ntitle: 'Hello'\ntags: [a]\n---\n# Body";
    const fm = detect(src);
    expect(fm).toEqual({ from: 0, to: 32, lineCount: 4, keys: ["title", "tags"], title: "Hello" });
    expect(src.slice(0, fm?.to)).toBe("---\ntitle: 'Hello'\ntags: [a]\n---");
  });

  it("accepts `...` as the closing fence", () => {
    expect(detect("---\na: 1\n...\nbody")?.lineCount).toBe(3);
  });

  it("returns null when unclosed or not at the very start", () => {
    expect(detect("---\ntitle: x\nbody")).toBeNull();
    expect(detect("\n---\ntitle: x\n---\n")).toBeNull();
    expect(detect(" ---\ntitle: x\n---\n")).toBeNull();
    expect(detect("# H\n---\ntitle: x\n---\n")).toBeNull();
  });

  it("detects an empty block followed by content", () => {
    expect(detect("---\n---\nbody")).toMatchObject({ from: 0, to: 7, keys: [] });
  });

  // BUG: `doc.lines < 3` short-circuits, so a file that is only an empty frontmatter
  // block with no trailing newline ("---\n---") is not detected, while "---\n---\n" is.
  it.fails("detects an empty block with no trailing newline", () => {
    expect(detect("---\n---")).not.toBeNull();
  });

  it("handles CRLF documents (normalized by EditorState) and raw CR-terminated lines", () => {
    expect(detect("---\r\ntitle: Win\r\n---\r\nbody")).toMatchObject({
      title: "Win",
      lineCount: 3,
    });
    expect(detectFrontmatterRange(Text.of(["---\r", "title: Win\r", "---\r", "x"]))).toMatchObject({
      title: "Win",
      keys: ["title"],
    });
  });

  it("gives up past the 16 KB scan limit", () => {
    const body = "k: v\n".repeat(4000);
    expect(detect(`---\n${body}---\n`)).toBeNull();
  });
});
