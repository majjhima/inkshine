import { syntaxTree } from "@codemirror/language";
import {
  type EditorState,
  Facet,
  type Range,
  StateEffect,
  StateField,
  type Transaction,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { MathBlockWidget } from "./math.ts";
import {
  type FrontmatterRange,
  type ParsedImage,
  detectFrontmatterRange,
  parseStandaloneImageLine,
} from "./parsers.ts";

export const readingModeFacet = Facet.define<boolean, boolean>({
  combine: (vals) => vals.some(Boolean),
});

export const resolveAssetFacet = Facet.define<
  (relativePath: string) => string,
  (relativePath: string) => string
>({
  combine: (vals) => vals[vals.length - 1] ?? ((p) => p),
});

export const themeModeFacet = Facet.define<"dark" | "light", "dark" | "light">({
  combine: (vals) => vals[vals.length - 1] ?? "dark",
});

interface VisibleWindow {
  readonly from: number;
  readonly to: number;
}

export interface FoldedBlockSpan {
  readonly from: number;
  readonly to: number;
  readonly revealPos: number;
}

/**
 * For docs up to FULL_SCAN_THRESHOLD (256 KB), scan the entire document for block widgets
 * (Frontmatter, Mermaid, Standalone Images) so scrolling never adds/removes tall widgets
 * above the viewport and corrupts CM6's heightmap. For huge (>256 KB) files, grow the
 * visited window monotonically so scrolled-past blocks above never vanish on scroll-up.
 */
const FULL_SCAN_THRESHOLD = 262_144;
const WINDOW_PADDING = 4_000;
/** Exported for tests; the view plugin below dispatches it as the viewport moves. */
export const setVisibleWindowEffect = StateEffect.define<VisibleWindow>();

const visibleWindowField = StateField.define<VisibleWindow>({
  create: (state) => ({
    from: 0,
    to:
      state.doc.length <= FULL_SCAN_THRESHOLD
        ? state.doc.length
        : Math.min(state.doc.length, 16_000),
  }),
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setVisibleWindowEffect)) return effect.value;
    }
    const maxLen = tr.newDoc.length;
    if (maxLen <= FULL_SCAN_THRESHOLD) {
      return { from: 0, to: maxLen };
    }
    if (tr.docChanged) {
      return {
        from: Math.min(value.from, maxLen),
        to: Math.min(Math.max(value.to, 16_000), maxLen),
      };
    }
    return value;
  },
});

const syncVisibleWindowPlugin = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      this.scheduleSync(view);
    }

    update(update: ViewUpdate) {
      if (update.viewportChanged || update.geometryChanged) {
        this.scheduleSync(update.view);
      }
    }

    private scheduleSync(view: EditorView) {
      const docLen = view.state.doc.length;
      if (docLen <= FULL_SCAN_THRESHOLD) return;
      const current = view.state.field(visibleWindowField);
      const vp = view.viewport;
      if (vp.from < current.from || vp.to > current.to) {
        // Grow monotonically so blocks above the viewport never disappear when scrolling back up
        const nextFrom = Math.min(current.from, Math.max(0, vp.from - WINDOW_PADDING));
        const nextTo = Math.max(current.to, Math.min(docLen, vp.to + WINDOW_PADDING));
        queueMicrotask(() => {
          if (view.dom.isConnected) {
            view.dispatch({
              effects: setVisibleWindowEffect.of({ from: nextFrom, to: nextTo }),
            });
          }
        });
      }
    }
  },
);

