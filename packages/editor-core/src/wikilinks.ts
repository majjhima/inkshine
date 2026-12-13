import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
  autocompletion,
  pickedCompletion,
} from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import {
  type EditorState,
  type Extension,
  Facet,
  type Range,
  StateEffect,
  type TransactionSpec,
} from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { type WikilinkRef, parseWikilinks } from "@inkshine/contracts";
import type { SyntaxNode } from "@lezer/common";
import { readingModeFacet } from "./block-widgets.ts";

/** What the UI supplies so the editor can style, open and complete `[[wikilinks]]`. */
export interface WikilinkHost {
  /** Called for every visible link on every redraw: keep it a cheap lookup (memoize resolveWikilink). */
  isResolved(target: string): boolean;
  /** Ctrl/Cmd+click (WYSIWYG), plain click (Reading) or Mod-Enter. The UI opens or creates the note. */
  open(target: string, opts: { readonly newTab: boolean }): void;
  /** Autocomplete items: `name` is inserted (see wikilinkNameFor), `detail` is shown beside it. */
  names(): readonly { readonly name: string; readonly detail?: string }[];
}

export const wikilinkHostFacet = Facet.define<WikilinkHost, WikilinkHost | null>({
  combine: (hosts) => hosts[hosts.length - 1] ?? null,
});

export const refreshWikilinksEffect = StateEffect.define<null>();

/** Re-styles resolved/missing links after the workspace file list changed. */
export function refreshWikilinks(view: EditorView): void {
  view.dispatch({ effects: refreshWikilinksEffect.of(null) });
}

const CODE_NODES = new Set(["FencedCode", "CodeBlock", "InlineCode"]);

function inCode(state: EditorState, pos: number): boolean {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) {
    if (CODE_NODES.has(n.name)) return true;
  }
  return false;
}

/** The wikilink covering pos (ends inclusive), with doc offsets; null outside links and in code. */
export function wikilinkAt(state: EditorState, pos: number): WikilinkRef | null {
  const line = state.doc.lineAt(pos);
  if (!line.text.includes("[[")) return null;
  for (const link of parseWikilinks(line.text)) {
    const from = line.from + link.from;
    const to = line.from + link.to;
    if (pos >= from && pos <= to) return inCode(state, from) ? null : { ...link, from, to };
  }
  return null;
}

/**
 * Adds wikilink marks for one line: hides `[[`, `target|` (when aliased) and `]]` unless the
 * selection touches the link. Fenced code is skipped by the caller; parseWikilinks skips inline code.
 */
export function pushWikilinkDecorations(
  out: Range<Decoration>[],
  line: { readonly from: number; readonly text: string },
  host: WikilinkHost | null,
  touches: (from: number, to: number) => boolean,
): void {
  if (!line.text.includes("[[")) return;
  for (const link of parseWikilinks(line.text)) {
    const start = line.text[link.from] === "!" ? link.from + 1 : link.from;
    const from = line.from + start;
    const to = line.from + link.to;
    const missing = host !== null && !host.isResolved(link.target);
    out.push(
      Decoration.mark({
        class: missing ? "ink-wikilink ink-wikilink-missing" : "ink-wikilink",
      }).range(from, to),
    );
    if (touches(from, to)) continue;
    const pipe = link.alias ? line.text.indexOf("|", start) : -1;
    out.push(Decoration.replace({}).range(from, pipe >= 0 ? line.from + pipe + 1 : from + 2));
    out.push(Decoration.replace({}).range(to - 2, to));
  }
}

function openLink(view: EditorView, pos: number, newTab: boolean): boolean {
  const host = view.state.facet(wikilinkHostFacet);
  const link = host && wikilinkAt(view.state, pos);
  if (!host || !link) return false;
  host.open(link.target, { newTab });
  return true;
}

/** Mod-Enter: opens the wikilink under the cursor; false elsewhere so other bindings run. */
export const openWikilinkAtCursor = (view: EditorView): boolean =>
  openLink(view, view.state.selection.main.head, false);

/** Replaces the typed query with `name]]`, reusing a `]]` already after the cursor. */
export function wikilinkInsertSpec(
  state: EditorState,
  name: string,
  from: number,
  to: number,
): TransactionSpec {
  const after = state.sliceDoc(to, to + 2);
  // Inside an existing `[[x|alias]]` or `[[x#h]]`: replace only the target.
  const close = after[0] === "|" || after[0] === "#" ? "" : "]]";
  const end = after === "]]" ? to + 2 : to;
  return {
    changes: { from, to: end, insert: `${name}${close}` },
    selection: { anchor: from + name.length + close.length },
    userEvent: "input.complete",
  };
}

const QUERY = /^[^[\]|#\n]*$/;

export function wikilinkCompletions(ctx: CompletionContext): CompletionResult | null {
  const host = ctx.state.facet(wikilinkHostFacet);
  const typed = ctx.matchBefore(/\[\[[^[\]|#\n]*$/);
  if (!host || !typed || inCode(ctx.state, typed.from)) return null;
  const apply = (view: EditorView, completion: Completion, from: number, to: number) => {
    view.dispatch({
      ...wikilinkInsertSpec(view.state, completion.label, from, to),
      annotations: pickedCompletion.of(completion),
    });
  };
  return {
    from: typed.from + 2,
    options: host.names().map((n) => ({ label: n.name, detail: n.detail, type: "file", apply })),
    validFor: QUERY,
  };
}

const wikilinkClick = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0) return false;
    if (!view.state.facet(readingModeFacet) && !(event.ctrlKey || event.metaKey)) return false;
    // The mark's own DOM node, not posAtCoords: hidden brackets and line-end clicks map badly.
    // +1: the span start can equal the previous link's end in `[[a]][[b]]`.
    const el = (event.target as Element | null)?.closest?.(".ink-wikilink");
    if (!el || !openLink(view, view.posAtDOM(el) + 1, event.shiftKey)) return false;
    event.preventDefault();
    return true;
  },
});

/** Markdown-only: the host facet, click-to-open and `[[` autocomplete. */
export function wikilinkExtensions(host: WikilinkHost | undefined): Extension {
  if (!host) return [];
  return [
    wikilinkHostFacet.of(host),
    wikilinkClick,
    autocompletion({ override: [wikilinkCompletions] }),
  ];
}
