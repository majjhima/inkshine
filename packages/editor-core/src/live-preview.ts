import { syntaxTree } from "@codemirror/language";
import type { Range } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { readingModeFacet } from "./block-widgets.ts";
import { extractMarkdownLinkHref, findBareUrls, openLinkFacet } from "./links.ts";
import { MathInlineWidget, findInlineMathMatches } from "./math.ts";
import {
  type TableCellSpan,
  detectFrontmatterRange,
  mapRenderedCellOffsetToRaw,
  parseAlignmentRow,
  splitTableRow,
  splitTableRowWithOffsets,
} from "./parsers.ts";
import { pushWikilinkDecorations, refreshWikilinksEffect, wikilinkHostFacet } from "./wikilinks.ts";

function appendInlineFormatted(
  container: HTMLElement,
  text: string,
  depth = 0,
  onOpenLink?: ((href: string) => void) | null,
) {
  if (depth > 4) {
    container.append(document.createTextNode(text));
    return;
  }
  const tokenRegex = /(\*\*[^*]+\*\*|~~[^~]+~~|==[^=]+==|\[[^\]]+\]\([^)]+\)|`[^`]+`|\*[^*]+\*)/g;
  let lastIndex = 0;
  for (const match of text.matchAll(tokenRegex)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      container.append(document.createTextNode(text.slice(lastIndex, idx)));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      const el = document.createElement("strong");
      appendInlineFormatted(el, token.slice(2, -2), depth + 1, onOpenLink);
      container.append(el);
    } else if (token.startsWith("~~") && token.endsWith("~~")) {
      const el = document.createElement("del");
      appendInlineFormatted(el, token.slice(2, -2), depth + 1, onOpenLink);
      container.append(el);
    } else if (token.startsWith("==") && token.endsWith("==")) {
      const el = document.createElement("mark");
      appendInlineFormatted(el, token.slice(2, -2), depth + 1, onOpenLink);
      container.append(el);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      const el = document.createElement("code");
      el.textContent = token.slice(1, -1);
      container.append(el);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      const el = document.createElement("em");
      appendInlineFormatted(el, token.slice(1, -1), depth + 1, onOpenLink);
      container.append(el);
    } else if (token.startsWith("[")) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch) {
        const el = document.createElement("a");
        el.className = "ink-link";
        appendInlineFormatted(el, linkMatch[1] ?? "", depth + 1, onOpenLink);
        const href = (linkMatch[2] ?? "#").trim();
        el.href = /^https?:\/\//i.test(href) ? href : "#";
        el.dataset.href = href;
        el.title = href;
        el.target = "_blank";
        el.rel = "noopener noreferrer";
        el.addEventListener("mousedown", (e) => e.stopPropagation());
        el.addEventListener("click", (e) => {
          if (onOpenLink && href && href !== "#") {
            e.preventDefault();
            e.stopPropagation();
            onOpenLink(href);
          }
        });
        container.append(el);
      } else {
        container.append(document.createTextNode(token));
      }
    }
    lastIndex = idx + token.length;
  }
  if (lastIndex < text.length) {
    container.append(document.createTextNode(text.slice(lastIndex)));
  }
}

function stripInlineMarksForWidth(text: string): number {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*~=`]/g, "")
    .trim().length;
}

/**
 * Computes consistent CSS grid column tracks across all rows of a Markdown table
 * so per-row rendered widgets align vertically to the pixel.
 */
export function computeTableGridTemplate(
  doc: EditorView["state"]["doc"],
  tableFrom: number,
  tableTo: number,
  colCount: number,
): string {
  const weights = new Array<number>(colCount).fill(8);
  const startLn = doc.lineAt(tableFrom).number;
  const endLn = Math.min(doc.lineAt(tableTo).number, startLn + 120);

  for (let ln = startLn; ln <= endLn; ln += 1) {
    if (ln === startLn + 1) continue; // separator row
    const cells = splitTableRow(doc.line(ln).text);
    for (let c = 0; c < colCount; c += 1) {
      const len = stripInlineMarksForWidth(cells[c] ?? "");
      const current = weights[c] ?? 8;
      if (len > current) weights[c] = Math.min(len, 56);
    }
  }

  return weights.map((w) => `minmax(64px, ${Math.max(8, w)}fr)`).join(" ");
}