function selectionIntersects(state: EditorState, from: number, to: number): boolean {
  if (state.facet(readingModeFacet)) return false;
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

class FrontmatterWidget extends WidgetType {
  constructor(
    readonly info: FrontmatterRange,
    readonly revealPos: number,
  ) {
    super();
  }

  override get estimatedHeight(): number {
    return 36;
  }

  eq(other: FrontmatterWidget): boolean {
    return (
      other.info.to === this.info.to &&
      other.info.lineCount === this.info.lineCount &&
      other.info.title === this.info.title &&
      other.info.keys.join(",") === this.info.keys.join(",")
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("div");
    el.className = "ink-frontmatter-chip";
    el.dataset.widget = "frontmatter";
    const summary = this.info.title
      ? `Frontmatter · ${this.info.title} (${this.info.keys.length} fields)`
      : `Frontmatter (${this.info.keys.length} fields: ${this.info.keys.slice(0, 4).join(", ")})`;
    el.textContent = summary;
    el.addEventListener("mousedown", (event) => {
      if (view.state.facet(readingModeFacet)) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: this.revealPos } });
      view.focus();
    });
    return el;
  }
}

let lastMermaidTheme: "dark" | "default" | null = null;
let mermaidCounter = 0;
let mermaidModulePromise: Promise<typeof import("mermaid")> | null = null;
const MAX_MERMAID_CACHE_ENTRIES = 96;
const mermaidSvgCache = new Map<string, string>();

function getCachedMermaidSvg(key: string): string | undefined {
  const cached = mermaidSvgCache.get(key);
  if (cached === undefined) return undefined;
  mermaidSvgCache.delete(key);
  mermaidSvgCache.set(key, cached);
  return cached;
}

function setCachedMermaidSvg(key: string, svg: string) {
  mermaidSvgCache.delete(key);
  if (mermaidSvgCache.size >= MAX_MERMAID_CACHE_ENTRIES) {
    const oldest = mermaidSvgCache.keys().next().value;
    if (oldest !== undefined) mermaidSvgCache.delete(oldest);
  }
  mermaidSvgCache.set(key, svg);
}

async function loadMermaid(mode: "dark" | "light") {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import("mermaid");
  }
  const mod = (await mermaidModulePromise).default;
  const desired = mode === "dark" ? "dark" : "default";
  if (lastMermaidTheme !== desired) {
    lastMermaidTheme = desired;
    mod.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: desired,
    });
  }
  return mod;
}

class MermaidPreviewWidget extends WidgetType {
  constructor(
    readonly code: string,
    readonly themeMode: "dark" | "light",
    readonly revealPos: number,
  ) {
    super();
  }

  override get estimatedHeight(): number {
    return 180;
  }

  eq(other: MermaidPreviewWidget): boolean {
    return (
      other.code === this.code &&
      other.themeMode === this.themeMode &&
      other.revealPos === this.revealPos
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const container = document.createElement("div");
    container.className = "ink-mermaid-preview";
    container.dataset.widget = "mermaid";

    container.addEventListener("mousedown", (event) => {
      if (view.state.facet(readingModeFacet)) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: this.revealPos } });
      view.focus();
    });

    const cacheKey = `${this.themeMode}:${this.code}`;
    const cachedSvg = getCachedMermaidSvg(cacheKey);
    if (cachedSvg !== undefined) {
      this.applyResult(container, { ok: true, svg: cachedSvg });
      return container;
    }

    container.textContent = "Rendering Mermaid diagram…";
    const renderId = `ink-mmd-${++mermaidCounter}`;
    loadMermaid(this.themeMode)
      .then((mmd) => mmd.render(renderId, this.code))
      .then(({ svg }) => {
        setCachedMermaidSvg(cacheKey, svg);
        this.applyResult(container, { ok: true, svg });
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.applyResult(container, { ok: false, error: message });
      });

    return container;
  }

  private applyResult(
    container: HTMLElement,
    res: { ok: true; svg: string } | { ok: false; error: string },
  ) {
    container.textContent = "";
    if (res.ok) {
      container.dataset.mermaidState = "rendered";
      const parser = new DOMParser();
      const parsed = parser.parseFromString(res.svg, "image/svg+xml");
      const svgEl = parsed.documentElement;
      if (svgEl.tagName.toLowerCase() === "svg") {
        container.append(document.importNode(svgEl, true));
      } else {
        container.dataset.mermaidState = "error";
        container.textContent = "Mermaid render produced invalid SVG";
      }
    } else {
      container.dataset.mermaidState = "error";
      container.classList.add("ink-mermaid-error");
      const title = document.createElement("div");
      title.className = "ink-mermaid-error-title";
      title.textContent = "Mermaid syntax error (click or press Ctrl+Enter to edit raw block)";
      const detail = document.createElement("pre");
      detail.textContent = res.error.slice(0, 220);
      container.append(title, detail);
    }
  }
}

