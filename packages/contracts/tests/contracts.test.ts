import * as v from "valibot";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  EditorSettingsSchema,
  ReviewCommentSchema,
  err,
  flatMapResult,
  mapResult,
  ok,
} from "../src/index.ts";

describe("@inkshine/contracts", () => {
  it("maps and flatMaps Result values cleanly", () => {
    const r = flatMapResult(
      mapResult(ok(2), (n) => n * 3),
      (n) => (n > 5 ? ok(`v=${n}`) : err("too-small")),
    );
    expect(r).toEqual({ ok: true, value: "v=6" });
    expect(mapResult(err("boom"), (x: number) => x + 1)).toEqual({ ok: false, error: "boom" });
  });

  it("validates default EditorSettings and ReviewComment schemas", () => {
    expect(v.safeParse(EditorSettingsSchema, DEFAULT_SETTINGS).success).toBe(true);
    const commentCheck = v.safeParse(ReviewCommentSchema, {
      id: "c-1",
      schemaVersion: 1,
      projectRoot: "/repo",
      filePath: "plans/plan.md",
      context: "file",
      startLine: 4,
      endLine: 6,
      excerpt: "Use SQLite",
      excerptHash: "12345678",
      body: "Keep v1 database-free",
      status: "open",
      createdAt: "2026-11-25T23:00:00Z",
      updatedAt: "2026-11-25T23:00:00Z",
    });
    expect(commentCheck.success).toBe(true);
  });
});
