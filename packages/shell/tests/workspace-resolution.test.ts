import { describe, expect, it, vi } from "vitest";
import {
  findClosestWorkspaceRoot,
  isPathWithinWorkspace,
  planCliFileTargets,
} from "../src/workspace-resolution.ts";

describe("isPathWithinWorkspace", () => {
  it("matches direct children and deep descendants", () => {
    expect(isPathWithinWorkspace("/home/me/proj/a.md", "/home/me/proj", "linux")).toBe(true);
    expect(isPathWithinWorkspace("/home/me/proj/sub/b.md", "/home/me/proj/", "linux")).toBe(true);
  });

  it("does not match the workspace root itself", () => {
    expect(isPathWithinWorkspace("/home/me/proj", "/home/me/proj", "linux")).toBe(false);
    expect(isPathWithinWorkspace("/home/me/proj/", "/home/me/proj", "linux")).toBe(false);
  });

  it("handles POSIX root /", () => {
    expect(isPathWithinWorkspace("/a.md", "/", "linux")).toBe(true);
    expect(isPathWithinWorkspace("/a/b.md", "/", "linux")).toBe(true);
    expect(isPathWithinWorkspace("/", "/", "linux")).toBe(false);
  });

  it("enforces segment boundaries against sibling prefixes", () => {
    expect(isPathWithinWorkspace("/home/me/proj2/a.md", "/home/me/proj", "linux")).toBe(false);
    expect(isPathWithinWorkspace("/home/me/proj-extra/a.md", "/home/me/proj", "linux")).toBe(false);
  });

  it("normalizes .. traversal before matching", () => {
    expect(isPathWithinWorkspace("/proj/../proj2/a.md", "/proj", "linux")).toBe(false);
    expect(isPathWithinWorkspace("/proj/sub/../a.md", "/proj", "linux")).toBe(true);
  });

  it("returns false for empty inputs", () => {
    expect(isPathWithinWorkspace("", "/proj", "linux")).toBe(false);
    expect(isPathWithinWorkspace("/proj/a.md", "", "linux")).toBe(false);
  });

  it("supports Windows case-insensitivity, separators, drive roots, and UNC roots", () => {
    expect(isPathWithinWorkspace("c:\\Proj\\Sub\\a.md", "C:\\proj", "win32")).toBe(true);
    expect(isPathWithinWorkspace("C:/Proj/a.md", "C:\\proj\\", "win32")).toBe(true);
    expect(isPathWithinWorkspace("C:\\a.md", "C:\\", "win32")).toBe(true);
    expect(isPathWithinWorkspace("C:\\", "c:/", "win32")).toBe(false);
    expect(isPathWithinWorkspace("D:\\a.md", "C:\\", "win32")).toBe(false);
    expect(isPathWithinWorkspace("C:\\Proj2\\a.md", "C:\\Proj", "win32")).toBe(false);
    expect(
      isPathWithinWorkspace("\\\\Server\\Share\\dir\\a.md", "\\\\server\\share\\", "win32"),
    ).toBe(true);
    expect(isPathWithinWorkspace("\\\\Server\\Share\\", "\\\\server\\share", "win32")).toBe(false);
  });
});

