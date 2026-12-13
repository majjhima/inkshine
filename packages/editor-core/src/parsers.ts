import type { Text } from "@codemirror/state";

export interface FrontmatterRange {
  readonly from: number;
  readonly to: number;
  readonly lineCount: number;
  readonly keys: readonly string[];
  readonly title?: string;
}

const MAX_FRONTMATTER_SCAN = 16_384;

/**
 * O(1) bounded scan at document start for leading YAML frontmatter (`---\n...\n---`).
 */
export function detectFrontmatterRange(doc: Text): FrontmatterRange | null {
  if (doc.lines < 3) return null;
  const firstLine = doc.line(1);
  if (firstLine.text !== "---" && firstLine.text !== "---\r") return null;

  const keys: string[] = [];
  let title: string | undefined;
  let scanned = firstLine.length + 1;

  for (let lineNo = 2; lineNo <= doc.lines; lineNo += 1) {
    const line = doc.line(lineNo);
    scanned += line.length + 1;
    if (scanned > MAX_FRONTMATTER_SCAN) return null;

    const trimmed = line.text.trimEnd();
    if (trimmed === "---" || trimmed === "...") {
      return { from: 0, to: line.to, lineCount: lineNo, keys, title };
    }

    const keyMatch = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(trimmed);
    if (keyMatch) {
      const key = keyMatch[1];
      const val = keyMatch[2]?.trim();
      if (key) {
        keys.push(key);
        if (key === "title" && val) {
          title = val.replace(/^["']|["']$/g, "");
        }
      }
    }
  }
  return null;
}

export interface ParsedTable {
  readonly headers: readonly string[];
  readonly alignments: readonly ("left" | "center" | "right" | null)[];
  readonly rows: readonly (readonly string[])[];
}

export interface ParsedImage {
  readonly alt: string;
  readonly src: string;
  readonly title?: string;
}

export interface TableCellSpan {
  readonly text: string;
  readonly rawStart: number; // offset inside the logical line where trimmed cell text starts
  readonly rawEnd: number; // offset inside the logical line where trimmed cell text ends
}

/**
 * Splits a Markdown table row on unescaped `|` characters while recording
 * exact character start/end offsets of each cell inside the raw line.
 */
export function splitTableRowWithOffsets(line: string): TableCellSpan[] {
  let start = 0;
  let end = line.length;
  while (start < end && (line[start] === " " || line[start] === "\t")) start += 1;
  while (
    end > start &&
    (line[end - 1] === " " || line[end - 1] === "\t" || line[end - 1] === "\r")
  ) {
    end -= 1;
  }

  if (line[start] === "|") start += 1;
  if (end > start && line[end - 1] === "|" && line[end - 2] !== "\\") {
    end -= 1;
  }

  const spans: TableCellSpan[] = [];
  let segStart = start;

  const pushSegment = (s: number, e: number) => {
    let ts = s;
    let te = e;
    while (ts < te && (line[ts] === " " || line[ts] === "\t")) ts += 1;
    while (te > ts && (line[te - 1] === " " || line[te - 1] === "\t")) te -= 1;
    const rawSlice = line.slice(ts, te);
    const unescaped = rawSlice.replace(/\\\|/g, "|");
    spans.push({ text: unescaped, rawStart: ts, rawEnd: te });
  };

  for (let i = start; i < end; i += 1) {
    if (line[i] === "\\" && line[i + 1] === "|") {
      i += 1;
      continue;
    }
    if (line[i] === "|") {
      pushSegment(segStart, i);
      segStart = i + 1;
    }
  }
  pushSegment(segStart, end);
  return spans;
}

function renderedCellLength(rawCell: string, depth = 0): number {
  if (depth > 4) return rawCell.length;
  const tokenRegex =
    /(\*\*[^*]+\*\*|~~[^~]+~~|==[^=]+==|\[[^\]]+\]\([^)]+\)|`[^`]+`|\*[^*]+\*|\\\|)/g;
  let total = 0;
  let pos = 0;
  for (const match of rawCell.matchAll(tokenRegex)) {
    const idx = match.index ?? 0;
    total += idx - pos;
    const token = match[0];
    if (token === "\\|") {
      total += 1;
    } else if (
      (token.startsWith("**") && token.endsWith("**")) ||
      (token.startsWith("~~") && token.endsWith("~~")) ||
      (token.startsWith("==") && token.endsWith("=="))
    ) {
      total += renderedCellLength(token.slice(2, -2), depth + 1);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      total += token.length - 2;
    } else if (token.startsWith("*") && token.endsWith("*")) {
      total += renderedCellLength(token.slice(1, -1), depth + 1);
    } else if (token.startsWith("[")) {
      const closeBracket = token.indexOf("](");
      total +=
        closeBracket > 1
          ? renderedCellLength(token.slice(1, closeBracket), depth + 1)
          : token.length;
    }
    pos = idx + token.length;
  }
  return total + (rawCell.length - pos);
}

/**
 * Maps a character offset inside a rendered table cell's visible text back into
 * the corresponding offset inside the raw Markdown cell text (supporting nested formatting).
 */
export function mapRenderedCellOffsetToRaw(
  rawCell: string,
  renderedOffset: number,
  depth = 0,
): number {
  if (depth > 4) return Math.min(rawCell.length, Math.max(0, renderedOffset));
  const tokenRegex =
    /(\*\*[^*]+\*\*|~~[^~]+~~|==[^=]+==|\[[^\]]+\]\([^)]+\)|`[^`]+`|\*[^*]+\*|\\\|)/g;
  let rawPos = 0;
  let visPos = 0;

  for (const match of rawCell.matchAll(tokenRegex)) {
    const idx = match.index ?? 0;
    const plainLen = idx - rawPos;
    if (renderedOffset <= visPos + plainLen) {
      return rawPos + Math.max(0, renderedOffset - visPos);
    }
    visPos += plainLen;
    rawPos = idx;

    const token = match[0];
    let innerStart = 0;
    let innerRaw = token;
    let recursive = false;

    if (token === "\\|") {
      innerStart = 1;
      innerRaw = "|";
    } else if (
      (token.startsWith("**") && token.endsWith("**")) ||
      (token.startsWith("~~") && token.endsWith("~~")) ||
      (token.startsWith("==") && token.endsWith("=="))
    ) {
      innerStart = 2;
      innerRaw = token.slice(2, -2);
      recursive = true;
    } else if (token.startsWith("`") && token.endsWith("`")) {
      innerStart = 1;
      innerRaw = token.slice(1, -1);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      innerStart = 1;
      innerRaw = token.slice(1, -1);
      recursive = true;
    } else if (token.startsWith("[")) {
      const closeBracket = token.indexOf("](");
      if (closeBracket > 1) {
        innerStart = 1;
        innerRaw = token.slice(1, closeBracket);
        recursive = true;
      }
    }

    const innerVisLen = recursive ? renderedCellLength(innerRaw, depth + 1) : innerRaw.length;
    if (renderedOffset <= visPos + innerVisLen) {
      const localOffset = Math.max(0, renderedOffset - visPos);
      const mappedInner = recursive
        ? mapRenderedCellOffsetToRaw(innerRaw, localOffset, depth + 1)
        : localOffset;
      return rawPos + innerStart + mappedInner;
    }
    visPos += innerVisLen;
    rawPos = idx + token.length;
  }

  return Math.min(rawCell.length, rawPos + Math.max(0, renderedOffset - visPos));
}

