import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { EditorState, Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  computeTableGridTemplate,
  mapRenderedCellOffsetToRaw,
  parseAlignmentRow,
  parseMarkdownTable,
  splitTableRowWithOffsets,
} from "../src/index.ts";

describe("parseMarkdownTable", () => {
  it("parses header, alignments and body rows", () => {
    const t = parseMarkdownTable("| A | B | C | D |\n|:---|:---:|---:|---|\n| 1 | 2 | 3 | 4 |");
    expect(t).toEqual({
      headers: ["A", "B", "C", "D"],
      alignments: ["left", "center", "right", null],
      rows: [["1", "2", "3", "4"]],
    });
  });

  it("accepts a header-only table and rows without outer pipes or with CRLF", () => {
    expect(parseMarkdownTable("| A | B |\n| --- | --- |")?.rows).toEqual([]);
    expect(parseMarkdownTable("A | B\r\n--- | ---\r\n1 | 2\r\n")?.rows).toEqual([["1", "2"]]);
  });

  it("returns null for non-tables", () => {
    expect(parseMarkdownTable("")).toBeNull();
    expect(parseMarkdownTable("| A | B |")).toBeNull();
    expect(parseMarkdownTable("| A | B |\n| x | y |")).toBeNull();
  });

  it("keeps ragged rows as-is (no padding or truncation)", () => {
    const t = parseMarkdownTable("| A | B |\n| --- | --- |\n| 1 |\n| 1 | 2 | 3 |");
    expect(t?.rows).toEqual([["1"], ["1", "2", "3"]]);
  });

  it("unescapes pipes and preserves unicode cells", () => {
    const t = parseMarkdownTable("| 名前 | 😀 |\n| --- | --- |\n| a \\| b | café |");
    expect(t?.headers).toEqual(["名前", "😀"]);
    expect(t?.rows[0]).toEqual(["a | b", "café"]);
  });

  // BUG: GFM (and the lezer parser that produces the Table node) accept delimiter cells
  // with a single hyphen (`|-|-|`, `:-:`), but parseAlignmentRow requires 3+. Such tables
  // get a Table node yet live-preview bails out and shows them raw.
  it.fails("accepts GFM short delimiter cells like |-|:-:|", () => {
    const src = "| A | B |\n|-|:-:|\n| 1 | 2 |";
    const state = EditorState.create({
      doc: src,
      extensions: markdown({ base: markdownLanguage }),
    });
    let sawTable = false;
    syntaxTree(state).iterate({
      enter: (n) => {
        if (n.name === "Table") sawTable = true;
      },
    });
    expect(sawTable).toBe(true);
    expect(parseAlignmentRow("|-|:-:|")).toEqual([null, "center"]);
  });
});

describe("splitTableRowWithOffsets", () => {
  const slices = (line: string) =>
    splitTableRowWithOffsets(line).map((s) => line.slice(s.rawStart, s.rawEnd));

  it("records trimmed raw offsets for each cell", () => {
    const line = "  |  a  | bb |   ";
    expect(slices(line)).toEqual(["a", "bb"]);
  });

  it("handles empty cells and an empty line", () => {
    expect(splitTableRowWithOffsets("| | x |").map((s) => s.text)).toEqual(["", "x"]);
    expect(splitTableRowWithOffsets("")).toEqual([{ text: "", rawStart: 0, rawEnd: 0 }]);
  });

  it("does not split on escaped pipes, including a trailing one", () => {
    const line = "| a \\| b | c \\|";
    const spans = splitTableRowWithOffsets(line);
    expect(spans.map((s) => s.text)).toEqual(["a | b", "c |"]);
    expect(slices(line)).toEqual(["a \\| b", "c \\|"]);
  });

  it("strips a trailing CR", () => {
    expect(slices("| a | b |\r")).toEqual(["a", "b"]);
  });

  it("offsets are UTF-16 indices matching CodeMirror positions", () => {
    const line = "| 😀 | 日本 | é |";
    expect(slices(line)).toEqual(["😀", "日本", "é"]);
    expect(splitTableRowWithOffsets(line)[1]?.rawStart).toBe(7);
  });
});

describe("computeTableGridTemplate", () => {
  const template = (lines: string[], cols: number) => {
    const doc = Text.of(lines);
    return computeTableGridTemplate(doc, 0, doc.length, cols);
  };

  it("weights columns by the widest rendered cell, ignoring the separator row", () => {
    expect(template(["| a | b |", `| ${"-".repeat(40)} | --- |`, "| twelve chars | x |"], 2)).toBe(
      "minmax(64px, 12fr) minmax(64px, 8fr)",
    );
  });

  it("measures rendered text, not markup", () => {
    expect(
      template(["| **abcdefghij** | [abcdefghi](http://example.com/x) |", "|---|---|"], 2),
    ).toBe("minmax(64px, 10fr) minmax(64px, 9fr)");
  });

  it("clamps weights to [8, 56] and tolerates ragged rows", () => {
    expect(template(["| a | b | c |", "|---|---|---|", `| ${"x".repeat(200)} |`], 3)).toBe(
      "minmax(64px, 56fr) minmax(64px, 8fr) minmax(64px, 8fr)",
    );
  });

  it("only samples the first ~120 rows", () => {
    const rows = Array.from({ length: 150 }, (_, i) =>
      i === 140 ? `| ${"y".repeat(30)} |` : "| a |",
    );
    expect(template(["| h |", "|---|", ...rows], 1)).toBe("minmax(64px, 8fr)");
  });
});

describe("mapRenderedCellOffsetToRaw", () => {
  // Property: a caret just after visible char i maps to just after that same char in raw.
  // (A caret *before* a formatted token lands before its markup, which is also fine.)
  const cases: Array<[raw: string, rendered: string]> = [
    ["plain text", "plain text"],
    ["**bold** tail", "bold tail"],
    ["a *em* b", "a em b"],
    ["~~del~~ ==mark==", "del mark"],
    ["see [the docs](https://x.y/z) now", "see the docs now"],
    ["**[link](u)** end", "link end"],
    ["a \\| b", "a | b"],
    ["日本 **語** 😀", "日本 語 😀"],
  ];

  for (const [raw, rendered] of cases) {
    it(`round-trips every visible character of ${JSON.stringify(raw)}`, () => {
      for (let i = 0; i < rendered.length; i += 1) {
        expect(raw[mapRenderedCellOffsetToRaw(raw, i + 1) - 1], `offset ${i}`).toBe(rendered[i]);
      }
    });
  }

  it("clamps out-of-range offsets", () => {
    expect(mapRenderedCellOffsetToRaw("**ab**", -5)).toBe(0);
    expect(mapRenderedCellOffsetToRaw("ab", 99)).toBe(2);
    expect(mapRenderedCellOffsetToRaw("", 3)).toBe(0);
  });

  // BUG: inside inline code the raw `\|` is 2 chars but renders as 1 (the cell text is
  // unescaped before rendering), so every offset after the pipe is off by one.
  // Click on "z" in rendered "x | y z" maps to raw 9 instead of 10.
  it.fails("maps offsets after an escaped pipe inside inline code", () => {
    expect(mapRenderedCellOffsetToRaw("`x \\| y` z", 7)).toBe(10);
  });
});
