import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  blockPreviewExtensions,
  blockWidgetsField,
  findInlineMathMatches,
  renderLatexToHtml,
} from "../src/index.ts";

describe("KaTeX math rendering", () => {
  it("finds inline math spans while ignoring currency, inline code, and escaped dollars", () => {
    expect(findInlineMathMatches("Einstein wrote $E = mc^2$ in 1905.")).toEqual([
      { from: 15, to: 25, latex: "E = mc^2" },
    ]);
    expect(findInlineMathMatches("It costs $5 and $10 today.")).toEqual([]);
    expect(findInlineMathMatches("Use `$x + y$` in code and \\$x\\$ escaped.")).toEqual([]);
    expect(findInlineMathMatches("Two: $a + b$ and $\\alpha^2$.")).toEqual([
      { from: 5, to: 12, latex: "a + b" },
      { from: 17, to: 27, latex: "\\alpha^2" },
    ]);
  });

  it("renders LaTeX cleanly with KaTeX", () => {
    const html = renderLatexToHtml("E = mc^2", false);
    expect(html).toContain("katex");
    expect(html).toContain("mc");
  });

  it("folds multi-line and single-line display math blocks and unfolds when cursor enters", () => {
    const doc = [
      "# Math",
      "",
      "$$",
      "\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}",
      "$$",
      "",
      "$$a^2 + b^2 = c^2$$",
      "",
    ].join("\n");

    const stateAtTop = EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [blockPreviewExtensions()],
    });
    const fieldAtTop = stateAtTop.field(blockWidgetsField);
    expect(fieldAtTop.spans).toHaveLength(2);
    expect(stateAtTop.doc.toString()).toBe(doc);

    // Placing cursor inside the first display math block unfolds only that block
    const insideFirst = doc.indexOf("\\int");
    const stateInside = EditorState.create({
      doc,
      selection: { anchor: insideFirst },
      extensions: [blockPreviewExtensions()],
    });
    expect(stateInside.field(blockWidgetsField).spans).toHaveLength(1);
    expect(stateInside.doc.toString()).toBe(doc);
  });
});