class ImagePreviewWidget extends WidgetType {
  constructor(
    readonly image: ParsedImage,
    readonly resolvedUrl: string,
    readonly revealPos: number,
  ) {
    super();
  }

  override get estimatedHeight(): number {
    return 140;
  }

  eq(other: ImagePreviewWidget): boolean {
    return (
      other.resolvedUrl === this.resolvedUrl &&
      other.image.alt === this.image.alt &&
      other.revealPos === this.revealPos
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const figure = document.createElement("figure");
    figure.className = "ink-image-preview";
    figure.dataset.widget = "image";

    const img = document.createElement("img");
    img.src = this.resolvedUrl;
    img.alt = this.image.alt;
    if (this.image.title) img.title = this.image.title;
    img.addEventListener("error", () => {
      figure.dataset.imageState = "missing";
      img.remove();
      const fallback = document.createElement("span");
      fallback.className = "ink-image-missing";
      fallback.textContent = `Missing image: ${this.image.src}`;
      figure.append(fallback);
    });
    img.addEventListener("load", () => {
      figure.dataset.imageState = "loaded";
    });
    figure.append(img);

    if (this.image.alt) {
      const cap = document.createElement("figcaption");
      cap.textContent = this.image.alt;
      figure.append(cap);
    }

    figure.addEventListener("mousedown", (event) => {
      if (view.state.facet(readingModeFacet)) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: this.revealPos } });
      view.focus();
    });
    return figure;
  }
}

// A block that can fold into a widget. Found by scanning; whether it is folded depends only on the selection.
interface BlockCandidate {
  readonly from: number;
  readonly to: number;
  readonly revealPos: number;
  readonly widget: WidgetType;
}

interface BlockFieldState {
  readonly candidates: readonly BlockCandidate[];
  readonly decorations: DecorationSet;
  readonly spans: readonly FoldedBlockSpan[];
  // Candidates were only mapped through edits; a full scan is due once typing pauses.
  readonly stale: boolean;
}

/** Exported for tests; the deferred-rescan plugin dispatches it once typing pauses. */
export const rescanEffect = StateEffect.define<null>();
const RESCAN_DELAY_MS = 150;

// Containers whose children can hold tables, code fences or image lines. Everything else is a leaf here.
const DESCEND_INTO = new Set(["Document", "Blockquote", "BulletList", "OrderedList", "ListItem"]);

