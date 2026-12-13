import { type EditorView, WidgetType } from "@codemirror/view";
import katex from "katex";

export interface InlineMathMatch {
  readonly from: number;
  readonly to: number;
  readonly latex: string;
}

const katexCache = new Map<string, string>();

export function renderLatexToHtml(latex: string, displayMode: boolean): string {
  const key = `${displayMode ? "D" : "I"}:${latex}`;
  const cached = katexCache.get(key);
  if (cached !== undefined) return cached;

  const html = katex.renderToString(latex, {
    displayMode,
    throwOnError: false,
    strict: false,
    trust: false,
    output: "htmlAndMathml",
  });
  if (katexCache.size > 1000) katexCache.clear();
  katexCache.set(key, html);
  return html;
}

/**
 * Finds inline `$...$` LaTeX spans on a single line while ignoring:
 * - backtick inline code spans
 * - escaped `\$`
 * - `$$` display delimiters
 * - currency patterns like `$5 and $10` (opening `$` followed by space, or closing `$` followed by digit)
 */
export function findInlineMathMatches(lineText: string): InlineMathMatch[] {
  if (!lineText.includes("$")) return [];
  const matches: InlineMathMatch[] = [];
  const len = lineText.length;
  let i = 0;

  while (i < len) {
    const ch = lineText[i];
    // Skip inline code spans
    if (ch === "`") {
      let ticks = 1;
      while (i + ticks < len && lineText[i + ticks] === "`") ticks += 1;
      const closeIdx = lineText.indexOf("`".repeat(ticks), i + ticks);
      if (closeIdx >= 0) {
        i = closeIdx + ticks;
        continue;
      }
      i += ticks;
      continue;
    }

    // Skip escaped characters
    if (ch === "\\" && i + 1 < len) {
      i += 2;
      continue;
    }

    // Skip `$$` (handled as display math)
    if (ch === "$" && lineText[i + 1] === "$") {
      i += 2;
      continue;
    }

    if (ch === "$") {
      const next = lineText[i + 1];
      if (!next || /\s/.test(next)) {
        i += 1;
        continue;
      }
      let j = i + 1;
      let foundClose = -1;
      while (j < len) {
        if (lineText[j] === "\\" && j + 1 < len) {
          j += 2;
          continue;
        }
        if (lineText[j] === "`") break;
        if (lineText[j] === "$") {
          if (lineText[j + 1] === "$") break;
          const prev = lineText[j - 1];
          const after = lineText[j + 1];
          if (prev && !/\s/.test(prev) && (!after || !/\d/.test(after))) {
            foundClose = j;
            break;
          }
        }
        j += 1;
      }

      if (foundClose > i + 1) {
        const latex = lineText.slice(i + 1, foundClose);
        matches.push({ from: i, to: foundClose + 1, latex });
        i = foundClose + 1;
        continue;
      }
    }

    i += 1;
  }

  return matches;
}

export class MathInlineWidget extends WidgetType {
  constructor(
    readonly latex: string,
    readonly revealPos: number,
  ) {
    super();
  }

  eq(other: MathInlineWidget): boolean {
    return other.latex === this.latex && other.revealPos === this.revealPos;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = "ink-math-inline";
    span.dataset.widget = "math-inline";
    span.innerHTML = renderLatexToHtml(this.latex, false);
    span.addEventListener("mousedown", (event) => {
      if (view.state.readOnly) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: this.revealPos } });
      view.focus();
    });
    return span;
  }
}

export class MathBlockWidget extends WidgetType {
  constructor(
    readonly latex: string,
    readonly revealPos: number,
  ) {
    super();
  }

  override get estimatedHeight(): number {
    return 64;
  }

  eq(other: MathBlockWidget): boolean {
    return other.latex === this.latex && other.revealPos === this.revealPos;
  }

  toDOM(view: EditorView): HTMLElement {
    const div = document.createElement("div");
    div.className = "ink-math-block";
    div.dataset.widget = "math-block";
    div.innerHTML = renderLatexToHtml(this.latex, true);
    div.addEventListener("mousedown", (event) => {
      if (view.state.readOnly) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: this.revealPos } });
      view.focus();
    });
    return div;
  }
}
