#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Extracts the markdown body for a specific release tag/version from CHANGELOG.md.
 * Matches `## [0.2.0]`, `## [v0.2.0]`, `## 0.2.0`, or `## v0.2.0` as an exact token
 * so `0.2.0` never matches `0.2.0-rc.1` or `0.2.01`.
 */
export function extractChangelogSection(markdown, tagOrVersion) {
  const cleanVersion = String(tagOrVersion ?? "")
    .trim()
    .replace(/^[vV]/, "");
  if (!cleanVersion) return null;

  const normalized = String(markdown ?? "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const escaped = escapeRegex(cleanVersion);
  const headingRe = new RegExp(`^##\\s+(?:\\[[vV]?${escaped}\\]|[vV]?${escaped})(?:\\s|$|[-–—])`);

  let startIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (headingRe.test(lines[i] ?? "")) {
      startIndex = i + 1;
      break;
    }
  }
  if (startIndex < 0) return null;

  let endIndex = lines.length;
  for (let i = startIndex; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i] ?? "")) {
      endIndex = i;
      break;
    }
  }

  const body = lines.slice(startIndex, endIndex).join("\n").trim();
  return body.length > 0 ? body : null;
}

/**
 * Builds GitHub Release notes from CHANGELOG.md, optionally appending a compare link.
 */
export function buildReleaseNotes({
  changelogMarkdown,
  tag,
  previousTag = null,
  repository = null,
}) {
  const section = extractChangelogSection(changelogMarkdown, tag);
  if (!section) return null;

  const cleanTag = String(tag ?? "").trim();
  const cleanPrev = typeof previousTag === "string" ? previousTag.trim() : "";
  const cleanRepo = typeof repository === "string" ? repository.trim() : "";

  if (cleanPrev && cleanPrev !== cleanTag && cleanRepo) {
    return `${section}\n\n**Full Changelog**: https://github.com/${cleanRepo}/compare/${cleanPrev}...${cleanTag}\n`;
  }
  return `${section}\n`;
}

function parseArgs(argv) {
  const opts = {
    tag: "",
    changelog: "CHANGELOG.md",
    prevTag: "",
    repo: "",
    out: "",
    allowMissing: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--changelog") {
      opts.changelog = argv[++i] ?? "";
    } else if (arg === "--prev-tag") {
      opts.prevTag = argv[++i] ?? "";
    } else if (arg === "--repo") {
      opts.repo = argv[++i] ?? "";
    } else if (arg === "--out") {
      opts.out = argv[++i] ?? "";
    } else if (arg === "--allow-missing") {
      opts.allowMissing = true;
    } else if (!arg.startsWith("-") && !opts.tag) {
      opts.tag = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!opts.tag) {
    throw new Error(
      "Usage: extract-release-notes.mjs <tag> [--changelog <path>] [--prev-tag <tag>] [--repo <owner/repo>] [--out <path>] [--allow-missing]",
    );
  }
  return opts;
}

function isDirectExecution() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  const opts = parseArgs(process.argv.slice(2));
  const changelogMarkdown = fs.readFileSync(opts.changelog, "utf8");
  const notes = buildReleaseNotes({
    changelogMarkdown,
    tag: opts.tag,
    previousTag: opts.prevTag || null,
    repository: opts.repo || null,
  });

  if (!notes) {
    if (opts.out && fs.existsSync(opts.out)) {
      fs.unlinkSync(opts.out);
    }
    console.error(`No changelog section found for ${opts.tag} in ${opts.changelog}.`);
    process.exit(opts.allowMissing ? 0 : 1);
  }

  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, notes, "utf8");
  } else {
    process.stdout.write(notes);
  }
}
