import { describe, expect, it } from "vitest";
import {
  newNotePathForWikilink,
  parseWikilinks,
  resolveWikilink,
  wikilinkNameFor,
} from "../src/index.ts";

describe("parseWikilinks", () => {
  it("finds target, heading, alias and offsets", () => {
    const text = "see [[Plan]] and [[notes/Idea#Next|the idea]] and ![[pic.png]]";
    const links = parseWikilinks(text);
    expect(links.map((l) => [l.target, l.heading, l.alias])).toEqual([
      ["Plan", undefined, undefined],
      ["notes/Idea", "Next", "the idea"],
      ["pic.png", undefined, undefined],
    ]);
    expect(text.slice(links[0]?.from, links[0]?.to)).toBe("[[Plan]]");
    expect(text.slice(links[2]?.from, links[2]?.to)).toBe("![[pic.png]]");
  });

  it("skips code fences, inline code and same-note links", () => {
    const text =
      "```\n[[InFence]]\n```\n`[[InCode]]` [[#Heading]] [[Real]]\n~~~md\n[[Tilde]]\n~~~\n[[After]]";
    expect(parseWikilinks(text).map((l) => l.target)).toEqual(["Real", "After"]);
  });

  it("keeps offsets right on later lines and with CRLF", () => {
    const text = "a\r\nb [[X]]\r\n";
    const [link] = parseWikilinks(text);
    expect(text.slice(link?.from, link?.to)).toBe("[[X]]");
  });
});

describe("resolveWikilink", () => {
  const root = "/ws";
  const files = [
    "/ws/Plan.md",
    "/ws/notes/plan.md",
    "/ws/notes/Idea.markdown",
    "/ws/img/pic.png",
    "/ws/a/b/Deep.md",
  ];

  it("matches by name, case-insensitive, shortest path wins", () => {
    expect(resolveWikilink("plan", files, root)).toBe("/ws/Plan.md");
    expect(resolveWikilink("Plan.md", files, root)).toBe("/ws/Plan.md");
    expect(resolveWikilink("idea", files, root)).toBe("/ws/notes/Idea.markdown");
    expect(resolveWikilink("pic.png", files, root)).toBe("/ws/img/pic.png");
  });

  it("matches a path by suffix", () => {
    expect(resolveWikilink("notes/plan", files, root)).toBe("/ws/notes/plan.md");
    expect(resolveWikilink("b/Deep", files, root)).toBe("/ws/a/b/Deep.md");
    expect(resolveWikilink("/a/b/deep", files, root)).toBe("/ws/a/b/Deep.md");
  });

  it("returns null for missing or empty targets", () => {
    expect(resolveWikilink("Nope", files, root)).toBeNull();
    expect(resolveWikilink("  ", files, root)).toBeNull();
    expect(resolveWikilink("lan", files, root)).toBeNull();
  });

  it("handles Windows separators", () => {
    expect(resolveWikilink("notes/plan", ["C:\\ws\\notes\\plan.md"], "C:\\ws")).toBe(
      "C:\\ws\\notes\\plan.md",
    );
  });
});

describe("newNotePathForWikilink", () => {
  it("creates next to the linking file, or under root for a path", () => {
    expect(newNotePathForWikilink("New Idea", "/ws/notes/a.md", "/ws")).toBe(
      "/ws/notes/New Idea.md",
    );
    expect(newNotePathForWikilink("x/y", "/ws/notes/a.md", "/ws")).toBe("/ws/x/y.md");
  });

  it("refuses targets that climb out or are empty", () => {
    expect(newNotePathForWikilink("../evil", "/ws/a.md", "/ws")).toBeNull();
    expect(newNotePathForWikilink("a/../../b", "/ws/a.md", "/ws")).toBeNull();
    expect(newNotePathForWikilink("", "/ws/a.md", "/ws")).toBeNull();
  });
});

it("wikilinkNameFor drops folder and .md", () => {
  expect(wikilinkNameFor("/ws/notes/My Note.md")).toBe("My Note");
  expect(wikilinkNameFor("/ws/pic.png")).toBe("pic.png");
});
