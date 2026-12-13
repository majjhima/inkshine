import { describe, expect, it } from "vitest";
import { matchesWorkspaceFile, normalizePath, samePath } from "../src/lib/path-utils.ts";

describe("path-utils", () => {
  it("normalizes POSIX, Windows, duplicate slashes, dot segments, and trailing slashes", () => {
    expect(normalizePath("/ws/docs//sub/../note.md/")).toBe("/ws/docs/note.md");
    expect(normalizePath("/")).toBe("/");
    expect(normalizePath("C:\\repo\\notes\\..\\readme.md")).toBe("C:/repo/readme.md");
    expect(normalizePath("C:\\")).toBe("C:/");
    expect(normalizePath("docs/./sub/a.md/")).toBe("docs/sub/a.md");
  });

  it("compares paths reliably while rejecting nullish or empty values", () => {
    expect(samePath("/ws/a.md", "/ws//sub/../a.md")).toBe(true);
    expect(samePath("/ws/a.md/", "/ws/a.md")).toBe(true);
    expect(samePath("C:\\ws\\a.md", "C:/ws/a.md")).toBe(true);
    expect(samePath("/ws/a.md", "/ws/b.md")).toBe(false);
    expect(samePath(null, "/ws/a.md")).toBe(false);
    expect(samePath("", "")).toBe(false);
  });

  it("matches relative workspace diff paths and absolute paths against event paths", () => {
    expect(matchesWorkspaceFile("/ws/proj", "docs/readme.md", "/ws/proj/docs/readme.md")).toBe(
      true,
    );
    expect(matchesWorkspaceFile("/ws/proj/", "./docs//readme.md", "/ws/proj/docs/readme.md")).toBe(
      true,
    );
    expect(
      matchesWorkspaceFile("/ws/proj", "/ws/proj/docs/readme.md", "/ws/proj/docs/readme.md"),
    ).toBe(true);
    expect(matchesWorkspaceFile("/ws/proj", "docs/other.md", "/ws/proj/docs/readme.md")).toBe(
      false,
    );
    expect(matchesWorkspaceFile(null, "docs/readme.md", "/ws/proj/docs/readme.md")).toBe(false);
  });
});
