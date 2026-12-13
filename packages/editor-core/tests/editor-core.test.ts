import { undo } from "@codemirror/commands";
import { Text, Transaction, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  buildExternalReloadTransaction,
  computeTableGridTemplate,
  createManagedEditorState,
  detectFrontmatterRange,
  editorIndentTab,
  editorRedo,
  editorUndo,
  extractMarkdownLinkHref,
  findBareUrls,
  insertLinePrefix,
  insertOrWrapSelection,
  isMarkdownFile,
  mapRenderedCellOffsetToRaw,
  parseMarkdownTable,
  parseStandaloneImageLine,
  splitTableRowWithOffsets,
} from "../src/index.ts";

describe("@inkshine/editor-core parsers", () => {
  it("identifies markdown files accurately", () => {
    expect(isMarkdownFile("notes/plan.md")).toBe(true);
    expect(isMarkdownFile("README.MARKDOWN")).toBe(true);
    expect(isMarkdownFile("src/main.ts")).toBe(false);
  });

  it("parses frontmatter, aligned tables, and images with spaces losslessly", () => {
    const doc = Text.of(["---", "title: Inkshine", "status: active", "---", "", "# Hi"]);
    const fm = detectFrontmatterRange(doc);
    expect(fm?.title).toBe("Inkshine");
    expect(fm?.keys).toEqual(["title", "status"]);

    const table = parseMarkdownTable("| A | B |\n| :--- | ---: |\n| 1 | `x \\| y` |");
    expect(table?.alignments).toEqual(["left", "right"]);
    expect(table?.rows[0]).toEqual(["1", "`x | y`"]);

    expect(parseStandaloneImageLine("![fig](<my diagram.png>)")?.src).toBe("my diagram.png");
    expect(parseStandaloneImageLine('![fig](my diagram.png "cap")')).toEqual({
      alt: "fig",
      src: "my diagram.png",
      title: "cap",
    });
  });

  it("computes deterministic CSS grid tracks for per-row tables", () => {
    const doc = Text.of([
      "| Short | Much Longer Column Content |",
      "| :--- | :--- |",
      "| a | Some descriptive prose inside cell |",
    ]);
    const template = computeTableGridTemplate(doc, 0, doc.length, 2);
    expect(template).toMatch(/^minmax\(64px, \d+fr\) minmax\(64px, \d+fr\)$/);
  });

  it("maps clicked offsets in rendered table cells back to exact raw Markdown offsets", () => {
    const line = "| alpha | **bold** tail |";
    const spans = splitTableRowWithOffsets(line);
    expect(spans).toHaveLength(2);
    expect(line.slice(spans[0]?.rawStart, spans[0]?.rawEnd)).toBe("alpha");
    expect(line.slice(spans[1]?.rawStart, spans[1]?.rawEnd)).toBe("**bold** tail");

    // Visual offset 2 inside "**bold** tail" is 'l' in "bold" -> raw offset 4
    expect(mapRenderedCellOffsetToRaw("**bold** tail", 2)).toBe(4);
    // Visual offset 6 inside "**bold** tail" is 'a' in "tail" -> raw offset 10
    expect(mapRenderedCellOffsetToRaw("**bold** tail", 6)).toBe(10);
  });

  it("extracts Markdown link hrefs and finds bare URLs without trailing punctuation", () => {
    expect(extractMarkdownLinkHref("[Inkshine](https://example.com/docs)")).toBe(
      "https://example.com/docs",
    );
    expect(
      extractMarkdownLinkHref(
        "[`@replit/codemirror-vim`](https://github.com/replit/codemirror-vim)",
      ),
    ).toBe("https://github.com/replit/codemirror-vim");
    expect(extractMarkdownLinkHref("[`arr[0]`](https://example.com/arr)")).toBe(
      "https://example.com/arr",
    );
    expect(extractMarkdownLinkHref('[Guide](<docs/my guide.md> "Title")')).toBe("docs/my guide.md");
    expect(findBareUrls("Visit https://codemirror.net/docs, or http://example.org.")).toEqual([
      { from: 6, to: 33, href: "https://codemirror.net/docs" },
      { from: 38, to: 56, href: "http://example.org" },
    ]);
  });
});

