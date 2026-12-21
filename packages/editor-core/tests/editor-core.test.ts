import { undo } from "@codemirror/commands";
import { Text, Transaction, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import {
  buildEnsureTrailingNewlineTransaction,
  buildExternalReloadTransaction,
  buildNormalizeLineEndingsTransaction,
  computeTableGridTemplate,
  createManagedEditorState,
  detectDocumentLineEnding,
  detectFrontmatterRange,
  detectRawLineEnding,
  editorIndentTab,
  editorRedo,
  editorUndo,
  extractMarkdownLinkHref,
  findBareUrls,
  getStateLineEnding,
  insertLinePrefix,
  insertOrWrapSelection,
  isMarkdownFile,
  mapRenderedCellOffsetToRaw,
  parseMarkdownTable,
  parseStandaloneImageLine,
  reconfigureLineEnding,
  reconfigureReadOnly,
  resolveLineEndingFor,
  splitTableRowWithOffsets,
  textOf,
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

describe("@inkshine/editor-core line-ending detection and normalization", () => {
  it("detects LF, CRLF, mixed, bare CR, empty, and single-line states", () => {
    expect(detectRawLineEnding("")).toBe("none");
    expect(detectRawLineEnding("hello")).toBe("none");
    expect(detectRawLineEnding("a\nb\n")).toBe("\n");
    expect(detectRawLineEnding("\n")).toBe("\n");
    expect(detectRawLineEnding("a\r\nb\r\n")).toBe("\r\n");
    expect(detectRawLineEnding("\r\n")).toBe("\r\n");
    expect(detectRawLineEnding("a\r\nb\nc")).toBe("mixed");
    expect(detectRawLineEnding("a\nb\r\nc")).toBe("mixed");
    expect(detectRawLineEnding("a\rb")).toBe("mixed");
    expect(detectRawLineEnding("a\r\nb\rc")).toBe("mixed");
    expect(detectRawLineEnding("a\r\r\nb")).toBe("mixed");
    expect(detectRawLineEnding("\r")).toBe("mixed");
  });

  it("detects document line endings without copying full text", () => {
    // none
    expect(detectDocumentLineEnding(Text.of([""]), "\n")).toBe("none");
    expect(detectDocumentLineEnding(Text.of([""]), "\r\n")).toBe("none");
    expect(detectDocumentLineEnding(Text.of(["hello"]), "\n")).toBe("none");
    expect(detectDocumentLineEnding(Text.of(["hello"]), "\r\n")).toBe("none");

    // pure LF
    expect(detectDocumentLineEnding(Text.of(["a", "b", ""]), "\n")).toBe("\n");
    expect(detectDocumentLineEnding(Text.of(["", ""]), "\n")).toBe("\n");

    // pure CRLF (native separator and LF-split with trailing CR per non-last line)
    expect(detectDocumentLineEnding(Text.of(["a", "b", ""]), "\r\n")).toBe("\r\n");
    expect(detectDocumentLineEnding(Text.of(["", ""]), "\r\n")).toBe("\r\n");
    expect(detectDocumentLineEnding(Text.of(["a\r", "b"]), "\n")).toBe("\r\n");
    expect(detectDocumentLineEnding(Text.of(["a\r", "b\r", ""]), "\n")).toBe("\r\n");
    expect(detectDocumentLineEnding(Text.of(["\r", ""]), "\n")).toBe("\r\n");

    // mixed LF+CRLF
    expect(detectDocumentLineEnding(Text.of(["a\r", "b", "c"]), "\n")).toBe("mixed");
    expect(detectDocumentLineEnding(Text.of(["a", "b\r", "c"]), "\n")).toBe("mixed");
    expect(detectDocumentLineEnding(Text.of(["a\r", "b\r"]), "\n")).toBe("mixed");
    expect(detectDocumentLineEnding(Text.of(["a\r\r", "b"]), "\n")).toBe("mixed");
    expect(detectDocumentLineEnding(Text.of(["a\nb", "c"]), "\r\n")).toBe("mixed");
    expect(detectDocumentLineEnding(Text.of(["a\rb", "c"]), "\r\n")).toBe("mixed");

    // bare CR
    expect(detectDocumentLineEnding(Text.of(["a\rb", "c"]), "\n")).toBe("mixed");
    expect(detectDocumentLineEnding(Text.of(["a", "b\rc"]), "\n")).toBe("mixed");

    // single-line bare CR
    expect(detectDocumentLineEnding(Text.of(["a\rb"]), "\n")).toBe("mixed");
    expect(detectDocumentLineEnding(Text.of(["a\rb"]), "\r\n")).toBe("mixed");
    expect(detectDocumentLineEnding(Text.of(["\r"]), "\n")).toBe("mixed");
    expect(detectDocumentLineEnding(Text.of(["\r"]), "\r\n")).toBe("mixed");
  });

  it("reports clean LF or CRLF via detectDocumentLineEnding after buildNormalizeLineEndingsTransaction", async () => {
    const cases = ["a\r\nb\nc\r\n", "a\rb\n", "a\r\r\nb", "a\rb", "a\nb\r"];
    for (const raw of cases) {
      const managed = await createManagedEditorState({
        filePath: "mixed.txt",
        doc: raw,
        mode: "raw",
        vimEnabled: false,
        themeMode: "dark",
      });
      expect(detectDocumentLineEnding(managed.state.doc, getStateLineEnding(managed.state))).toBe(
        "mixed",
      );

      for (const target of ["\n", "\r\n"] as const) {
        const next = managed.state.update(
          buildNormalizeLineEndingsTransaction(managed.state, managed, target),
        ).state;
        expect(detectDocumentLineEnding(next.doc, getStateLineEnding(next))).toBe(target);
      }
    }

    const single = await createManagedEditorState({
      filePath: "single.txt",
      doc: "hello",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
    });
    for (const target of ["\n", "\r\n"] as const) {
      const next = single.state.update(
        buildNormalizeLineEndingsTransaction(single.state, single, target),
      ).state;
      expect(getStateLineEnding(next)).toBe(target);
      expect(detectDocumentLineEnding(next.doc, getStateLineEnding(next))).toBe("none");
    }
  });

  it("normalizes LF <-> CRLF, preserves cursor, and converts pasted text via clipboardInputFilter", async () => {
    const managed = await createManagedEditorState({
      filePath: "note.md",
      doc: "one\ntwo\nthree\n",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
      initialCursorOffset: 6,
    });
    let current = managed.state;
    const target = {
      get state() {
        return current;
      },
      dispatch(spec: Transaction | TransactionSpec) {
        current = spec instanceof Transaction ? spec.state : current.update(spec).state;
      },
    };

    expect(getStateLineEnding(current)).toBe("\n");
    reconfigureLineEnding(target, managed, "\r\n");
    expect(getStateLineEnding(current)).toBe("\r\n");
    expect(current.lineBreak).toBe("\r\n");
    expect(current.sliceDoc()).toBe("one\r\ntwo\r\nthree\r\n");
    expect(current.selection.main.head).toBe(6);

    const crlfFilters = current.facet(EditorView.clipboardInputFilter);
    const pastedForCrlf = crlfFilters.reduce((txt, fn) => fn(txt, current), "x\ny\r\nz\rw");
    expect(pastedForCrlf).toBe("x\r\ny\r\nz\r\nw");
    current = current.update(current.replaceSelection(pastedForCrlf)).state;
    expect(detectRawLineEnding(current.sliceDoc())).toBe("\r\n");

    const beforeLfCursor = current.selection.main.head;
    reconfigureLineEnding(target, managed, "\n");
    expect(getStateLineEnding(current)).toBe("\n");
    expect(current.lineBreak).toBe("\n");
    expect(current.selection.main.head).toBe(beforeLfCursor);
    expect(detectRawLineEnding(current.sliceDoc())).toBe("\n");

    const lfFilters = current.facet(EditorView.clipboardInputFilter);
    const pastedForLf = lfFilters.reduce((txt, fn) => fn(txt, current), "p\r\nq\rr\ns");
    expect(pastedForLf).toBe("p\nq\nr\ns");
    current = current.update(current.replaceSelection(pastedForLf)).state;
    expect(detectRawLineEnding(current.sliceDoc())).toBe("\n");
  });

  it("opens mixed and bare-CR files byte-for-byte and normalizes stray CR cleanly", async () => {
    const cases = ["a\r\nb\nc\r\n", "a\rb\n", "a\r\r\nb", "a\rb", "a\nb\r"];
    for (const raw of cases) {
      for (const ending of ["\n", "\r\n"] as const) {
        const managed = await createManagedEditorState({
          filePath: "mixed.txt",
          doc: raw,
          mode: "raw",
          vimEnabled: false,
          themeMode: "dark",
          initialCursorOffset: raw.indexOf("\r") + 1,
        });
        // Zero-byte mutation on open
        expect(managed.state.sliceDoc()).toBe(raw);

        let current = managed.state;
        const target = {
          get state() {
            return current;
          },
          dispatch(spec: Transaction | TransactionSpec) {
            current = spec instanceof Transaction ? spec.state : current.update(spec).state;
          },
        };
        reconfigureLineEnding(target, managed, ending);
        expect(getStateLineEnding(current)).toBe(ending);
        expect(current.sliceDoc()).toBe(raw.replace(/\r\n|\r|\n/g, ending));
        expect(current.selection.main.head).toBeGreaterThanOrEqual(0);
        expect(current.selection.main.head).toBeLessThanOrEqual(current.doc.length);
        for (let i = 1; i <= current.doc.lines; i += 1) {
          const lineText = current.doc.line(i).text;
          expect(lineText.includes("\r")).toBe(false);
          expect(lineText.includes("\n")).toBe(false);
        }
      }
    }
  });

  it("honors preferredLineEnding for none files without mutating existing LF or CRLF files", async () => {
    expect(resolveLineEndingFor("", "\n", "\r\n")).toBe("\r\n");
    expect(resolveLineEndingFor("hello", "\r\n", "\n")).toBe("\n");
    expect(resolveLineEndingFor("a\nb\n", "\n", "\r\n")).toBe("\n");
    expect(resolveLineEndingFor("a\r\nb\r\n", "\r\n", "\n")).toBe("\r\n");

    const emptyPref = await createManagedEditorState({
      filePath: "empty.md",
      doc: "",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
      defaultLineEnding: "\n",
      preferredLineEnding: "\r\n",
    });
    expect(emptyPref.state.sliceDoc()).toBe("");
    expect(getStateLineEnding(emptyPref.state)).toBe("\r\n");

    const singlePref = await createManagedEditorState({
      filePath: "single.md",
      doc: "hello",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
      defaultLineEnding: "\n",
      preferredLineEnding: "\r\n",
    });
    expect(singlePref.state.sliceDoc()).toBe("hello");
    expect(getStateLineEnding(singlePref.state)).toBe("\r\n");
    const singleEol = buildEnsureTrailingNewlineTransaction(singlePref.state);
    expect(singleEol).not.toBeNull();
    if (singleEol) {
      expect(singlePref.state.update(singleEol).state.sliceDoc()).toBe("hello\r\n");
    }
    expect(buildExternalReloadTransaction(singlePref.state, "world", "\n", "\r\n")).not.toBeNull();
    expect(textOf("world", "\n", "\r\n").eq(singlePref.state.toText("world"))).toBe(true);

    const lfKept = await createManagedEditorState({
      filePath: "lf.md",
      doc: "a\nb\n",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
      defaultLineEnding: "\r\n",
      preferredLineEnding: "\r\n",
    });
    expect(lfKept.state.sliceDoc()).toBe("a\nb\n");
    expect(getStateLineEnding(lfKept.state)).toBe("\n");

    const crlfKept = await createManagedEditorState({
      filePath: "crlf.md",
      doc: "a\r\nb\r\n",
      mode: "raw",
      vimEnabled: false,
      themeMode: "dark",
      defaultLineEnding: "\n",
      preferredLineEnding: "\n",
    });
    expect(crlfKept.state.sliceDoc()).toBe("a\r\nb\r\n");
    expect(getStateLineEnding(crlfKept.state)).toBe("\r\n");
  });
});

describe("@inkshine/editor-core read-only lock", () => {
  it("blocks edits via dispatch and helpers when initialized readOnly: true while preserving CRLF bytes", async () => {
    const doc = "line1\r\nline2\r\n";
    const managed = await createManagedEditorState({
      filePath: "locked.md",
      doc,
      mode: "wysiwyg",
      vimEnabled: false,
      readOnly: true,
      themeMode: "dark",
    });

    let current = managed.state;
    const target = {
      get state() {
        return current;
      },
      dispatch(spec: Transaction | TransactionSpec) {
        current = spec instanceof Transaction ? spec.state : current.update(spec).state;
      },
    };

    expect(current.readOnly).toBe(true);
    expect(current.facet(EditorView.editable)).toBe(false);
    expect(current.sliceDoc()).toBe(doc);

    target.dispatch({ changes: { from: 0, to: 0, insert: "X" } });
    expect(current.sliceDoc()).toBe(doc);

    insertOrWrapSelection(target, "**", "**");
    expect(current.sliceDoc()).toBe(doc);

    insertLinePrefix(target, "# ");
    expect(current.sliceDoc()).toBe(doc);
  });

  it.each(["wysiwyg", "raw"] as const)(
    "toggles read-only lock in %s mode without mutating bytes or mode",
    async (mode) => {
      const doc = "# Heading\n\nBody text.\n";
      const managed = await createManagedEditorState({
        filePath: "note.md",
        doc,
        mode,
        vimEnabled: false,
        themeMode: "dark",
      });

      let current = managed.state;
      const target = {
        get state() {
          return current;
        },
        dispatch(spec: Transaction | TransactionSpec) {
          current = spec instanceof Transaction ? spec.state : current.update(spec).state;
        },
      };

      expect(current.readOnly).toBe(false);
      expect(current.facet(EditorView.editable)).toBe(true);

      reconfigureReadOnly(target, managed, true);
      expect(current.readOnly).toBe(true);
      expect(current.facet(EditorView.editable)).toBe(false);
      target.dispatch({ changes: { from: 0, to: 0, insert: "BLOCKED" } });
      expect(current.sliceDoc()).toBe(doc);

      reconfigureReadOnly(target, managed, false);
      expect(current.readOnly).toBe(false);
      expect(current.facet(EditorView.editable)).toBe(true);
      target.dispatch({ changes: { from: doc.length, to: doc.length, insert: "ok" } });
      expect(current.sliceDoc()).toBe(`${doc}ok`);
    },
  );

  it("keeps reading mode read-only after unlocking readOnlyCompartment", async () => {
    const doc = "# Read\n\nOnly.\n";
    const managed = await createManagedEditorState({
      filePath: "read.md",
      doc,
      mode: "reading",
      vimEnabled: false,
      themeMode: "dark",
    });

    let current = managed.state;
    const target = {
      get state() {
        return current;
      },
      dispatch(spec: Transaction | TransactionSpec) {
        current = spec instanceof Transaction ? spec.state : current.update(spec).state;
      },
    };

    reconfigureReadOnly(target, managed, true);
    expect(current.readOnly).toBe(true);
    expect(current.facet(EditorView.editable)).toBe(false);

    reconfigureReadOnly(target, managed, false);
    expect(current.readOnly).toBe(true);
    expect(current.facet(EditorView.editable)).toBe(false);
    expect(editorIndentTab(target)).toBe(false);
    insertOrWrapSelection(target, "**", "**");
    insertLinePrefix(target, "- ");
    expect(current.sliceDoc()).toBe(doc);
  });
});