function getRenderedTextOffsetInCell(
  cellEl: HTMLElement,
  clientX: number,
  clientY: number,
): number {
  const docAny = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (
      x: number,
      y: number,
    ) => { startContainer: Node; startOffset: number } | null;
  };

  let hitNode: Node | null = null;
  let hitOffset = 0;

  if (typeof docAny.caretPositionFromPoint === "function") {
    const pos = docAny.caretPositionFromPoint(clientX, clientY);
    if (pos) {
      hitNode = pos.offsetNode;
      hitOffset = pos.offset;
    }
  } else if (typeof docAny.caretRangeFromPoint === "function") {
    const range = docAny.caretRangeFromPoint(clientX, clientY);
    if (range) {
      hitNode = range.startContainer;
      hitOffset = range.startOffset;
    }
  }

  if (!hitNode || !cellEl.contains(hitNode)) {
    const rect = cellEl.getBoundingClientRect();
    return clientX >= rect.left + rect.width / 2 ? (cellEl.textContent?.length ?? 0) : 0;
  }

  try {
    const preRange = document.createRange();
    preRange.selectNodeContents(cellEl);
    preRange.setEnd(hitNode, hitOffset);
    return preRange.toString().length;
  } catch {
    return 0;
  }
}

class TableRowWidget extends WidgetType {
  constructor(
    readonly cells: readonly TableCellSpan[],
    readonly alignments: readonly ("left" | "center" | "right" | null)[],
    readonly gridTemplate: string,
    readonly isHeader: boolean,
    readonly isLastRow: boolean,
    readonly lineFrom: number,
    readonly rawLine: string,
  ) {
    super();
  }

  eq(other: TableRowWidget): boolean {
    return (
      other.rawLine === this.rawLine &&
      other.gridTemplate === this.gridTemplate &&
      other.isHeader === this.isHeader &&
      other.isLastRow === this.isLastRow &&
      other.lineFrom === this.lineFrom
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const row = document.createElement("div");
    row.className = `ink-table-row${this.isHeader ? " ink-table-row-header" : ""}${
      this.isLastRow ? " ink-table-row-last" : ""
    }`;
    row.dataset.widget = this.isHeader ? "table-header-row" : "table-body-row";
    row.style.gridTemplateColumns = this.gridTemplate;

    const openLink = view.state.facet(openLinkFacet);
    const colCount = Math.max(this.alignments.length, this.cells.length);
    for (let idx = 0; idx < colCount; idx += 1) {
      const cell = document.createElement("div");
      cell.className = "ink-table-cell";
      cell.dataset.colIndex = String(idx);
      const align = this.alignments[idx];
      if (align) cell.style.textAlign = align;
      const span = this.cells[idx];
      appendInlineFormatted(cell, span?.text ?? "", 0, openLink);

      cell.addEventListener("mousedown", (event) => {
        if (view.state.facet(readingModeFacet)) return;
        if ((event.target as HTMLElement | null)?.closest("a")) return;
        event.preventDefault();
        event.stopPropagation();

        let anchor = this.lineFrom;
        if (span) {
          const renderedOffset = getRenderedTextOffsetInCell(cell, event.clientX, event.clientY);
          const rawCellSlice = this.rawLine.slice(span.rawStart, span.rawEnd);
          const mappedInCell = mapRenderedCellOffsetToRaw(rawCellSlice, renderedOffset);
          anchor = this.lineFrom + span.rawStart + mappedInCell;
        }
        const clamped = Math.max(
          this.lineFrom,
          Math.min(anchor, this.lineFrom + this.rawLine.length),
        );
        view.dispatch({ selection: { anchor: clamped } });
        view.focus();
      });

      row.append(cell);
    }

    row.addEventListener("mousedown", (event) => {
      if (view.state.facet(readingModeFacet)) return;
      if ((event.target as HTMLElement | null)?.closest("a")) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: this.lineFrom } });
      view.focus();
    });

    return row;
  }
}

