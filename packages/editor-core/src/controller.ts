import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import {
  cursorCharLeft,
  cursorCharRight,
  cursorLineDown,
  cursorLineUp,
  defaultKeymap,
  history,
  historyKeymap,
  indentMore,
  indentWithTab,
  redo,
  undo,
} from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import {
  LanguageDescription,
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { closeSearchPanel, openSearchPanel, search, searchKeymap } from "@codemirror/search";
import {
  Compartment,
  EditorState,
  type Extension,
  Text,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import type { EditorMode } from "@inkshine/contracts";
import { Vim, getCM, vim } from "@replit/codemirror-vim";
import {
  blockPreviewExtensions,
  readingModeFacet,
  resolveAssetFacet,
  revealAdjacentBlock,
  themeModeFacet,
} from "./block-widgets.ts";
import { type OpenLinkHandler, linkClickExtensions, openLinkAtCursor } from "./links.ts";
import { viewportInlinePreviewPlugin } from "./live-preview.ts";
import { isMarkdownFile } from "./parsers.ts";
import { createInkshineSearchPanel } from "./search-panel.ts";
import { inkshineBaseTheme } from "./theme.ts";
import { type WikilinkHost, openWikilinkAtCursor, wikilinkExtensions } from "./wikilinks.ts";

export type LineEnding = "\n" | "\r\n";

export interface DocumentStateOptions {
  readonly filePath: string;
  readonly doc: string;
  readonly mode: EditorMode;
  readonly vimEnabled: boolean;
  readonly wordWrap?: boolean;
  readonly touchMode?: boolean;
  readonly themeMode: "dark" | "light";
  readonly defaultLineEnding?: LineEnding;
  readonly initialCursorOffset?: number;
  readonly resolveAsset?: (relativePath: string) => string;
  readonly onOpenLink?: OpenLinkHandler;
  /** Markdown only. Keep the same object for the state's life; call refreshWikilinks(view) on file changes. */
  readonly wikilinks?: WikilinkHost;
  // Gets the CodeMirror Text, not a string: copying a 5 MB doc on every keystroke is too slow.
  readonly onDocChange?: (newDoc: Text) => void;
  readonly onCursorChange?: (info: { line: number; col: number; offset: number }) => void;
}

export interface ManagedEditorState {
  readonly state: EditorState;
  readonly isMarkdown: boolean;
  readonly languageName: string;
  readonly touchMode: boolean;
  readonly modeCompartment: Compartment;
  readonly vimCompartment: Compartment;
  readonly selectionCompartment: Compartment;
  readonly themeModeCompartment: Compartment;
  readonly wordWrapCompartment: Compartment;
}

function buildSelectionExtension(touchMode: boolean, vimEnabled: boolean): Extension {
  // Keep Android's native teardrop selection handles on touch unless Vim needs its block cursor.
  return touchMode && !vimEnabled ? [] : drawSelection();
}

function buildWordWrapExtension(enabled: boolean): Extension {
  return enabled
    ? EditorView.lineWrapping
    : EditorView.theme({ ".cm-content": { maxWidth: "none" } });
}

function buildModeExtensions(mode: EditorMode, isMd: boolean): Extension {
  if (!isMd) {
    return [
      readingModeFacet.of(false),
      lineNumbers(),
      highlightActiveLineGutter(),
      foldGutter(),
      bracketMatching(),
      closeBrackets(),
      indentOnInput(),
      highlightActiveLine(),
    ];
  }
  if (mode === "raw") {
    return [
      readingModeFacet.of(false),
      lineNumbers(),
      highlightActiveLineGutter(),
      foldGutter(),
      bracketMatching(),
      highlightActiveLine(),
    ];
  }
  if (mode === "reading") {
    return [
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      readingModeFacet.of(true),
      viewportInlinePreviewPlugin,
      blockPreviewExtensions(),
    ];
  }
  return [
    readingModeFacet.of(false),
    highlightActiveLine(),
    viewportInlinePreviewPlugin,
    blockPreviewExtensions(),
  ];
}

export async function createManagedEditorState(
  options: DocumentStateOptions,
): Promise<ManagedEditorState> {
  const isMd = isMarkdownFile(options.filePath);
  const touchMode = Boolean(options.touchMode);
  const modeCompartment = new Compartment();
  const vimCompartment = new Compartment();
  const selectionCompartment = new Compartment();
  const themeModeCompartment = new Compartment();
  const wordWrapCompartment = new Compartment();

  let languageExt: Extension = [];
  let languageName = "Plain Text";

  if (isMd) {
    languageExt = markdown({ base: markdownLanguage, codeLanguages: languages });
    languageName = "Markdown";
  } else {
    const matched = LanguageDescription.matchFilename(languages, options.filePath);
    if (matched) {
      languageExt = await matched.load();
      languageName = matched.name;
    }
  }

  const updateListener = EditorView.updateListener.of((update) => {
    if (update.docChanged && options.onDocChange) {
      options.onDocChange(update.state.doc);
    }
    if ((update.selectionSet || update.docChanged) && options.onCursorChange) {
      const head = update.state.selection.main.head;
      const line = update.state.doc.lineAt(head);
      options.onCursorChange({
        line: line.number,
        col: head - line.from + 1,
        offset: head,
      });
    }
  });

  // Split once with the same rule as the separator, and clamp against the Text: "\r\n" counts as 1 there.
  const defaultLineEnding = options.defaultLineEnding ?? "\n";
  const text = textOf(options.doc, defaultLineEnding);
  const initialAnchor = Math.max(0, Math.min(options.initialCursorOffset ?? 0, text.length));

  const state = EditorState.create({
    doc: text,
    selection: { anchor: initialAnchor },
    extensions: [
      lineSeparatorExtension(options.doc, defaultLineEnding),
      vimCompartment.of(options.vimEnabled ? vim() : []),
      themeModeCompartment.of(themeModeFacet.of(options.themeMode)),
      history(),
      selectionCompartment.of(buildSelectionExtension(touchMode, options.vimEnabled)),
      rectangularSelection(),
      wordWrapCompartment.of(buildWordWrapExtension(options.wordWrap ?? true)),
      search({ top: true, createPanel: createInkshineSearchPanel }),
      inkshineBaseTheme,
      keymap.of([
        { key: "Mod-Enter", run: openWikilinkAtCursor },
        { key: "Mod-Enter", run: openLinkAtCursor },
        { key: "Mod-Enter", run: revealAdjacentBlock },
        { key: "Alt-Enter", run: revealAdjacentBlock },
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...searchKeymap,
        indentWithTab,
      ]),
      resolveAssetFacet.of(options.resolveAsset ?? ((p) => p)),
      linkClickExtensions(options.onOpenLink),
      isMd ? wikilinkExtensions(options.wikilinks) : [],
      languageExt,
      modeCompartment.of(buildModeExtensions(options.mode, isMd)),
      updateListener,
    ],
  });

  return {
    state,
    isMarkdown: isMd,
    languageName,
    touchMode,
    modeCompartment,
    vimCompartment,
    selectionCompartment,
    themeModeCompartment,
    wordWrapCompartment,
  };
}

export function reconfigureWordWrap(
  view: EditorView,
  managed: ManagedEditorState,
  enabled: boolean,
): void {
  view.dispatch({
    effects: managed.wordWrapCompartment.reconfigure(buildWordWrapExtension(enabled)),
  });
}

export function reconfigureMode(
  view: EditorView,
  managed: ManagedEditorState,
  mode: EditorMode,
): void {
  view.dispatch({
    effects: managed.modeCompartment.reconfigure(buildModeExtensions(mode, managed.isMarkdown)),
  });
}

export function reconfigureVim(
  view: EditorView,
  managed: ManagedEditorState,
  enabled: boolean,
): void {
  view.dispatch({
    effects: [
      managed.vimCompartment.reconfigure(enabled ? vim() : []),
      managed.selectionCompartment.reconfigure(buildSelectionExtension(managed.touchMode, enabled)),
    ],
  });
}

export function reconfigureThemeMode(
  view: EditorView,
  managed: ManagedEditorState,
  themeMode: "dark" | "light",
): void {
  view.dispatch({
    effects: managed.themeModeCompartment.reconfigure(themeModeFacet.of(themeMode)),
  });
}

/**
 * Applies an external disk reload without losing scroll position or crashing cursor offsets.
 */
export { Text };

/**
 * CodeMirror turns CRLF into LF by default, which would rewrite every line ending on save.
 * A file with any CRLF keeps "\r\n" as its separator, so state.sliceDoc() gives back the same bytes.
 * (Text.toString() always joins with "\n": callers must pass state.lineBreak when serializing.)
 * shortcut: a file mixing CRLF and bare LF shows the bare LF inside a line; fine until someone hits it.
 */
function lineSeparatorFor(
  content: string,
  defaultLineEnding: LineEnding = "\n",
): string | undefined {
  // Only when every break is CRLF: a mostly-LF file with a stray CRLF must not become a few giant lines.
  if (content.includes("\r\n") && !/(^|[^\r])\n/.test(content)) return "\r\n";
  if (!content.includes("\n") && !content.includes("\r") && defaultLineEnding === "\r\n") {
    return "\r\n";
  }
  return undefined;
}

function lineSeparatorExtension(content: string, defaultLineEnding: LineEnding = "\n"): Extension {
  const sep = lineSeparatorFor(content, defaultLineEnding);
  if (!sep) return [];
  return [
    EditorState.lineSeparator.of(sep),
    // Enter already inserts state.lineBreak; pasted text needs its breaks converted too.
    EditorView.clipboardInputFilter.of((text) => text.replace(/\r?\n/g, sep)),
  ];
}

/** Split a string into a Text the same way the editor does for that content. */
export function textOf(content: string, defaultLineEnding: LineEnding = "\n"): Text {
  const sep = lineSeparatorFor(content, defaultLineEnding);
  return Text.of(sep ? content.split(sep) : content.split(/\r\n?|\n/));
}

/**
 * Ensures a non-empty document ends with a trailing line break using its active lineBreak.
 * Preserves selection and excludes the appended break from undo history so Ctrl+Z reverts user edits.
 */
export function buildEnsureTrailingNewlineTransaction(state: EditorState): TransactionSpec | null {
  if (state.doc.length === 0) return null;
  if (state.doc.line(state.doc.lines).length === 0) return null;
  return {
    changes: { from: state.doc.length, to: state.doc.length, insert: state.lineBreak },
    selection: state.selection,
    annotations: [Transaction.addToHistory.of(false)],
  };
}

/**
 * Builds a non-history, remote transaction to swap in new disk content while keeping cursor clamped.
 * Returns null when the new content uses a different line separator: the caller must rebuild state.
 */
export function buildExternalReloadTransaction(
  state: EditorState,
  newContent: string,
  defaultLineEnding: LineEnding = "\n",
): TransactionSpec | null {
  if (state.facet(EditorState.lineSeparator) !== lineSeparatorFor(newContent, defaultLineEnding)) {
    return null;
  }
  const prevHead = state.selection.main.head;
  const nextHead = Math.min(prevHead, state.toText(newContent).length);
  return {
    changes: { from: 0, to: state.doc.length, insert: newContent },
    selection: { anchor: nextHead },
    annotations: [Transaction.addToHistory.of(false), Transaction.remote.of(true)],
  };
}

/**
 * Swaps in new disk content, keeping cursor and scroll. Returns false when the new content uses a
 * different line separator: the caller must rebuild the state (the separator is fixed per state).
 */
export function applyExternalReload(
  view: EditorView,
  newContent: string,
  defaultLineEnding: LineEnding = "\n",
): boolean {
  const spec = buildExternalReloadTransaction(view.state, newContent, defaultLineEnding);
  if (!spec) return false;
  const prevScrollTop = view.scrollDOM.scrollTop;
  const prevScrollLeft = view.scrollDOM.scrollLeft;

  view.dispatch(spec);
  const reloadedState = view.state;

  requestAnimationFrame(() => {
    if (view.state !== reloadedState) return;
    view.scrollDOM.scrollTop = prevScrollTop;
    view.scrollDOM.scrollLeft = prevScrollLeft;
  });
  return true;
}

export function jumpToLine(view: EditorView, lineNo: number, column = 1): void {
  const safeLine = Math.max(1, Math.min(lineNo, view.state.doc.lines));
  const line = view.state.doc.line(safeLine);
  const pos = Math.min(line.to, line.from + Math.max(0, column - 1));
  view.dispatch({
    selection: { anchor: pos },
    scrollIntoView: true,
  });
  view.focus();
}

export interface EditorDispatchTarget {
  readonly state: EditorState;
  dispatch(spec: TransactionSpec): void;
}

export function triggerEditorEscape(view: EditorView): boolean {
  const cm = getCM(view);
  if (cm) {
    try {
      Vim.handleKey(cm, "<Esc>", "user");
    } catch {
      if (cm.state.vim?.insertMode) {
        Vim.exitInsertMode(cm as never);
      }
    }
    return true;
  }
  if (closeSearchPanel(view)) return true;
  if (!view.state.selection.main.empty) {
    view.dispatch({ selection: { anchor: view.state.selection.main.head } });
    return true;
  }
  return false;
}

export function sendVimKeyOrInsert(view: EditorView, key: string): boolean {
  const cm = getCM(view);
  if (cm && !cm.state.vim?.insertMode) {
    try {
      Vim.handleKey(cm, key, "user");
      return true;
    } catch {
      return false;
    }
  }
  view.dispatch(view.state.replaceSelection(key));
  return true;
}

export function insertOrWrapSelection(
  target: EditorDispatchTarget,
  prefix: string,
  suffix = "",
): void {
  const { from, to } = target.state.selection.main;
  if (from !== to) {
    const selected = target.state.sliceDoc(from, to);
    const replacement = `${prefix}${selected}${suffix}`;
    target.dispatch({
      changes: { from, to, insert: replacement },
      selection: {
        anchor: from + prefix.length,
        head: from + prefix.length + selected.length,
      },
      scrollIntoView: true,
    });
    return;
  }
  const insert = `${prefix}${suffix}`;
  target.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + prefix.length },
    scrollIntoView: true,
  });
}