export function splitTableRow(line: string): string[] {
  return splitTableRowWithOffsets(line).map((s) => s.text);
}

export function parseAlignmentRow(line: string): ("left" | "center" | "right" | null)[] | null {
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const aligns: ("left" | "center" | "right" | null)[] = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) aligns.push("center");
    else if (right) aligns.push("right");
    else if (left) aligns.push("left");
    else aligns.push(null);
  }
  return aligns;
}

export function parseMarkdownTable(rawText: string): ParsedTable | null {
  const lines = rawText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return null;
  const headerLine = lines[0];
  const sepLine = lines[1];
  if (!headerLine || !sepLine) return null;

  const alignments = parseAlignmentRow(sepLine);
  if (!alignments) return null;

  return {
    headers: splitTableRow(headerLine),
    alignments,
    rows: lines.slice(2).map(splitTableRow),
  };
}

export function parseStandaloneImageLine(line: string): ParsedImage | null {
  const trimmed = line.trim();
  const angleMatch = /^!\[([^\]]*)\]\(<([^>]+)>(?:\s+"([^"]*)")?\)$/.exec(trimmed);
  if (angleMatch) {
    return {
      alt: angleMatch[1] ?? "",
      src: angleMatch[2] ?? "",
      title: angleMatch[3],
    };
  }

  const rawMatch = /^!\[([^\]]*)\]\(([^)"\n]+?)(?:\s+"([^"]*)")?\)$/.exec(trimmed);
  if (rawMatch) {
    const src = (rawMatch[2] ?? "").trim();
    if (src.length === 0) return null;
    return {
      alt: rawMatch[1] ?? "",
      src,
      title: rawMatch[3],
    };
  }
  return null;
}

export function isMarkdownFile(filePath: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(filePath);
}
