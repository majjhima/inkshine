export interface NavLocation {
  readonly filePath: string;
  readonly line: number;
  readonly col: number;
  readonly scrollTop: number;
}

export interface NavHistoryState {
  readonly back: readonly NavLocation[];
  readonly forward: readonly NavLocation[];
}

export const EMPTY_NAV_HISTORY: NavHistoryState = {
  back: [],
  forward: [],
};

const MAX_NAV_ENTRIES = 100;

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[*~=_]/g, "");
}

/**
 * Generates a GitHub-style heading slug from a Markdown ATX heading's text.
 */
export function slugifyHeading(rawHeading: string): string {
  const cleaned = stripInlineMarkdown(rawHeading)
    .replace(/\s+#+\s*$/, "")
    .trim()
    .toLowerCase();
  return cleaned
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Finds the 1-based line number of a Markdown ATX heading matching `#fragment`.
 * Supports GitHub duplicate-heading suffixes (`heading-1`, `heading-2`) and ignores fenced code blocks.
 */
export function findHeadingLineInText(text: string, rawFragment: string): number | null {
  let frag = rawFragment.replace(/^#/, "").trim();
  if (!frag) return null;
  try {
    frag = decodeURIComponent(frag);
  } catch {
    // Keep original fragment if percent-encoding is malformed
  }
  const targetSlug = frag.toLowerCase();
  const normalizedSlug = slugifyHeading(frag);
  const lines = text.split(/\r?\n/);
  const seenCounts = new Map<string, number>();
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? "";
      const ch = marker[0] as "`" | "~";
      if (fenceChar === null) {
        fenceChar = ch;
        fenceLen = marker.length;
      } else if (
        fenceChar === ch &&
        marker.length >= fenceLen &&
        /^(`{3,}|~{3,})\s*$/.test(trimmed)
      ) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    if (fenceChar !== null) continue;

    const headingMatch = /^#{1,6}\s+(.+)$/.exec(trimmed);
    if (!headingMatch) continue;
    const baseSlug = slugifyHeading(headingMatch[1] ?? "");
    if (!baseSlug) continue;
    const count = seenCounts.get(baseSlug) ?? 0;
    seenCounts.set(baseSlug, count + 1);
    const candidate = count === 0 ? baseSlug : `${baseSlug}-${count}`;
    if (candidate === targetSlug || (normalizedSlug && candidate === normalizedSlug)) {
      return i + 1;
    }
  }
  return null;
}

function sameNavSpot(a: NavLocation, b: NavLocation): boolean {
  return a.filePath === b.filePath && Math.abs(a.line - b.line) <= 2;
}

export function pushNavHistory(
  state: NavHistoryState,
  from: NavLocation,
  to?: { filePath: string; line?: number },
): NavHistoryState {
  if (
    to &&
    to.filePath === from.filePath &&
    to.line !== undefined &&
    Math.abs(to.line - from.line) <= 2
  ) {
    return state;
  }
  const prevTop = state.back[state.back.length - 1];
  const nextBack =
    prevTop && sameNavSpot(prevTop, from)
      ? [...state.back.slice(0, -1), from]
      : [...state.back, from].slice(-MAX_NAV_ENTRIES);
  return {
    back: nextBack,
    forward: [],
  };
}

export function stepNavBack(
  state: NavHistoryState,
  current: NavLocation | null,
): { nextState: NavHistoryState; target: NavLocation | null } {
  const back = [...state.back];
  let target: NavLocation | null = null;
  while (back.length > 0) {
    const candidate = back.pop() ?? null;
    if (!candidate) break;
    if (!current || !sameNavSpot(candidate, current)) {
      target = candidate;
      break;
    }
  }
  if (!target) {
    return { nextState: { back, forward: state.forward }, target: null };
  }
  const nextForward = current
    ? [...state.forward, current].slice(-MAX_NAV_ENTRIES)
    : [...state.forward];
  return {
    nextState: { back, forward: nextForward },
    target,
  };
}

export function stepNavForward(
  state: NavHistoryState,
  current: NavLocation | null,
): { nextState: NavHistoryState; target: NavLocation | null } {
  const forward = [...state.forward];
  let target: NavLocation | null = null;
  while (forward.length > 0) {
    const candidate = forward.pop() ?? null;
    if (!candidate) break;
    if (!current || !sameNavSpot(candidate, current)) {
      target = candidate;
      break;
    }
  }
  if (!target) {
    return { nextState: { back: state.back, forward }, target: null };
  }
  const nextBack = current ? [...state.back, current].slice(-MAX_NAV_ENTRIES) : [...state.back];
  return {
    nextState: { back: nextBack, forward },
    target,
  };
}
