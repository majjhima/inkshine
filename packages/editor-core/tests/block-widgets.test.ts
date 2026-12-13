import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import {
  blockPreviewExtensions,
  blockWidgetsField,
  createManagedEditorState,
  readingModeFacet,
  rescanEffect,
  setVisibleWindowEffect,
  textOf,
} from "../src/index.ts";

function makeState(doc: string, anchor = doc.length, reading = false) {
  return EditorState.create({
    doc,
    selection: { anchor },
    extensions: [
      markdown({ base: markdownLanguage }),
      readingModeFacet.of(reading),
      blockPreviewExtensions(),
    ],
  });
}

/** Lists block widgets as "Kind@from-to". */
function widgets(state: EditorState): string[] {
  const out: string[] = [];
  state.field(blockWidgetsField).decorations.between(0, state.doc.length, (from, to, deco) => {
    out.push(`${deco.spec.widget?.constructor.name.replace("Widget", "")}@${from}-${to}`);
  });
  return out;
}

const FM = "---\ntitle: T\n---\n"; // block spans 0..16
const MERMAID = "```mermaid\ngraph TD; A-->B\n```\n";
const IMAGE = "![cat](cat.png)\n";

describe("block widgets: reveal on focus", () => {
  const doc = `${FM}\n${MERMAID}\n${IMAGE}\nend`;
  const mmFrom = doc.indexOf("```mermaid");
  const imgFrom = doc.indexOf("![cat]");

  it("renders frontmatter, mermaid and image widgets when the cursor is elsewhere", () => {
    expect(widgets(makeState(doc))).toEqual([
      "Frontmatter@0-16",
      `MermaidPreview@${mmFrom}-${mmFrom + MERMAID.length - 1}`,
      `ImagePreview@${imgFrom}-${imgFrom + IMAGE.length - 1}`,
    ]);
  });

  it.each([
    ["frontmatter", 5, "Frontmatter"],
    ["mermaid", mmFrom + 12, "MermaidPreview"],
    ["image", imgFrom + 3, "ImagePreview"],
  ])("shows raw %s when the selection enters it", (_name, anchor, kind) => {
    const kinds = widgets(makeState(doc, anchor)).map((w) => w.split("@")[0]);
    expect(kinds).not.toContain(kind);
    expect(kinds).toHaveLength(2);
  });

  it("re-renders when the selection leaves the block", () => {
    const inside = makeState(doc, 5);
    expect(widgets(inside)).toHaveLength(2);
    const out = inside.update({ selection: { anchor: doc.length } }).state;
    expect(widgets(out)).toHaveLength(3);
  });

  it("treats a cursor on the block boundary as inside", () => {
    expect(widgets(makeState(doc, 16))[0]).not.toMatch(/^Frontmatter/);
    expect(widgets(makeState(doc, 17))[0]).toMatch(/^Frontmatter/);
  });

  it("reading mode always renders, even with the cursor inside", () => {
    expect(widgets(makeState(doc, 5, true))).toHaveLength(3);
  });

  it("does not render images inside code fences or tables, nor empty mermaid fences", () => {
    const src = "```\n![a](a.png)\n```\n\n| x |\n|---|\n| ![b](b.png) |\n\n```mermaid\n```\n\nend";
    expect(widgets(makeState(src))).toEqual([]);
  });
});

describe("block widgets: visible window", () => {
  const FULL_SCAN = 262_144;
  const filler = (n: number) => `${"lorem ipsum dolor sit amet\n".repeat(Math.ceil(n / 27))}\n`;

  it("scans the whole document up to 256 KB", () => {
    const doc = `${filler(FULL_SCAN - 2_000)}${IMAGE}\nend`;
    expect(doc.length).toBeLessThanOrEqual(FULL_SCAN);
    expect(widgets(makeState(doc))).toHaveLength(1);
  });

  it("above 256 KB only scans the initial 16 KB window", () => {
    const near = `${filler(10_000)}${IMAGE}\n`;
    const doc = `${near}${filler(100_000)}${IMAGE}\n${filler(FULL_SCAN)}end`;
    expect(doc.length).toBeGreaterThan(FULL_SCAN);
    expect(widgets(makeState(doc))).toEqual([
      `ImagePreview@${near.length - IMAGE.length - 1}-${near.length - 2}`,
    ]);
  });

  it("renders a block that crosses the window edge in full", () => {
    const pre = `${"x".repeat(15_989)}\n\n`; // image line starts at 15_991, window ends at 16_000
    const doc = `${pre}${IMAGE}\n${filler(FULL_SCAN)}end`;
    expect(widgets(makeState(doc))).toEqual([`ImagePreview@15991-${15991 + IMAGE.length - 1}`]);
  });

  it("keeps blocks seen before a doc grows past 256 KB, and full-scans again when it shrinks", () => {
    const small = `${filler(100_000)}${IMAGE}\nend`;
    let state = makeState(small);
    expect(widgets(state)).toHaveLength(1);

    state = state.update({ changes: { from: state.doc.length, insert: filler(FULL_SCAN) } }).state;
    expect(state.doc.length).toBeGreaterThan(FULL_SCAN);
    expect(widgets(state)).toHaveLength(1);

    const big = makeState(`${filler(FULL_SCAN)}${IMAGE}\nend`);
    expect(widgets(big)).toHaveLength(0);
    const shrunk = big.update({ changes: { from: 0, to: 20_000 } }).state;
    expect(widgets(shrunk)).toHaveLength(1);
  });
});

