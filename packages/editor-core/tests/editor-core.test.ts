import { undo } from "@codemirror/commands";
import { Text, Transaction, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  buildEnsureTrailingNewlineTransaction,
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

describe("@inkshine/editor-core buildEnsureTrailingNewlineTransaction", () => {
  it("appends LF, preserves cursor, excludes from undo history, and is idempotent", async () => {
    const managed = await createManagedEditorState({
      filePath: "note.md",
      doc: "hello",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
      initialCursorOffset: 5,
    });
    expect(managed.state.sliceDoc()).toBe("hello");

    let current = managed.state.update({
      changes: { from: 5, to: 5, insert: "!" },
      selection: { anchor: 6 },
    }).state;
    const spec = buildEnsureTrailingNewlineTransaction(current);
    expect(spec).not.toBeNull();
    if (!spec) return;

    const tr = current.update(spec);
    expect(tr.annotation(Transaction.addToHistory)).toBe(false);
    current = tr.state;
    expect(current.sliceDoc()).toBe("hello!\n");
    expect(current.selection.main.head).toBe(6);
    expect(current.doc.lineAt(current.selection.main.head).number).toBe(1);

    // Calling again is a no-op
    expect(buildEnsureTrailingNewlineTransaction(current)).toBeNull();

    // Undo reverts the user edit ("!"), not the appended trailing newline
    const didUndo = editorUndo({
      state: current,
      dispatch: (undoTr) => {
        current = undoTr.state;
      },
    });
    expect(didUndo).toBe(true);
    expect(current.sliceDoc()).toBe("hello\n");
  });

  it("appends CRLF to CRLF docs and leaves empty or already-terminated docs untouched", async () => {
    const crlf = await createManagedEditorState({
      filePath: "win.md",
      doc: "a\r\nb",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
    });
    const crlfSpec = buildEnsureTrailingNewlineTransaction(crlf.state);
    expect(crlfSpec).not.toBeNull();
    if (crlfSpec) {
      const updated = crlf.state.update(crlfSpec).state;
      expect(updated.sliceDoc()).toBe("a\r\nb\r\n");
      expect(buildEnsureTrailingNewlineTransaction(updated)).toBeNull();
    }

    const empty = await createManagedEditorState({
      filePath: "empty.md",
      doc: "",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
    });
    expect(buildEnsureTrailingNewlineTransaction(empty.state)).toBeNull();

    const lfDone = await createManagedEditorState({
      filePath: "done.md",
      doc: "hello\n",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
    });
    expect(buildEnsureTrailingNewlineTransaction(lfDone.state)).toBeNull();

    const crlfDone = await createManagedEditorState({
      filePath: "done-crlf.md",
      doc: "a\r\nb\r\n",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
    });
    expect(buildEnsureTrailingNewlineTransaction(crlfDone.state)).toBeNull();
  });

  it("uses Windows defaultLineEnding on single-line files while preserving LF files and zero-byte open", async () => {
    const winSingle = await createManagedEditorState({
      filePath: "single.txt",
      doc: "hello",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
      defaultLineEnding: "\r\n",
    });
    // Zero-byte mutation on open
    expect(winSingle.state.sliceDoc()).toBe("hello");
    const singleSpec = buildEnsureTrailingNewlineTransaction(winSingle.state);
    expect(singleSpec).not.toBeNull();
    if (singleSpec) {
      expect(winSingle.state.update(singleSpec).state.sliceDoc()).toBe("hello\r\n");
    }

    const winEmpty = await createManagedEditorState({
      filePath: "empty.txt",
      doc: "",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
      defaultLineEnding: "\r\n",
    });
    expect(winEmpty.state.sliceDoc()).toBe("");
    expect(buildEnsureTrailingNewlineTransaction(winEmpty.state)).toBeNull();

    const winLf = await createManagedEditorState({
      filePath: "lf.txt",
      doc: "a\nb",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
      defaultLineEnding: "\r\n",
    });
    expect(winLf.state.sliceDoc()).toBe("a\nb");
    const lfSpec = buildEnsureTrailingNewlineTransaction(winLf.state);
    expect(lfSpec).not.toBeNull();
    if (lfSpec) {
      expect(winLf.state.update(lfSpec).state.sliceDoc()).toBe("a\nb\n");
    }
  });
});