describe("findClosestWorkspaceRoot", () => {
  it("matches a single workspace and returns null when none match", () => {
    expect(findClosestWorkspaceRoot("/ws/docs/a.md", ["/ws"], { platform: "linux" })).toBe("/ws");
    expect(findClosestWorkspaceRoot("/other/a.md", ["/ws"], { platform: "linux" })).toBeNull();
  });

  it("picks the deepest nested workspace regardless of candidate order", () => {
    const candidates = ["/a", "/a/b/c", "/a/b"];
    expect(findClosestWorkspaceRoot("/a/b/c/d/note.md", candidates, { platform: "linux" })).toBe(
      "/a/b/c",
    );
  });

  it("never matches sibling prefix workspaces", () => {
    expect(
      findClosestWorkspaceRoot("/home/me/proj2/file.md", ["/home/me/proj"], {
        platform: "linux",
      }),
    ).toBeNull();
  });

  it("skips non-existent closest workspace and stops at first existing parent", () => {
    const exists = vi.fn((root: string) => root !== "/a/b/c");
    const matched = findClosestWorkspaceRoot("/a/b/c/note.md", ["/a", "/a/b", "/a/b/c"], {
      platform: "linux",
      exists,
    });
    expect(matched).toBe("/a/b");
    expect(exists.mock.calls).toEqual([["/a/b/c"], ["/a/b"]]);
  });

  it("returns null when all matching workspaces do not exist", () => {
    const exists = vi.fn(() => false);
    expect(
      findClosestWorkspaceRoot("/a/b/note.md", ["/a", "/a/b"], { platform: "linux", exists }),
    ).toBeNull();
    expect(exists.mock.calls).toEqual([["/a/b"], ["/a"]]);
  });

  it("handles Windows case-insensitive nested workspaces and drive roots", () => {
    const candidates = ["C:\\", "C:\\Work", "c:/work/app"];
    expect(
      findClosestWorkspaceRoot("C:\\WORK\\APP\\docs\\plan.md", candidates, {
        platform: "win32",
      }),
    ).toBe("c:/work/app");
    expect(findClosestWorkspaceRoot("C:\\top.md", candidates, { platform: "win32" })).toBe("C:\\");
  });

  it("falls back to rawFilePath for symlinks and prefers canonical match when present", () => {
    expect(
      findClosestWorkspaceRoot("/real/target/note.md", ["/symlink-ws"], {
        platform: "linux",
        rawFilePath: "/symlink-ws/sub/note.md",
      }),
    ).toBe("/symlink-ws");

    expect(
      findClosestWorkspaceRoot("/canonical-ws/note.md", ["/canonical-ws", "/symlink-ws"], {
        platform: "linux",
        rawFilePath: "/symlink-ws/sub/note.md",
      }),
    ).toBe("/canonical-ws");
  });

  it("never calls exists for non-matching workspaces across 1,000 unrelated candidates", () => {
    const unrelated = Array.from({ length: 1000 }, (_, i) => `/unrelated/ws-${i}`);
    const existsNoMatch = vi.fn(() => true);
    expect(
      findClosestWorkspaceRoot("/elsewhere/note.md", unrelated, {
        platform: "linux",
        exists: existsNoMatch,
      }),
    ).toBeNull();
    expect(existsNoMatch).toHaveBeenCalledTimes(0);

    const existsOneMatch = vi.fn(() => true);
    const withMatch = [...unrelated, "/target/project"];
    expect(
      findClosestWorkspaceRoot("/target/project/docs/spec.md", withMatch, {
        platform: "linux",
        exists: existsOneMatch,
      }),
    ).toBe("/target/project");
    expect(existsOneMatch).toHaveBeenCalledTimes(1);
    expect(existsOneMatch).toHaveBeenCalledWith("/target/project");
  });
});

