import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { buildReleaseNotes, extractChangelogSection } from "../scripts/extract-release-notes.mjs";

const REPO_CHANGELOG = fs.readFileSync(path.resolve("CHANGELOG.md"), "utf8");

describe("extractChangelogSection", () => {
  it("extracts [0.2.0] and [0.1.0] sections from the repository CHANGELOG.md", () => {
    const v020 = extractChangelogSection(REPO_CHANGELOG, "v0.2.0");
    expect(v020).toBeTruthy();
    expect(v020).toContain("### Added");
    expect(v020).toContain("### Changed");
    expect(v020).toContain("### Fixed");
    expect(v020).not.toContain("## [0.1.0]");

    const v010 = extractChangelogSection(REPO_CHANGELOG, "0.1.0");
    expect(v010).toBeTruthy();
    expect(v010).toContain("Three-mode Markdown & code editor");
    expect(v010).not.toContain("## [0.2.0]");
  });

  it("supports [vX], bare X, vX headings, prereleases, and CRLF input", () => {
    expect(
      extractChangelogSection("## [v0.2.0] - 2026-12-21\r\n- A\r\n## [0.1.0]\r\n- B", "v0.2.0"),
    ).toBe("- A");
    expect(extractChangelogSection("## 0.2.0\n- Bare\n## 0.1.0\n- Old", "v0.2.0")).toBe("- Bare");
    expect(extractChangelogSection("## v0.2.0 - 2026-12-21\n- Prefixed\n", "0.2.0")).toBe(
      "- Prefixed",
    );
    expect(
      extractChangelogSection(
        "## [0.3.0-rc.1] - 2027-01-01\n- RC\n## [0.2.0]\n- Stable",
        "v0.3.0-rc.1",
      ),
    ).toBe("- RC");
  });

  it("does not cross-match prefix versions like 0.2.0-rc.1 or 0.2.01", () => {
    const md = [
      "## [0.2.0-rc.1] - 2026-12-20",
      "- RC note",
      "## [0.2.01] - 2026-12-21",
      "- Other note",
      "",
    ].join("\n");
    expect(extractChangelogSection(md, "v0.2.0")).toBeNull();
  });

  it("returns null for missing versions or empty section bodies", () => {
    expect(extractChangelogSection("## [0.2.0]\n\n## [0.1.0]\n- Old", "v0.2.0")).toBeNull();
    expect(extractChangelogSection("## [0.1.0]\n- Old", "v9.9.9")).toBeNull();
    expect(extractChangelogSection(REPO_CHANGELOG, "")).toBeNull();
  });
});

describe("buildReleaseNotes", () => {
  it("appends Full Changelog compare link when previousTag and repository are given", () => {
    const notes = buildReleaseNotes({
      changelogMarkdown: "## [0.2.0]\n- New stuff\n## [0.1.0]\n- Old",
      tag: "v0.2.0",
      previousTag: "v0.1.0",
      repository: "majjhima/inkshine",
    });
    expect(notes).toBe(
      "- New stuff\n\n**Full Changelog**: https://github.com/majjhima/inkshine/compare/v0.1.0...v0.2.0\n",
    );
  });

  it("omits compare link when previousTag is missing or equals tag", () => {
    const md = "## [0.2.0]\n- New stuff\n";
    expect(
      buildReleaseNotes({
        changelogMarkdown: md,
        tag: "v0.2.0",
        previousTag: null,
        repository: "majjhima/inkshine",
      }),
    ).toBe("- New stuff\n");
    expect(
      buildReleaseNotes({
        changelogMarkdown: md,
        tag: "v0.2.0",
        previousTag: "v0.2.0",
        repository: "majjhima/inkshine",
      }),
    ).toBe("- New stuff\n");
  });
});
