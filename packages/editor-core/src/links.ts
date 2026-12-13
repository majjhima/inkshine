import { type Extension, Facet } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export type OpenLinkHandler = (href: string) => void;

export const openLinkFacet = Facet.define<OpenLinkHandler | null, OpenLinkHandler | null>({
  combine: (vals) => vals[vals.length - 1] ?? null,
});

/**
 * Extracts the destination target from a Markdown inline link `[label](target "optional title")`.
 */
export function extractMarkdownLinkHref(raw: string): string | null {
  const closeBracket = raw.lastIndexOf("](");
  if (!raw.startsWith("[") || closeBracket < 1 || !raw.endsWith(")")) return null;
  let inner = raw.slice(closeBracket + 2, -1).trim();
  if (!inner) return null;
  if (inner.startsWith("<")) {
    const endAngle = inner.indexOf(">");
    if (endAngle > 1) return inner.slice(1, endAngle).trim();
  }
  // Strip optional title ("..." or '...') separated by whitespace
  const wsIdx = inner.search(/\s/);
  if (wsIdx > 0) inner = inner.slice(0, wsIdx);
  return inner || null;
}

const BARE_URL_RE = /\bhttps?:\/\/[^\s<>()[\]"'`]+/g;

export interface BareUrlMatch {
  readonly from: number;
  readonly to: number;
  readonly href: string;
}

/**
 * Finds bare `http://` or `https://` URLs on a line, trimming trailing sentence punctuation.
 */
export function findBareUrls(lineText: string): BareUrlMatch[] {
  if (!lineText.includes("http://") && !lineText.includes("https://")) return [];
  const out: BareUrlMatch[] = [];
  for (const m of lineText.matchAll(BARE_URL_RE)) {
    const idx = m.index ?? 0;
    let raw = m[0];
    // Trim common trailing prose punctuation that is not part of the URL
    while (raw.length > 8 && /[.,;:!?]$/.test(raw)) {
      raw = raw.slice(0, -1);
    }
    out.push({ from: idx, to: idx + raw.length, href: raw });
  }
  return out;
}

/**
 * Opens the link under the cursor on `Ctrl+Enter` / `Cmd+Enter`.
 */
export function openLinkAtCursor(view: EditorView): boolean {
  const open = view.state.facet(openLinkFacet);
  if (!open) return false;
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  const rel = head - line.from;

  for (const m of line.text.matchAll(/\[[^\]]+\]\([^)]+\)/g)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (rel >= start && rel <= end) {
      const href = extractMarkdownLinkHref(m[0]);
      if (href) {
        open(href);
        return true;
      }
    }
  }
  for (const u of findBareUrls(line.text)) {
    if (rel >= u.from && rel <= u.to) {
      open(u.href);
      return true;
    }
  }
  return false;
}

/**
 * Enables clicking `.ink-link[data-href]` elements:
 * - Plain click in Reading mode (`view.state.readOnly`)
 * - Ctrl+Click (or Cmd+Click) in Live Preview and Raw modes
 */
export function linkClickExtensions(onOpenLink?: OpenLinkHandler): Extension {
  const domHandlers = EditorView.domEventHandlers({
    mousedown(event, view) {
      const el = (event.target as HTMLElement | null)?.closest<HTMLElement>(".ink-link[data-href]");
      if (!el) return false;
      const isReading = view.state.readOnly;
      if (!isReading && !event.ctrlKey && !event.metaKey) return false;
      const href = el.dataset.href;
      const open = view.state.facet(openLinkFacet);
      if (!href || !open) return false;
      event.preventDefault();
      event.stopPropagation();
      open(href);
      return true;
    },
  });

  return [openLinkFacet.of(onOpenLink ?? null), domHandlers];
}