function scanBlocks(state: EditorState): BlockCandidate[] {
  const windowRange = state.field(visibleWindowField);
  const from = Math.max(0, Math.min(windowRange.from, state.doc.length));
  const to = Math.max(from, Math.min(windowRange.to, state.doc.length));
  const candidates: BlockCandidate[] = [];
  const resolveAsset = state.facet(resolveAssetFacet);
  const themeMode = state.facet(themeModeFacet);

  const fm = detectFrontmatterRange(state.doc);
  if (fm && fm.to >= from && fm.from <= to) {
    const revealPos = Math.min(fm.from + 4, state.doc.length);
    candidates.push({
      from: fm.from,
      to: fm.to,
      revealPos,
      widget: new FrontmatterWidget(fm, revealPos),
    });
  }

  // In document order, so the line walk below can advance one pointer instead of searching.
  const protectedRanges: Array<{ from: number; to: number }> = [];
  if (fm) protectedRanges.push({ from: fm.from, to: fm.to });

  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (fm && node.name !== "Document" && node.from < fm.to) return false;
      if (node.name === "Table") {
        // Tables render per-row in live-preview.ts; here they only shield their lines from image parsing.
        protectedRanges.push({ from: node.from, to: node.to });
        return false;
      }
      if (node.name === "FencedCode") {
        protectedRanges.push({ from: node.from, to: node.to });
        const firstLine = state.doc.lineAt(node.from);
        const info = firstLine.text
          .trim()
          .replace(/^`{3,}|^~{3,}/, "")
          .trim()
          .toLowerCase();
        if (info === "mermaid") {
          const lastLine = state.doc.lineAt(node.to);
          const innerStart = Math.min(firstLine.to + 1, node.to);
          const innerEnd = Math.max(innerStart, lastLine.from);
          const code = state.doc.sliceString(innerStart, innerEnd).trim();
          if (code.length > 0) {
            candidates.push({
              from: node.from,
              to: node.to,
              revealPos: innerStart,
              widget: new MermaidPreviewWidget(code, themeMode, innerStart),
            });
          }
        }
        return false;
      }
      return DESCEND_INTO.has(node.name) ? undefined : false;
    },
  });

  const firstLine = state.doc.lineAt(from);
  let lineFrom = firstLine.from;
  let p = 0;
  let openMath: { from: number; revealPos: number; lines: string[] } | null = null;
  const lines = state.doc.iterLines(firstLine.number, state.doc.lineAt(to).number + 1);
  for (let it = lines.next(); !it.done; it = lines.next()) {
    const text = it.value;
    const lineTo = lineFrom + text.length;
    const thisFrom = lineFrom;
    lineFrom = lineTo + 1;

    while (p < protectedRanges.length && (protectedRanges[p]?.to ?? 0) < thisFrom) p += 1;
    const guard = protectedRanges[p];
    const inProtected = Boolean(guard && thisFrom >= guard.from && lineTo <= guard.to);
    if (inProtected) {
      openMath = null;
      continue;
    }

    const trimmed = text.trim();
    if (openMath) {
      if (trimmed === "$$") {
        const latex = openMath.lines.join("\n").trim();
        if (latex.length > 0) {
          candidates.push({
            from: openMath.from,
            to: lineTo,
            revealPos: openMath.revealPos,
            widget: new MathBlockWidget(latex, openMath.revealPos),
          });
        }
        openMath = null;
      } else {
        openMath.lines.push(text);
      }
      continue;
    }

    if (trimmed === "$$") {
      openMath = { from: thisFrom, revealPos: Math.min(lineTo + 1, state.doc.length), lines: [] };
      continue;
    }

    // Single-line display math: $$ E = mc^2 $$
    if (trimmed.startsWith("$$") && trimmed.endsWith("$$") && trimmed.length > 4) {
      const latex = trimmed.slice(2, -2).trim();
      if (latex.length > 0) {
        candidates.push({
          from: thisFrom,
          to: lineTo,
          revealPos: thisFrom + 2,
          widget: new MathBlockWidget(latex, thisFrom + 2),
        });
      }
      continue;
    }

    if (!text.includes("![")) continue;
    const parsed = parseStandaloneImageLine(text);
    if (parsed) {
      candidates.push({
        from: thisFrom,
        to: lineTo,
        revealPos: thisFrom,
        widget: new ImagePreviewWidget(parsed, resolveAsset(parsed.src), thisFrom),
      });
    }
  }

  candidates.sort((a, b) => a.from - b.from || a.to - b.to);
  return candidates;
}

// Cheap: one pass over the candidates. Runs on every cursor move.
function foldCandidates(
  state: EditorState,
  candidates: readonly BlockCandidate[],
  stale = false,
): BlockFieldState {
  const decorations: Range<Decoration>[] = [];
  const spans: FoldedBlockSpan[] = [];
  for (const c of candidates) {
    if (selectionIntersects(state, c.from, c.to)) continue;
    spans.push({ from: c.from, to: c.to, revealPos: c.revealPos });
    decorations.push(Decoration.replace({ widget: c.widget, block: true }).range(c.from, c.to));
  }
  return { candidates, decorations: Decoration.set(decorations, true), spans, stale };
}

// Shift candidates past an edit; drop any the edit touched (the deferred scan re-finds them).
function mapCandidates(prev: readonly BlockCandidate[], tr: Transaction): BlockCandidate[] {
  const out: BlockCandidate[] = [];
  for (const c of prev) {
    if (tr.changes.touchesRange(c.from, c.to)) continue;
    const from = tr.changes.mapPos(c.from, 1);
    const to = tr.changes.mapPos(c.to, -1);
    // shortcut: the widget keeps its old revealPos until the deferred rescan (<= RESCAN_DELAY_MS).
    out.push({ ...c, from, to, revealPos: tr.changes.mapPos(c.revealPos, 1) });
  }
  return out;
}

const isSmallWindow = (state: EditorState) => {
  const w = state.field(visibleWindowField);
  return w.to - w.from <= FULL_SCAN_THRESHOLD;
};

export const blockWidgetsField = StateField.define<BlockFieldState>({
  create: (state) => foldCandidates(state, scanBlocks(state)),
  update(prev, tr) {
    const full = () => foldCandidates(tr.state, scanBlocks(tr.state));
    if (
      tr.reconfigured ||
      tr.effects.some((e) => e.is(setVisibleWindowEffect) || e.is(rescanEffect))
    ) {
      return full();
    }
    // The parser finishing more of the doc changes the tree too, so that also rescans.
    const treeChanged = syntaxTree(tr.state) !== syntaxTree(tr.startState);
    if (tr.docChanged || treeChanged) {
      // A full scan of a big window per keystroke is too slow (~45 ms at 2.5 MB): defer it.
      if (isSmallWindow(tr.state)) return full();
      const candidates = tr.docChanged ? mapCandidates(prev.candidates, tr) : prev.candidates;
      return foldCandidates(tr.state, candidates, true);
    }
    if (tr.selection) return foldCandidates(tr.state, prev.candidates, prev.stale);
    return prev;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
});

/**
 * Keyboard unfold helper: if the cursor sits adjacent to a folded Mermaid/frontmatter/image block,
 * steps into it to reveal raw Markdown.
 */
export function revealAdjacentBlock(view: EditorView): boolean {
  const field = view.state.field(blockWidgetsField, false);
  if (!field || field.spans.length === 0) return false;

  const head = view.state.selection.main.head;
  const currentLine = view.state.doc.lineAt(head);
  const nextLineStart =
    currentLine.number < view.state.doc.lines
      ? view.state.doc.line(currentLine.number + 1).from
      : -1;
  const prevLineEnd = currentLine.number > 1 ? view.state.doc.line(currentLine.number - 1).to : -1;

  for (const span of field.spans) {
    if (
      (nextLineStart >= 0 && span.from >= currentLine.to && span.from <= nextLineStart + 1) ||
      (prevLineEnd >= 0 && span.to <= currentLine.from && span.to >= prevLineEnd - 1)
    ) {
      view.dispatch({ selection: { anchor: span.revealPos }, scrollIntoView: true });
      return true;
    }
  }
  return false;
}

const deferredRescanPlugin = ViewPlugin.fromClass(
  class {
    timer: ReturnType<typeof setTimeout> | null = null;
    constructor(readonly view: EditorView) {}
    update(update: ViewUpdate) {
      if (!update.state.field(blockWidgetsField).stale) return;
      // Only edits restart the wait; background parse progress on a big doc would otherwise postpone it forever
      if (this.timer && !update.docChanged) return;
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = null;
        if (this.view.dom.isConnected) this.view.dispatch({ effects: rescanEffect.of(null) });
      }, RESCAN_DELAY_MS);
    }
    destroy() {
      if (this.timer) clearTimeout(this.timer);
    }
  },
);

export function blockPreviewExtensions() {
  return [visibleWindowField, syncVisibleWindowPlugin, blockWidgetsField, deferredRescanPlugin];
}
