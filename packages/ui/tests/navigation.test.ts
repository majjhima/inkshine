import { describe, expect, it } from "vitest";
import {
  EMPTY_NAV_HISTORY,
  findHeadingLineInText,
  pushNavHistory,
  slugifyHeading,
  stepNavBack,
  stepNavForward,
} from "../src/lib/navigation.ts";

describe("navigation helpers", () => {
  it("slugifies headings with inline markdown formatting", () => {
    expect(slugifyHeading("Common coding languages + optional Vim & Word Wrap")).toBe(
      "common-coding-languages-optional-vim-word-wrap",
    );
    expect(slugifyHeading("Using `@replit/codemirror-vim` in **Inkshine**")).toBe(
      "using-replitcodemirror-vim-in-inkshine",
    );
    expect(slugifyHeading("[Docs](docs/features.md) & `API`")).toBe("docs-api");
  });

  it("finds heading line numbers while ignoring fenced code blocks and handling duplicates", () => {
    const doc = [
      "# Top",
      "",
      "```markdown",
      "## Overview",
      "```",
      "",
      "## Overview",
      "Body 1",
      "",
      "### `Code` Section",
      "",
      "## Overview",
      "Body 2",
    ].join("\n");

    expect(findHeadingLineInText(doc, "#overview")).toBe(7);
    expect(findHeadingLineInText(doc, "overview-1")).toBe(12);
    expect(findHeadingLineInText(doc, "#code-section")).toBe(10);
    expect(findHeadingLineInText(doc, "#missing")).toBeNull();
  });

  it("tracks back and forward history across sections and files", () => {
    const aTop = { filePath: "/ws/a.md", line: 1, col: 1, scrollTop: 0 };
    const aSection = { filePath: "/ws/a.md", line: 45, col: 1, scrollTop: 820 };
    const bTop = { filePath: "/ws/b.md", line: 1, col: 1, scrollTop: 0 };

    // Jump from a.md:1 -> a.md:45
    let hist = pushNavHistory(EMPTY_NAV_HISTORY, aTop, { filePath: "/ws/a.md", line: 45 });
    expect(hist.back).toEqual([aTop]);
    expect(hist.forward).toEqual([]);

    // Jump from a.md:45 -> b.md:1
    hist = pushNavHistory(hist, aSection, { filePath: "/ws/b.md", line: 1 });
    expect(hist.back).toEqual([aTop, aSection]);

    // Step back from b.md:1 -> a.md:45
    const back1 = stepNavBack(hist, bTop);
    expect(back1.target).toEqual(aSection);
    expect(back1.nextState.back).toEqual([aTop]);
    expect(back1.nextState.forward).toEqual([bTop]);

    // Step back again -> a.md:1
    const back2 = stepNavBack(back1.nextState, aSection);
    expect(back2.target).toEqual(aTop);
    expect(back2.nextState.back).toEqual([]);
    expect(back2.nextState.forward).toEqual([bTop, aSection]);

    // Step forward -> a.md:45
    const fwd1 = stepNavForward(back2.nextState, aTop);
    expect(fwd1.target).toEqual(aSection);
    expect(fwd1.nextState.back).toEqual([aTop]);
    expect(fwd1.nextState.forward).toEqual([bTop]);

    // New navigation clears forward stack
    const branched = pushNavHistory(fwd1.nextState, aSection, { filePath: "/ws/c.md", line: 1 });
    expect(branched.forward).toEqual([]);
    expect(branched.back).toEqual([aTop, aSection]);
  });
});