describe("document bytes are never changed by decorations", () => {
  const rich = [
    "---",
    "title: Rich",
    "---",
    "# Heading *em* **strong** ~~del~~ ==hi== [[wiki]] [link](http://x)",
    "See [[wiki|alias]], ![[missing#h]] and `[[code]]`.",
    "",
    "> quote",
    "",
    "- [ ] task",
    "- [x] done",
    "",
    "| a | b \\| c |",
    "|:--|--:|",
    "| 😀 | `x` |",
    "",
    "```ts",
    "const a = 1;",
    "```",
    "",
    "```mermaid",
    "graph TD; A-->B",
    "```",
    "",
    '![img](<my pic.png> "t")',
    "",
    "---",
    "end",
  ].join("\n");

  it.each(["wysiwyg", "raw", "reading"] as const)(
    "%s mode: doc is identical for every cursor position",
    async (mode) => {
      const { state } = await createManagedEditorState({
        filePath: "note.md",
        doc: rich,
        mode,
        vimEnabled: mode === "raw",
        themeMode: "light",
        wikilinks: { isResolved: (t) => t === "wiki", open: () => {}, names: () => [] },
      });
      expect(state.doc.toString()).toBe(rich);
      for (let pos = 0; pos <= rich.length; pos += 1) {
        const next = state.update({ selection: { anchor: pos } }).state;
        expect(next.doc.toString()).toBe(rich);
      }
    },
  );

  it("non-markdown files are untouched", async () => {
    const src = "const x = 1;\n";
    const { state } = await createManagedEditorState({
      filePath: "a.txt",
      doc: src,
      mode: "wysiwyg",
      vimEnabled: false,
      themeMode: "dark",
    });
    expect(state.doc.toString()).toBe(src);
  });

  it("preserves CRLF line endings, including pasted LF text", async () => {
    const src = "# Title\r\n\r\nbody\r\n";
    const { state } = await createManagedEditorState({
      filePath: "win.md",
      doc: src,
      mode: "wysiwyg",
      vimEnabled: false,
      themeMode: "dark",
    });
    expect(state.sliceDoc()).toBe(src);
    expect(state.doc.lines).toBe(4);
    const paste = state
      .facet(EditorView.clipboardInputFilter)
      .reduce((t, f) => f(t, state), "more\nlines");
    const edited = state.update({ changes: { from: state.doc.length, insert: paste } }).state;
    expect(edited.sliceDoc()).toBe(`${src}more\r\nlines`);
    expect(edited.doc.lines).toBe(5);
  });

  it("a mostly-LF file with a stray CRLF keeps normal lines", async () => {
    const { state } = await createManagedEditorState({
      filePath: "mixed.md",
      doc: "a\nb\nc\r\nd\n",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
    });
    expect(state.doc.lines).toBe(5);
    expect(state.lineBreak).toBe("\n");
  });

  it("clamps a CRLF cursor offset to the editor's length, not the string's", async () => {
    const src = "a\r\nb\r\n"; // 6 chars as a string, 4 in the editor
    const { state } = await createManagedEditorState({
      filePath: "win.md",
      doc: src,
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
      initialCursorOffset: src.length,
    });
    expect(state.selection.main.head).toBe(4);
  });

  it("textOf matches the editor's split, so a clean CRLF tab is not dirty", async () => {
    const src = "a\r\nb\r\n";
    const { state } = await createManagedEditorState({
      filePath: "win.md",
      doc: src,
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
    });
    expect(textOf(src).eq(state.doc)).toBe(true);
    expect(textOf("a\nb\n").toString()).toBe("a\nb\n");
  });
});

describe("block widgets: big window defers the full scan while typing", () => {
  // 300 KB of filler, then an image: over the 256 KB threshold once the window covers it all.
  const filler = "para\n\n".repeat(50_000);
  const doc = `${filler}${IMAGE}\nend`;
  const imgFrom = doc.indexOf("![cat]");
  const wide = () =>
    makeState(doc, 0).update({
      effects: setVisibleWindowEffect.of({ from: 0, to: doc.length }),
    }).state;

  it("shifts known widgets on an edit, then a rescan finds them fresh", () => {
    const state = wide();
    expect(widgets(state)).toEqual([`ImagePreview@${imgFrom}-${imgFrom + 15}`]);
    const typed = state.update({ changes: { from: 0, insert: "xy" } }).state;
    expect(typed.field(blockWidgetsField).stale).toBe(true);
    expect(widgets(typed)).toEqual([`ImagePreview@${imgFrom + 2}-${imgFrom + 17}`]);
    const rescanned = typed.update({ effects: rescanEffect.of(null) }).state;
    expect(rescanned.field(blockWidgetsField).stale).toBe(false);
    expect(widgets(rescanned)).toEqual([`ImagePreview@${imgFrom + 2}-${imgFrom + 17}`]);
  });

  it("drops a widget the edit touched until the rescan", () => {
    const typed = wide().update({ changes: { from: imgFrom + 2, insert: "z" } }).state;
    expect(widgets(typed)).toEqual([]);
  });

  it("cursor moves only refold, without rescanning", () => {
    const state = wide();
    const moved = state.update({ selection: { anchor: imgFrom + 1 } }).state;
    expect(widgets(moved)).toEqual([]);
    expect(moved.field(blockWidgetsField).candidates).toBe(
      state.field(blockWidgetsField).candidates,
    );
  });
});
