import { describe, expect, it } from "vitest";
import { computeLineDiff, toSideBySideRows } from "../src/lib/line-diff.ts";

describe("line-diff", () => {
  it("computes minimal unified diff with accurate old and new line numbers", () => {
    const orig = "a\nb\nc\nd\n";
    const mod = "a\nb2\nc\nd\ne\n";
    const lines = computeLineDiff(orig, mod);
    expect(lines).toEqual([
      { kind: "context", oldLine: 1, newLine: 1, text: "a" },
      { kind: "del", oldLine: 2, newLine: null, text: "b" },
      { kind: "add", oldLine: null, newLine: 2, text: "b2" },
      { kind: "context", oldLine: 3, newLine: 3, text: "c" },
      { kind: "context", oldLine: 4, newLine: 4, text: "d" },
      { kind: "add", oldLine: null, newLine: 5, text: "e" },
    ]);
  });

  it("pairs deletions and additions into side-by-side rows", () => {
    const lines = computeLineDiff("one\ntwo\nthree\n", "one\nTWO\nEXTRA\nthree\n");
    const rows = toSideBySideRows(lines);
    expect(rows).toHaveLength(4);
    expect(rows[0]?.left?.text).toBe("one");
    expect(rows[1]?.left?.kind).toBe("del");
    expect(rows[1]?.right?.kind).toBe("add");
    expect(rows[2]?.left).toBeNull();
    expect(rows[2]?.right?.text).toBe("EXTRA");
    expect(rows[3]?.left?.text).toBe("three");
  });
});
