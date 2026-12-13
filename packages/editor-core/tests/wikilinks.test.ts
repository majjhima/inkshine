import { CompletionContext } from "@codemirror/autocomplete";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState, type Range } from "@codemirror/state";
import type { Decoration, EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import {
  type WikilinkHost,
  openWikilinkAtCursor,
  pushWikilinkDecorations,
  wikilinkAt,
  wikilinkCompletions,
  wikilinkHostFacet,
  wikilinkInsertSpec,
} from "../src/index.ts";

function host(overrides: Partial<WikilinkHost> = {}): WikilinkHost {
  return {
    isResolved: (t) => t === "Real",
    open: vi.fn(),
    names: () => [{ name: "Real", detail: "notes/Real.md" }, { name: "Other" }],
    ...overrides,
  };
}

function makeState(doc: string, anchor = doc.length, h: WikilinkHost | null = host()) {
  return EditorState.create({
    doc,
    selection: { anchor },
    extensions: [markdown({ base: markdownLanguage }), h ? wikilinkHostFacet.of(h) : []],
  });
}

describe("wikilinkAt", () => {
  const doc = "a [[Real#h|Shown]] b\n`[[Code]]`\n```\n[[Fenced]]\n```\n";
  const state = makeState(doc);

  it("finds the link at both ends and inside, with doc offsets", () => {
    const from = doc.indexOf("[[Real");
    const to = doc.indexOf(" b");
    for (const pos of [from, from + 5, to]) {
      expect(wikilinkAt(state, pos)).toEqual({
        target: "Real",
        heading: "h",
        alias: "Shown",
        from,
        to,
      });
    }
    expect(wikilinkAt(state, from - 1)).toBeNull();
  });

  it("ignores links in inline code and fenced code", () => {
    expect(wikilinkAt(state, doc.indexOf("Code"))).toBeNull();
    expect(wikilinkAt(state, doc.indexOf("Fenced"))).toBeNull();
  });
});

describe("pushWikilinkDecorations", () => {
  const text = "x [[Real|Al]] ![[Gone]] `[[Code]]`";
  const lineFrom = 10;
  const list = (touches: boolean) => {
    const out: Range<Decoration>[] = [];
    pushWikilinkDecorations(out, { from: lineFrom, text }, host(), () => touches);
    return out.map(
      (r) => `${r.value.spec.class ?? "hide"}@${r.from - lineFrom}-${r.to - lineFrom}`,
    );
  };

  it("marks resolved/missing, hides brackets and target| of aliases, skips inline code", () => {
    expect(list(false)).toEqual([
      "ink-wikilink@2-13",
      "hide@2-9", // "[[Real|"
      "hide@11-13",
      "ink-wikilink ink-wikilink-missing@15-23", // "!" stays visible
      "hide@15-17",
      "hide@21-23",
    ]);
  });

  it("keeps raw text when the selection touches the link", () => {
    expect(list(true)).toEqual(["ink-wikilink@2-13", "ink-wikilink ink-wikilink-missing@15-23"]);
  });
});

describe("wikilink completions", () => {
  const complete = (doc: string, h?: WikilinkHost | null, pos = doc.length) =>
    wikilinkCompletions(new CompletionContext(makeState(doc, pos, h), pos, false));

  it("offers host names after [[ from the query start", () => {
    const result = complete("see [[Re");
    expect(result?.from).toBe(6);
    expect(result?.options.map((o) => [o.label, o.detail])).toEqual([
      ["Real", "notes/Real.md"],
      ["Other", undefined],
    ]);
  });

  it("does nothing outside [[, after | or #, in code, or without a host", () => {
    expect(complete("see [Re")).toBeNull();
    expect(complete("[[Real|al")).toBeNull();
    expect(complete("[[Real#he")).toBeNull();
    expect(complete("`[[Re`", undefined, 5)).toBeNull();
    expect(complete("```\n[[Re")).toBeNull();
    expect(complete("[[Re", null)).toBeNull();
  });

  it("inserts name]] without doubling an existing ]]", () => {
    const apply = (doc: string, cursor: number) => {
      const s = makeState(doc, cursor);
      const next = s.update(wikilinkInsertSpec(s, "Real", 2, cursor)).state;
      return [next.doc.toString(), next.selection.main.head];
    };
    expect(apply("[[Re", 4)).toEqual(["[[Real]]", 8]);
    expect(apply("[[Re]] x", 4)).toEqual(["[[Real]] x", 8]);
    expect(apply("[[Re|al]]", 4)).toEqual(["[[Real|al]]", 6]);
  });
});

describe("openWikilinkAtCursor", () => {
  it("opens the target under the cursor and declines elsewhere", () => {
    const h = host();
    const doc = "go [[Gone|there]] now";
    const view = (pos: number) => ({ state: makeState(doc, pos, h) }) as EditorView;
    expect(openWikilinkAtCursor(view(doc.indexOf("there")))).toBe(true);
    expect(h.open).toHaveBeenCalledWith("Gone", { newTab: false });
    expect(openWikilinkAtCursor(view(1))).toBe(false);
    expect(openWikilinkAtCursor({ state: makeState(doc, 5, null) } as EditorView)).toBe(false);
  });
});