export function insertLinePrefix(target: EditorDispatchTarget, prefix: string): void {
  const head = target.state.selection.main.head;
  const line = target.state.doc.lineAt(head);
  const text = line.text;

  let nextPrefix = prefix;
  let replaceLen = 0;

  if (prefix === "# ") {
    const headingMatch = /^(#{1,6}) /.exec(text);
    if (headingMatch) {
      const hashes = headingMatch[1] ?? "#";
      replaceLen = hashes.length + 1;
      nextPrefix = hashes.length >= 6 ? "" : `${hashes}# `;
    }
  } else if (prefix === "- [ ] " && /^-\s\[[ xX]\]\s/.test(text)) {
    replaceLen = 6;
    nextPrefix = "";
  } else if (text.startsWith(prefix)) {
    replaceLen = prefix.length;
    nextPrefix = "";
  }

  const delta = nextPrefix.length - replaceLen;
  const nextHead = Math.max(line.from, head + delta);
  target.dispatch({
    changes: { from: line.from, to: line.from + replaceLen, insert: nextPrefix },
    selection: { anchor: nextHead },
    scrollIntoView: true,
  });
}

export function moveEditorCursor(
  view: EditorView,
  direction: "left" | "right" | "up" | "down",
): boolean {
  switch (direction) {
    case "left":
      return cursorCharLeft(view);
    case "right":
      return cursorCharRight(view);
    case "up":
      return cursorLineUp(view);
    case "down":
      return cursorLineDown(view);
  }
}

export function editorUndo(target: Parameters<typeof undo>[0]): boolean {
  return undo(target);
}

export function editorRedo(target: Parameters<typeof redo>[0]): boolean {
  return redo(target);
}

export function editorIndentTab(target: Parameters<typeof indentMore>[0]): boolean {
  return indentMore(target);
}

export function openEditorSearch(view: EditorView): boolean {
  return openSearchPanel(view);
}

export function openLinkOrWikilinkAtCursor(view: EditorView): boolean {
  return openWikilinkAtCursor(view) || openLinkAtCursor(view);
}