describe("planCliFileTargets", () => {
  it("prefers a closer closed known workspace over a broader open parent workspace", () => {
    const plan = planCliFileTargets({
      files: [
        {
          filePath: "/repo/packages/app/README.md",
          rawFilePath: "/repo/packages/app/README.md",
        },
      ],
      openWorkspaceRoots: ["/repo"],
      knownWorkspaceRoots: ["/repo/packages/app"],
      platform: "linux",
      exists: () => true,
    });
    expect([...plan.openWindowFiles.entries()]).toEqual([]);
    expect([...plan.knownWorkspaceFiles.entries()]).toEqual([
      ["/repo/packages/app", ["/repo/packages/app/README.md"]],
    ]);
    expect([...plan.orphanDirFiles.entries()]).toEqual([]);
  });

  it("falls back to the broader open parent when the closer known workspace does not exist", () => {
    const exists = vi.fn((root: string) => root !== "/repo/packages/app");
    const plan = planCliFileTargets({
      files: [
        {
          filePath: "/repo/packages/app/README.md",
          rawFilePath: "/repo/packages/app/README.md",
        },
      ],
      openWorkspaceRoots: ["/repo"],
      knownWorkspaceRoots: ["/repo/packages/app"],
      platform: "linux",
      exists,
    });
    expect([...plan.openWindowFiles.entries()]).toEqual([
      ["/repo", ["/repo/packages/app/README.md"]],
    ]);
    expect([...plan.knownWorkspaceFiles.entries()]).toEqual([]);
    expect([...plan.orphanDirFiles.entries()]).toEqual([]);
  });

  it("groups multiple files across open, known, disjoint orphan, and nested orphan dirs", () => {
    const plan = planCliFileTargets({
      files: [
        { filePath: "/open-ws/a.md", rawFilePath: "/open-ws/a.md" },
        { filePath: "/known-ws/sub/b.md", rawFilePath: "/known-ws/sub/b.md" },
        { filePath: "/orphan1/c.md", rawFilePath: "/orphan1/c.md" },
        { filePath: "/orphan2/d.md", rawFilePath: "/orphan2/d.md" },
        { filePath: "/orphan3/e.md", rawFilePath: "/orphan3/e.md" },
        { filePath: "/orphan3/deep/sub/f.md", rawFilePath: "/orphan3/deep/sub/f.md" },
        { filePath: "/orphan3/g.md", rawFilePath: "/orphan3/g.md" },
      ],
      openWorkspaceRoots: ["/open-ws"],
      knownWorkspaceRoots: ["/known-ws"],
      platform: "linux",
      exists: () => true,
    });
    expect([...plan.openWindowFiles.entries()]).toEqual([["/open-ws", ["/open-ws/a.md"]]]);
    expect([...plan.knownWorkspaceFiles.entries()]).toEqual([
      ["/known-ws", ["/known-ws/sub/b.md"]],
    ]);
    expect([...plan.orphanDirFiles.entries()]).toEqual([
      ["/orphan1", ["/orphan1/c.md"]],
      ["/orphan2", ["/orphan2/d.md"]],
      ["/orphan3", ["/orphan3/e.md", "/orphan3/deep/sub/f.md", "/orphan3/g.md"]],
    ]);
  });

  it("uses rawFilePath symlink fallback and stores canonical filePath", () => {
    const plan = planCliFileTargets({
      files: [
        {
          filePath: "/real/store/doc.md",
          rawFilePath: "/known-link/docs/doc.md",
        },
      ],
      openWorkspaceRoots: [],
      knownWorkspaceRoots: ["/known-link"],
      platform: "linux",
      exists: () => true,
    });
    expect([...plan.knownWorkspaceFiles.entries()]).toEqual([
      ["/known-link", ["/real/store/doc.md"]],
    ]);
    expect([...plan.orphanDirFiles.entries()]).toEqual([]);
  });

  it("groups Windows paths using win32 dirname and case-insensitive root matching", () => {
    const plan = planCliFileTargets({
      files: [
        { filePath: "c:\\Open\\notes\\a.md", rawFilePath: "c:\\Open\\notes\\a.md" },
        { filePath: "C:\\Orphan\\sub\\b.md", rawFilePath: "C:\\Orphan\\sub\\b.md" },
      ],
      openWorkspaceRoots: ["C:\\open"],
      knownWorkspaceRoots: [],
      platform: "win32",
      exists: () => true,
    });
    expect([...plan.openWindowFiles.entries()]).toEqual([["C:\\open", ["c:\\Open\\notes\\a.md"]]]);
    expect([...plan.orphanDirFiles.entries()]).toEqual([
      ["C:\\Orphan\\sub", ["C:\\Orphan\\sub\\b.md"]],
    ]);
  });

  it("memoizes exists across multiple files with 1,000 unrelated known workspaces", () => {
    const unrelated = Array.from({ length: 1000 }, (_, i) => `/unrelated/ws-${i}`);
    const exists = vi.fn(() => true);
    const files = Array.from({ length: 5 }, (_, i) => ({
      filePath: `/matched/ws/docs/f${i}.md`,
      rawFilePath: `/matched/ws/docs/f${i}.md`,
    }));

    const plan = planCliFileTargets({
      files,
      openWorkspaceRoots: [],
      knownWorkspaceRoots: [...unrelated, "/matched/ws"],
      platform: "linux",
      exists,
    });

    expect(exists).toHaveBeenCalledTimes(1);
    expect(exists).toHaveBeenCalledWith("/matched/ws");
    expect([...plan.knownWorkspaceFiles.entries()]).toEqual([
      ["/matched/ws", files.map((f) => f.filePath)],
    ]);
  });
});
