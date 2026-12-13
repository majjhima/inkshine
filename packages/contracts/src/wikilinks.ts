/**
 * Wikilink rules shared by the editor (styling, click, autocomplete), the link index (backlinks)
 * and the UI (open / create). Pure string functions: no Node or DOM.
 */

export interface WikilinkRef {
  /** Note name or path as written, without heading or alias: `[[a/b#h|x]]` -> "a/b". */
  readonly target: string;
  readonly heading?: string;
  readonly alias?: string;
  /** Offsets of the whole `[[...]]` (or `![[...]]`) in the scanned text. */
  readonly from: number;
  readonly to: number;
}

const WIKILINK = /!?\[\[([^\]\n]+)\]\]/g;

/** Splits the inside of `[[...]]` into target, heading and alias. */
export function splitWikilinkInner(inner: string): Omit<WikilinkRef, "from" | "to"> {
  const pipe = inner.indexOf("|");
  const left = pipe >= 0 ? inner.slice(0, pipe) : inner;
  const alias = pipe >= 0 ? inner.slice(pipe + 1).trim() : undefined;
  const hash = left.indexOf("#");
  const target = (hash >= 0 ? left.slice(0, hash) : left).trim();
  const heading = hash >= 0 ? left.slice(hash + 1).trim() : undefined;
  return {
    target,
    ...(heading ? { heading } : {}),
    ...(alias ? { alias } : {}),
  };
}

/**
 * Finds wikilinks in Markdown text, skipping fenced code blocks and inline code.
 * Links with an empty target (`[[#heading]]`, same-note links) are skipped.
 */
export function parseWikilinks(text: string): WikilinkRef[] {
  const out: WikilinkRef[] = [];
  let fence: string | null = null;
  let lineStart = 0;
  while (lineStart <= text.length) {
    const nl = text.indexOf("\n", lineStart);
    const lineEnd = nl < 0 ? text.length : nl;
    const line = text.slice(lineStart, lineEnd);
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (
        fenceMatch?.[1] &&
        fenceMatch[1][0] === fence[0] &&
        fenceMatch[1].length >= fence.length
      ) {
        fence = null;
      }
    } else if (fenceMatch?.[1]) {
      fence = fenceMatch[1];
    } else if (line.includes("[[")) {
      // Blank out inline code with spaces so offsets stay true
      const scan = line.replace(/`+[^`]*`+/g, (m) => " ".repeat(m.length));
      for (const m of scan.matchAll(WIKILINK)) {
        const parts = splitWikilinkInner(m[1] ?? "");
        if (!parts.target) continue;
        const from = lineStart + (m.index ?? 0);
        out.push({ ...parts, from, to: from + m[0].length });
      }
    }
    if (nl < 0) break;
    lineStart = nl + 1;
  }
  return out;
}

const MD_EXT = /\.(md|markdown)$/i;
const norm = (p: string) => p.replace(/\\/g, "/");

function relativeKey(filePath: string, root: string | null): string {
  const p = norm(filePath);
  const r = root ? `${norm(root).replace(/\/$/, "")}/` : "";
  return (r && p.startsWith(r) ? p.slice(r.length) : p).toLowerCase();
}

/**
 * Resolves a wikilink target to a file, Obsidian-style: by note name (case-insensitive, `.md`
 * optional), or by path suffix when the target has a `/`. Ties go to the shortest path.
 * Returns null when nothing matches (a "missing" link).
 */
export function resolveWikilink(
  target: string,
  files: readonly string[],
  root: string | null,
): string | null {
  const t = norm(target.trim()).replace(/^\/+/, "").toLowerCase();
  if (!t) return null;
  const wanted = MD_EXT.test(t) ? t : `${t}.md`;
  let best: string | null = null;
  let bestLen = Number.POSITIVE_INFINITY;
  for (const file of files) {
    const rel = relativeKey(file, root);
    const relMd = MD_EXT.test(rel) ? rel.replace(MD_EXT, ".md") : rel;
    const hit = t.includes("/")
      ? relMd === wanted || relMd.endsWith(`/${wanted}`) || rel === t || rel.endsWith(`/${t}`)
      : relMd.split("/").pop() === wanted || rel.split("/").pop() === t;
    if (hit && (rel.length < bestLen || (rel.length === bestLen && best !== null && file < best))) {
      best = file;
      bestLen = rel.length;
    }
  }
  return best;
}

/**
 * Where a missing link's note is created: next to the linking file, or under root for a path.
 * Null for targets that would climb out (`..`) or are empty.
 */
export function newNotePathForWikilink(
  target: string,
  fromFile: string,
  root: string | null,
): string | null {
  const t = norm(target.trim()).replace(/^\/+/, "");
  if (!t || t.split("/").some((seg) => seg === ".." || seg === "." || seg === "")) return null;
  const name = MD_EXT.test(t) ? t : `${t}.md`;
  const from = norm(fromFile);
  const base =
    t.includes("/") && root ? norm(root).replace(/\/$/, "") : from.slice(0, from.lastIndexOf("/"));
  return `${base}/${name}`;
}

/** The name autocomplete offers and inserts for a file: its name without `.md`. */
export function wikilinkNameFor(filePath: string): string {
  return (norm(filePath).split("/").pop() ?? "").replace(MD_EXT, "");
}
