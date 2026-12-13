export interface DiffLine {
  readonly kind: "context" | "add" | "del";
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
}

export interface SideBySideCell {
  readonly line: number;
  readonly text: string;
  readonly kind: "context" | "add" | "del";
}

export interface SideBySideRow {
  readonly left: SideBySideCell | null;
  readonly right: SideBySideCell | null;
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

const MAX_DP_CELLS = 2_500_000;

/**
 * Pure browser-side line diff. Trims shared prefix/suffix first, then runs LCS
 * on the changed middle (falling back to a block diff on gigantic files).
 */
export function computeLineDiff(original: string, modified: string): DiffLine[] {
  const a = splitLines(original);
  const b = splitLines(modified);

  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const out: DiffLine[] = [];
  for (let i = 0; i < prefix; i += 1) {
    out.push({ kind: "context", oldLine: i + 1, newLine: i + 1, text: a[i] ?? "" });
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const n = aMid.length;
  const m = bMid.length;

  if (n === 0) {
    for (let j = 0; j < m; j += 1) {
      out.push({ kind: "add", oldLine: null, newLine: prefix + j + 1, text: bMid[j] ?? "" });
    }
  } else if (m === 0) {
    for (let i = 0; i < n; i += 1) {
      out.push({ kind: "del", oldLine: prefix + i + 1, newLine: null, text: aMid[i] ?? "" });
    }
  } else if (n * m > MAX_DP_CELLS) {
    for (let i = 0; i < n; i += 1) {
      out.push({ kind: "del", oldLine: prefix + i + 1, newLine: null, text: aMid[i] ?? "" });
    }
    for (let j = 0; j < m; j += 1) {
      out.push({ kind: "add", oldLine: null, newLine: prefix + j + 1, text: bMid[j] ?? "" });
    }
  } else {
    const stride = m + 1;
    const dp = new Uint32Array((n + 1) * stride);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        if (aMid[i] === bMid[j]) {
          dp[i * stride + j] = (dp[(i + 1) * stride + (j + 1)] ?? 0) + 1;
        } else {
          const down = dp[(i + 1) * stride + j] ?? 0;
          const right = dp[i * stride + (j + 1)] ?? 0;
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (aMid[i] === bMid[j]) {
        out.push({
          kind: "context",
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
          text: aMid[i] ?? "",
        });
        i += 1;
        j += 1;
      } else if ((dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + (j + 1)] ?? 0)) {
        out.push({ kind: "del", oldLine: prefix + i + 1, newLine: null, text: aMid[i] ?? "" });
        i += 1;
      } else {
        out.push({ kind: "add", oldLine: null, newLine: prefix + j + 1, text: bMid[j] ?? "" });
        j += 1;
      }
    }
    while (i < n) {
      out.push({ kind: "del", oldLine: prefix + i + 1, newLine: null, text: aMid[i] ?? "" });
      i += 1;
    }
    while (j < m) {
      out.push({ kind: "add", oldLine: null, newLine: prefix + j + 1, text: bMid[j] ?? "" });
      j += 1;
    }
  }

  for (let s = 0; s < suffix; s += 1) {
    const oldIdx = a.length - suffix + s;
    const newIdx = b.length - suffix + s;
    out.push({
      kind: "context",
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
      text: a[oldIdx] ?? "",
    });
  }

  return out;
}

/**
 * Pairs adjacent deletions and additions into side-by-side rows for split diff view.
 */
export function toSideBySideRows(lines: readonly DiffLine[]): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i];
    if (!cur) break;
    if (cur.kind === "context") {
      rows.push({
        left: { line: cur.oldLine ?? 0, text: cur.text, kind: "context" },
        right: { line: cur.newLine ?? 0, text: cur.text, kind: "context" },
      });
      i += 1;
      continue;
    }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i]?.kind === "del") {
      dels.push(lines[i] as DiffLine);
      i += 1;
    }
    while (i < lines.length && lines[i]?.kind === "add") {
      adds.push(lines[i] as DiffLine);
      i += 1;
    }
    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k += 1) {
      const d = dels[k];
      const a = adds[k];
      rows.push({
        left: d ? { line: d.oldLine ?? 0, text: d.text, kind: "del" } : null,
        right: a ? { line: a.newLine ?? 0, text: a.text, kind: "add" } : null,
      });
    }
  }
  return rows;
}
