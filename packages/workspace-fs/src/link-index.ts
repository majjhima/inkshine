import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type AppError,
  type Backlink,
  type Result,
  err,
  ok,
  parseWikilinks,
  resolveWikilink,
} from "@inkshine/contracts";
import { listAllWorkspaceFiles } from "./fs-ops.ts";

const MD_EXT = /\.(md|markdown)$/i;
// shortcut: files over 2 MB are not parsed for links, raise if people keep huge notes.
const MAX_PARSE_BYTES = 2 * 1024 * 1024;
const CONCURRENCY = 32;

interface LinkOccurrence {
  readonly target: string;
  readonly line: number;
  readonly text: string;
}

interface CacheEntry {
  readonly mtimeMs: number;
  readonly size: number;
  readonly links: readonly LinkOccurrence[];
}

function linksIn(content: string): LinkOccurrence[] {
  const out: LinkOccurrence[] = [];
  let line = 1;
  let pos = 0;
  for (const ref of parseWikilinks(content)) {
    for (
      let nl = content.indexOf("\n", pos);
      nl >= 0 && nl < ref.from;
      nl = content.indexOf("\n", pos)
    ) {
      line += 1;
      pos = nl + 1;
    }
    const end = content.indexOf("\n", pos);
    const text = content
      .slice(pos, end < 0 ? content.length : end)
      .trim()
      .slice(0, 200);
    out.push({ target: ref.target, line, text });
  }
  return out;
}

/**
 * Wikilink backlinks, kept in memory only. Each call re-lists the folder and re-parses only the
 * Markdown files whose mtime or size changed, so it never depends on watcher events.
 */
export class LinkIndex {
  private readonly roots = new Map<string, Map<string, CacheEntry>>();

  async backlinks(
    rootPath: string,
    filePath: string,
  ): Promise<Result<readonly Backlink[], AppError>> {
    let root: string;
    try {
      root = await fs.realpath(rootPath);
    } catch (cause) {
      return err({ _tag: "IoError", path: rootPath, cause: String(cause) });
    }
    // listAllWorkspaceFiles returns realpaths, so compare against the realpath of the target too
    const target = await fs.realpath(filePath).catch(() => path.resolve(filePath));
    const listed = await listAllWorkspaceFiles(root);
    if (!listed.ok) return listed;
    const files = listed.value;

    const prev = this.roots.get(root) ?? new Map<string, CacheEntry>();
    const next = new Map<string, CacheEntry>();
    const mdFiles = files.filter((f) => MD_EXT.test(f));
    let i = 0;
    const worker = async () => {
      while (i < mdFiles.length) {
        const file = mdFiles[i++] as string;
        try {
          const st = await fs.stat(file);
          const old = prev.get(file);
          if (old && old.mtimeMs === st.mtimeMs && old.size === st.size) {
            next.set(file, old);
            continue;
          }
          const links = st.size > MAX_PARSE_BYTES ? [] : linksIn(await fs.readFile(file, "utf8"));
          next.set(file, { mtimeMs: st.mtimeMs, size: st.size, links });
        } catch {
          // vanished or unreadable between listing and reading: leave it out
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    this.roots.set(root, next);

    const out: Backlink[] = [];
    const resolved = new Map<string, boolean>();
    const hits = (t: string): boolean => {
      let hit = resolved.get(t);
      if (hit === undefined) {
        // Cheap one-file check first; the full resolve only confirms no closer match wins.
        hit =
          resolveWikilink(t, [target], root) !== null && resolveWikilink(t, files, root) === target;
        resolved.set(t, hit);
      }
      return hit;
    };
    for (const [file, entry] of next) {
      if (file === target) continue;
      for (const link of entry.links) {
        if (!hits(link.target)) continue;
        out.push({ filePath: file, line: link.line, text: link.text });
      }
    }
    out.sort((a, b) =>
      a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : a.line - b.line,
    );
    return ok(out);
  }
}