describe("@inkshine/editor-core buildExternalReloadTransaction", () => {
  it.each(["wysiwyg", "raw", "reading"] as const)(
    "updates doc in %s mode, clamps selection, and stays out of undo history",
    async (mode) => {
      const { state } = await createManagedEditorState({
        filePath: "note.md",
        doc: "# Title\n\nLong initial body text here.\n",
        mode,
        vimEnabled: false,
        themeMode: "dark",
        initialCursorOffset: 30,
      });
      const spec = buildExternalReloadTransaction(state, "Short\n");
      expect(spec).not.toBeNull();
      if (!spec) return;

      const tr = state.update(spec);
      expect(tr.annotation(Transaction.addToHistory)).toBe(false);
      expect(tr.annotation(Transaction.remote)).toBe(true);
      expect(tr.state.doc.toString()).toBe("Short\n");
      expect(tr.state.selection.main.head).toBe(6);

      // Pressing Ctrl+Z after an external reload must not undo disk changes
      let nextState = tr.state;
      const didUndo = undo({
        state: nextState,
        dispatch: (undoTr) => {
          nextState = undoTr.state;
        },
      });
      expect(didUndo).toBe(false);
      expect(nextState.doc.toString()).toBe("Short\n");
    },
  );

  it("preserves CRLF line endings when unchanged and returns null when line endings flip", async () => {
    const crlfDoc = "line one\r\nline two\r\n";
    const { state: crlfState } = await createManagedEditorState({
      filePath: "win.md",
      doc: crlfDoc,
      mode: "wysiwyg",
      vimEnabled: false,
      themeMode: "dark",
      initialCursorOffset: 10,
    });

    const updatedCrlf = "alpha\r\nbeta\r\ngamma\r\n";
    const sameSepSpec = buildExternalReloadTransaction(crlfState, updatedCrlf);
    expect(sameSepSpec).not.toBeNull();
    if (sameSepSpec) {
      const next = crlfState.update(sameSepSpec).state;
      expect(next.sliceDoc()).toBe(updatedCrlf);
    }

    // Switching CRLF -> LF or LF -> CRLF returns null so caller rebuilds state cleanly
    expect(buildExternalReloadTransaction(crlfState, "alpha\nbeta\n")).toBeNull();

    const { state: lfState } = await createManagedEditorState({
      filePath: "unix.md",
      doc: "alpha\nbeta\n",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
    });
    expect(buildExternalReloadTransaction(lfState, "alpha\r\nbeta\r\n")).toBeNull();
  });
});

describe("@inkshine/editor-core touch editing helpers", () => {
  it("wraps selections, toggles line prefixes, indents, undoes/redoes, and preserves CRLF in touchMode", async () => {
    const managed = await createManagedEditorState({
      filePath: "mobile.md",
      doc: "hello world\r\nsecond line\r\n",
      mode: "wysiwyg",
      vimEnabled: false,
      touchMode: true,
      themeMode: "dark",
      initialCursorOffset: 6, // start of "world"
    });
    expect(managed.touchMode).toBe(true);

    let current = managed.state.update({ selection: { anchor: 6, head: 11 } }).state;
    const target = {
      get state() {
        return current;
      },
      dispatch(spec: Transaction | TransactionSpec) {
        current = spec instanceof Transaction ? spec.state : current.update(spec).state;
      },
    };

    insertOrWrapSelection(target, "**", "**");
    expect(current.sliceDoc()).toBe("hello **world**\r\nsecond line\r\n");

    // Collapsed cursor inserts prefix+suffix and positions cursor between them
    current = current.update({ selection: { anchor: 0 } }).state;
    insertLinePrefix(target, "# ");
    expect(current.doc.line(1).text).toBe("# hello **world**");
    insertLinePrefix(target, "# ");
    expect(current.doc.line(1).text).toBe("## hello **world**");

    insertLinePrefix(target, "- [ ] ");
    expect(current.doc.line(1).text).toBe("- [ ] ## hello **world**");
    insertLinePrefix(target, "- [ ] ");
    expect(current.doc.line(1).text).toBe("## hello **world**");

    expect(editorIndentTab(target)).toBe(true);
    expect(current.doc.line(1).text).toBe("  ## hello **world**");

    expect(editorUndo(target)).toBe(true);
    expect(current.doc.line(1).text).toBe("## hello **world**");

    expect(editorRedo(target)).toBe(true);
    expect(current.doc.line(1).text).toBe("  ## hello **world**");
    // CRLF separator stays intact across touch operations
    expect(current.sliceDoc()).toBe("  ## hello **world**\r\nsecond line\r\n");
  });
});