class CodeFenceHeaderWidget extends WidgetType {
  constructor(
    readonly languageLabel: string,
    readonly codeText: string,
    readonly lineFrom: number,
  ) {
    super();
  }

  eq(other: CodeFenceHeaderWidget): boolean {
    return (
      other.languageLabel === this.languageLabel &&
      other.codeText === this.codeText &&
      other.lineFrom === this.lineFrom
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const bar = document.createElement("span");
    bar.className = "ink-code-fence-header";
    bar.dataset.widget = "code-fence-header";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ink-code-copy-chip";
    btn.title = "Copy code block";
    const defaultLabel = this.languageLabel || "text";
    btn.textContent = defaultLabel;

    btn.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void navigator.clipboard?.writeText(this.codeText).then(() => {
        btn.textContent = "Copied ✓";
        btn.classList.add("copied");
        setTimeout(() => {
          btn.textContent = defaultLabel;
          btn.classList.remove("copied");
        }, 1400);
      });
    });

    bar.append(btn);
    bar.addEventListener("mousedown", (event) => {
      if (view.state.facet(readingModeFacet)) return;
      if (event.target === btn) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: this.lineFrom } });
      view.focus();
    });
    return bar;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly pos: number,
  ) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked && other.pos === this.pos;
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = this.checked;
    input.className = "ink-task-checkbox";
    input.setAttribute("aria-label", this.checked ? "Completed task" : "Open task");
    input.addEventListener("mousedown", (e) => e.preventDefault());
    input.addEventListener("change", () => {
      if (view.state.facet(readingModeFacet)) return;
      view.dispatch({
        changes: { from: this.pos, to: this.pos + 3, insert: this.checked ? "[ ]" : "[x]" },
      });
    });
    return input;
  }
}

function pushSafeInlineReplace(
  decorations: Range<Decoration>[],
  doc: EditorView["state"]["doc"],
  from: number,
  to: number,
  spec: Parameters<typeof Decoration.replace>[0] = {},
) {
  if (from >= to || from < 0 || to > doc.length) return;
  if (doc.lineAt(from).number !== doc.lineAt(to).number) return;
  decorations.push(Decoration.replace(spec).range(from, to));
}

function activeLineNumbers(view: EditorView): Set<number> {
  const active = new Set<number>();
  if (view.state.facet(readingModeFacet)) return active;
  for (const range of view.state.selection.ranges) {
    const startLine = view.state.doc.lineAt(range.from).number;
    const endLine = view.state.doc.lineAt(range.to).number;
    for (let ln = startLine; ln <= endLine; ln += 1) {
      active.add(ln);
    }
  }
  return active;
}

