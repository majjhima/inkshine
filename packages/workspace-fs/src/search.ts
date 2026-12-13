import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import { type AppError, type Result, type SearchMatch, err, ok } from "@inkshine/contracts";
import { listAllWorkspaceFiles } from "./fs-ops.ts";

const execFileAsync = promisify(execFile);

interface SearchOptions {
  readonly caseSensitive?: boolean;
  readonly maxResults?: number;
}

async function searchWithRipgrep(
  rootDir: string,
  query: string,
  caseSensitive: boolean,
  maxResults: number,
): Promise<SearchMatch[] | null> {
  const args = [
    "--json",
    "--fixed-strings",
    "--max-count",
    "50",
    ...(caseSensitive ? [] : ["--ignore-case"]),
    "--",
    query,
    rootDir,
  ];
  try {
    const { stdout } = await execFileAsync("rg", args, { maxBuffer: 8 * 1024 * 1024 });
    return parseRipgrepJson(rootDir, stdout, maxResults);
  } catch (error) {
    const execErr = error as { code?: number | string; stdout?: string };
    if (execErr.code === 1) return []; // rg returns exit code 1 for zero matches
    if (execErr.code === "ENOENT") return null; // rg not installed -> use fallback
    if (typeof execErr.stdout === "string" && execErr.stdout.length > 0) {
      return parseRipgrepJson(rootDir, execErr.stdout, maxResults);
    }
    return null;
  }
}

function parseRipgrepJson(rootDir: string, stdout: string, maxResults: number): SearchMatch[] {
  const matches: SearchMatch[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim() || matches.length >= maxResults) continue;
    try {
      const parsed = JSON.parse(line) as {
        type?: string;
        data?: {
          path?: { text?: string };
          line_number?: number;
          lines?: { text?: string };
          submatches?: Array<{ start?: number }>;
        };
      };
      if (parsed.type !== "match" || !parsed.data?.path?.text) continue;
      const absPath = path.resolve(parsed.data.path.text);
      const rel = path.relative(rootDir, absPath).split(path.sep).join("/");
      const col = (parsed.data.submatches?.[0]?.start ?? 0) + 1;
      matches.push({
        filePath: absPath,
        relativePath: rel,
        line: parsed.data.line_number ?? 1,
        column: col,
        preview: (parsed.data.lines?.text ?? "").trimEnd().slice(0, 220),
      });
    } catch {
      // Skip malformed line
    }
  }
  return matches;
}

async function searchFallbackNode(
  rootDir: string,
  query: string,
  caseSensitive: boolean,
  maxResults: number,
): Promise<Result<readonly SearchMatch[], AppError>> {
  const filesRes = await listAllWorkspaceFiles(rootDir);
  if (!filesRes.ok) return filesRes;

  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: SearchMatch[] = [];

  for (const absPath of filesRes.value) {
    if (matches.length >= maxResults) break;
    try {
      const stat = await fs.stat(absPath);
      if (stat.size > 2 * 1024 * 1024) continue;
      const content = await fs.readFile(absPath, "utf8");
      if (content.includes("\0")) continue;
      const rel = path.relative(rootDir, absPath).split(path.sep).join("/");
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length && matches.length < maxResults; i += 1) {
        const lineText = lines[i] ?? "";
        const hay = caseSensitive ? lineText : lineText.toLowerCase();
        const idx = hay.indexOf(needle);
        if (idx >= 0) {
          matches.push({
            filePath: absPath,
            relativePath: rel,
            line: i + 1,
            column: idx + 1,
            preview: lineText.trimEnd().slice(0, 220),
          });
        }
      }
    } catch {
      // Skip unreadable file
    }
  }
  return ok(matches);
}

export async function searchInWorkspace(
  rootDir: string,
  query: string,
  options: SearchOptions = {},
): Promise<Result<readonly SearchMatch[], AppError>> {
  const trimmed = query.trim();
  if (trimmed.length === 0) return ok([]);

  const caseSensitive = options.caseSensitive ?? false;
  const maxResults = options.maxResults ?? 200;

  try {
    const resolvedRoot = await fs.realpath(rootDir);
    const rgMatches = await searchWithRipgrep(resolvedRoot, trimmed, caseSensitive, maxResults);
    if (rgMatches !== null) return ok(rgMatches);
    return searchFallbackNode(resolvedRoot, trimmed, caseSensitive, maxResults);
  } catch (cause) {
    return err({ _tag: "IoError", path: rootDir, cause: String(cause) });
  }
}