function selectionTouchesRange(view: EditorView, from: number, to: number): boolean {
  if (view.state.facet(readingModeFacet)) return false;
  for (const range of view.state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

function buildViewportInlineDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const doc = state.doc;
  const activeLines = activeLineNumbers(view);
  const fm = detectFrontmatterRange(doc);
  const decorations: Range<Decoration>[] = [];
  const tree = syntaxTree(state);
  const visitedTables = new Set<number>();
  const visitedFences = new Set<number>();
  const wikilinkHost = state.facet(wikilinkHostFacet);
  const skipHighlightRanges: Array<{ from: number; to: number }> = [];
  const linkRanges: Array<{ from: number; to: number }> = [];
  if (fm) skipHighlightRanges.push({ from: fm.from, to: fm.to });

  for (const { from, to } of view.visibleRanges) {
    const vpStartLn = doc.lineAt(from).number;
    const vpEndLn = doc.lineAt(to).number;

    tree.iterate({
      from,
      to,
      enter(node) {
        if (fm && node.name !== "Document" && node.from < fm.to) return false;

        if (node.name === "Table") {
          skipHighlightRanges.push({ from: node.from, to: node.to });
          if (visitedTables.has(node.from)) return false;
          visitedTables.add(node.from);

          const tableStartLn = doc.lineAt(node.from).number;
          const tableEndLn = doc.lineAt(node.to).number;
          if (tableEndLn - tableStartLn < 1) return false;

          const sepLine = doc.line(tableStartLn + 1);
          const alignments = parseAlignmentRow(sepLine.text);
          if (!alignments) return false;

          const headerCells = splitTableRow(doc.line(tableStartLn).text);
          const colCount = Math.max(alignments.length, headerCells.length);
          const gridTemplate = computeTableGridTemplate(doc, node.from, node.to, colCount);

          const renderStart = Math.max(tableStartLn, vpStartLn);
          const renderEnd = Math.min(tableEndLn, vpEndLn);

          for (let ln = renderStart; ln <= renderEnd; ln += 1) {
            const line = doc.line(ln);
            const isActive = activeLines.has(ln);

            if (ln === tableStartLn + 1) {
              // Separator line: collapse cleanly when inactive, reveal raw alignment row when focused
              if (!isActive) {
                decorations.push(Decoration.line({ class: "ink-table-sep-line" }).range(line.from));
                pushSafeInlineReplace(decorations, doc, line.from, line.to);
              } else {
                decorations.push(
                  Decoration.line({ class: "ink-table-raw-active" }).range(line.from),
                );
              }
              continue;
            }

            if (isActive) {
              decorations.push(Decoration.line({ class: "ink-table-raw-active" }).range(line.from));
            } else {
              const cells = splitTableRowWithOffsets(line.text);
              const isHeader = ln === tableStartLn;
              const isLastRow = ln === tableEndLn;
              decorations.push(Decoration.line({ class: "ink-table-line" }).range(line.from));
              pushSafeInlineReplace(decorations, doc, line.from, line.to, {
                widget: new TableRowWidget(
                  cells,
                  alignments,
                  gridTemplate,
                  isHeader,
                  isLastRow,
                  line.from,
                  line.text,
                ),
              });
            }
          }
          return false;
        }

        if (node.name.startsWith("ATXHeading")) {
          const level = node.name.slice("ATXHeading".length);
          const line = doc.lineAt(node.from);
          decorations.push(
            Decoration.line({ class: `ink-heading ink-h${level}` }).range(line.from),
          );
          if (!activeLines.has(line.number)) {
            const mark = node.node.getChild("HeaderMark");
            if (mark) {
              const hideTo =
                doc.sliceString(mark.to, Math.min(mark.to + 1, line.to)) === " "
                  ? mark.to + 1
                  : mark.to;
              pushSafeInlineReplace(decorations, doc, mark.from, hideTo);
            }
          }
          return undefined;
        }

        if (node.name === "Blockquote") {
          const startLn = doc.lineAt(Math.max(node.from, from)).number;
          const endLn = doc.lineAt(Math.min(node.to, to)).number;
          for (let ln = startLn; ln <= endLn; ln += 1) {
            decorations.push(Decoration.line({ class: "ink-blockquote" }).range(doc.line(ln).from));
          }
          return undefined;
        }

        if (node.name === "QuoteMark") {
          const line = doc.lineAt(node.from);
          if (!activeLines.has(line.number)) {
            const hideTo =
              doc.sliceString(node.to, Math.min(node.to + 1, line.to)) === " "
                ? node.to + 1
                : node.to;
            pushSafeInlineReplace(decorations, doc, node.from, hideTo);
          }
          return false;
        }

        if (node.name === "HorizontalRule") {
          const line = doc.lineAt(node.from);
          decorations.push(Decoration.line({ class: "ink-hr-line" }).range(line.from));
          if (!activeLines.has(line.number)) {
            pushSafeInlineReplace(decorations, doc, line.from, line.to);
          }
          return false;
        }

        if (node.name === "StrongEmphasis") {
          decorations.push(Decoration.mark({ class: "ink-strong" }).range(node.from, node.to));
          return undefined;
        }
        if (node.name === "Emphasis") {
          decorations.push(Decoration.mark({ class: "ink-em" }).range(node.from, node.to));
          return undefined;
        }
        if (node.name === "Strikethrough") {
          decorations.push(Decoration.mark({ class: "ink-strike" }).range(node.from, node.to));
          return undefined;
        }
        if (node.name === "InlineCode") {
          decorations.push(Decoration.mark({ class: "ink-inline-code" }).range(node.from, node.to));
          return undefined;
        }

        if (
          node.name === "EmphasisMark" ||
          node.name === "StrikethroughMark" ||
          node.name === "CodeMark"
        ) {
          const line = doc.lineAt(node.from);
          if (!activeLines.has(line.number)) {
            pushSafeInlineReplace(decorations, doc, node.from, node.to);
          }
          return false;
        }

        if (node.name === "Link") {
          // Lezer parses the inside of [[x]] as a Link; the wikilink pass styles it instead.
          if (
            doc.sliceString(node.from - 1, node.from) === "[" &&
            doc.sliceString(node.to, node.to + 1) === "]"
          ) {
            return false;
          }
          const touches = selectionTouchesRange(view, node.from, node.to);
          const raw = doc.sliceString(node.from, node.to);
          const href = extractMarkdownLinkHref(raw);
          const attrs = href
            ? {
                "data-href": href,
                title: view.state.facet(readingModeFacet) ? href : `${href} (Ctrl+Click to open)`,
              }
            : undefined;
          decorations.push(
            Decoration.mark({ class: "ink-link", attributes: attrs }).range(node.from, node.to),
          );
          linkRanges.push({ from: node.from, to: node.to });
          if (!touches && doc.lineAt(node.from).number === doc.lineAt(node.to).number) {
            const closeBracket = raw.lastIndexOf("](");
            if (raw.startsWith("[") && closeBracket > 0) {
              pushSafeInlineReplace(decorations, doc, node.from, node.from + 1);
              pushSafeInlineReplace(decorations, doc, node.from + closeBracket, node.to);
            }
          }
          // Descend into the link label so inline code, bold, italic, and strikethrough render inside links.
          return undefined;
        }

        if (node.name === "TaskMarker") {
          const line = doc.lineAt(node.from);
          if (!activeLines.has(line.number)) {
            const checked = doc.sliceString(node.from, node.to).toLowerCase() === "[x]";
            pushSafeInlineReplace(decorations, doc, node.from, node.to, {
              widget: new CheckboxWidget(checked, node.from),
            });
          }
          return false;
        }

        if (node.name === "CodeBlock") {
          skipHighlightRanges.push({ from: node.from, to: node.to });
          return false;
        }

        if (node.name === "FencedCode") {
          skipHighlightRanges.push({ from: node.from, to: node.to });
          if (visitedFences.has(node.from)) return false;
          visitedFences.add(node.from);

          const openLine = doc.lineAt(node.from);
          const closeLine = doc.lineAt(node.to);
          const info = openLine.text
            .trim()
            .replace(/^`{3,}|^~{3,}/, "")
            .trim();
          if (info.toLowerCase() === "mermaid") return false;

          const hasClosingFence =
            closeLine.number > openLine.number && /^(`{3,}|~{3,})\s*$/.test(closeLine.text.trim());
          const innerStart = Math.min(openLine.to + 1, node.to);
          const innerEnd = hasClosingFence ? Math.max(innerStart, closeLine.from - 1) : node.to;
          const codeText = innerEnd > innerStart ? doc.sliceString(innerStart, innerEnd) : "";

          const startLn = Math.max(openLine.number, vpStartLn);
          const endLn = Math.min(closeLine.number, vpEndLn);

          for (let ln = startLn; ln <= endLn; ln += 1) {
            const line = doc.line(ln);
            const isLineActive = activeLines.has(ln);

            if (ln === openLine.number) {
              if (!isLineActive) {
                decorations.push(
                  Decoration.line({ class: "ink-code-block-line ink-code-fence-open" }).range(
                    line.from,
                  ),
                );
                pushSafeInlineReplace(decorations, doc, line.from, line.to, {
                  widget: new CodeFenceHeaderWidget(info, codeText, line.from),
                });
              } else {
                decorations.push(
                  Decoration.line({ class: "ink-code-block-line ink-code-fence-open" }).range(
                    line.from,
                  ),
                );
              }
            } else if (hasClosingFence && ln === closeLine.number) {
              if (!isLineActive) {
                decorations.push(
                  Decoration.line({
                    class: "ink-code-block-line ink-code-fence-close-hidden",
                  }).range(line.from),
                );
                pushSafeInlineReplace(decorations, doc, line.from, line.to);
              } else {
                decorations.push(
                  Decoration.line({ class: "ink-code-block-line ink-code-fence-close" }).range(
                    line.from,
                  ),
                );
              }
            } else {
              decorations.push(Decoration.line({ class: "ink-code-block-line" }).range(line.from));
            }
          }
          return false;
        }

        return undefined;
      },
    });

    for (let ln = vpStartLn; ln <= vpEndLn; ln += 1) {
      const line = doc.line(ln);
      const insideSkipped = skipHighlightRanges.some((r) => line.from >= r.from && line.to <= r.to);
      if (insideSkipped) continue;
      const isLineActive = activeLines.has(ln);

      for (const m of line.text.matchAll(/==([^=\n]+)==/g)) {
        const idx = m.index ?? 0;
        const mFrom = line.from + idx;
        const mTo = mFrom + m[0].length;
        decorations.push(Decoration.mark({ class: "ink-highlight" }).range(mFrom, mTo));
        if (!isLineActive) {
          pushSafeInlineReplace(decorations, doc, mFrom, mFrom + 2);
          pushSafeInlineReplace(decorations, doc, mTo - 2, mTo);
        }
      }

      for (const m of findInlineMathMatches(line.text)) {
        const mFrom = line.from + m.from;
        const mTo = line.from + m.to;
        if (!selectionTouchesRange(view, mFrom, mTo)) {
          pushSafeInlineReplace(decorations, doc, mFrom, mTo, {
            widget: new MathInlineWidget(m.latex, mFrom + 1),
          });
        }
      }

      for (const u of findBareUrls(line.text)) {
        const uFrom = line.from + u.from;
        const uTo = line.from + u.to;
        if (linkRanges.some((r) => uFrom >= r.from && uTo <= r.to)) continue;
        decorations.push(
          Decoration.mark({
            class: "ink-link",
            attributes: {
              "data-href": u.href,
              title: view.state.facet(readingModeFacet) ? u.href : `${u.href} (Ctrl+Click to open)`,
            },
          }).range(uFrom, uTo),
        );
      }

      pushWikilinkDecorations(decorations, line, wikilinkHost, (a, b) =>
        selectionTouchesRange(view, a, b),
      );
    }
  }

  decorations.sort((a, b) => a.from - b.from || a.to - b.to);
  return Decoration.set(decorations, true);
}

export const viewportInlinePreviewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildViewportInlineDecorations(view);
    }

    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.geometryChanged ||
        update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshWikilinksEffect)))
      ) {
        this.decorations = buildViewportInlineDecorations(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);
