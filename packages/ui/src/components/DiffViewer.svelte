<script lang="ts">
  import type { ReviewComment } from "@inkshine/contracts";
  import { computeLineDiff, toSideBySideRows } from "../lib/line-diff.ts";

  interface Props {
    filePath: string;
    original: string;
    modified: string;
    comments: readonly ReviewComment[];
    compact?: boolean;
    onAddComment: (input: {
      filePath: string;
      context: "diff";
      side: "old" | "new";
      startLine: number;
      endLine: number;
      excerpt: string;
      body: string;
    }) => Promise<void>;
    onToggleStatus: (comment: ReviewComment) => void;
    onDeleteComment: (commentId: string) => void;
    onOpenFile: () => void;
    onRefresh: () => void;
    onClose: () => void;
  }

  let {
    filePath,
    original,
    modified,
    comments,
    compact = false,
    onAddComment,
    onToggleStatus,
    onDeleteComment,
    onOpenFile,
    onRefresh,
    onClose,
  }: Props = $props();

  let layout = $state<"unified" | "split">("unified");
  $effect(() => {
    if (compact) layout = "unified";
  });
  let draftSide = $state<"old" | "new" | null>(null);
  let draftStart = $state<number | null>(null);
  let draftEnd = $state<number | null>(null);
  let draftBody = $state("");
  let submitting = $state(false);
  let textareaEl = $state<HTMLTextAreaElement | undefined>(undefined);

  const diffLines = $derived(computeLineDiff(original, modified));
  const splitRows = $derived(toSideBySideRows(diffLines));
  const addedCount = $derived(diffLines.filter((l) => l.kind === "add").length);
  const removedCount = $derived(diffLines.filter((l) => l.kind === "del").length);
  const fileComments = $derived(comments.filter((c) => c.filePath === filePath));

  const origLines = $derived(original.replace(/\r\n/g, "\n").split("\n"));
  const modLines = $derived(modified.replace(/\r\n/g, "\n").split("\n"));

  let diffScrollEl = $state<HTMLDivElement | undefined>(undefined);
  let activeHunkIdx = $state(0);

  const hunkLineIndices = $derived.by(() => {
    const indices: number[] = [];
    let inHunk = false;
    for (let i = 0; i < diffLines.length; i += 1) {
      const changed = diffLines[i]?.kind !== "context";
      if (changed && !inHunk) {
        indices.push(i);
        inHunk = true;
      } else if (!changed) {
        inHunk = false;
      }
    }
    return indices;
  });

  const splitHunkRowMap = $derived.by(() => {
    const map = new Map<number, number>();
    let inHunk = false;
    let hunkIdx = 0;
    for (let i = 0; i < splitRows.length; i += 1) {
      const row = splitRows[i];
      const changed = row?.left?.kind === "del" || row?.right?.kind === "add";
      if (changed && !inHunk) {
        map.set(i, hunkIdx);
        hunkIdx += 1;
        inHunk = true;
      } else if (!changed) {
        inHunk = false;
      }
    }
    return map;
  });

  function jumpHunk(delta: number) {
    if (hunkLineIndices.length === 0 || !diffScrollEl) return;
    activeHunkIdx =
      (activeHunkIdx + delta + hunkLineIndices.length) % hunkLineIndices.length;
    const lineIdx = hunkLineIndices[activeHunkIdx];
    const target = diffScrollEl.querySelector<HTMLElement>(
      layout === "unified" ? `[data-u-idx="${lineIdx}"]` : `[data-s-hunk="${activeHunkIdx}"]`,
    );
    target?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function isCommentStale(comment: ReviewComment): boolean {
    const srcLines = (comment.side ?? "new") === "old" ? origLines : modLines;
    const current = srcLines.slice(comment.startLine - 1, comment.endLine).join("\n");
    return current !== comment.excerpt;
  }

  function selectLine(side: "old" | "new", lineNo: number, extendRange: boolean) {
    if (extendRange && draftSide === side && draftStart !== null) {
      draftEnd = lineNo;
    } else {
      draftSide = side;
      draftStart = lineNo;
      draftEnd = lineNo;
    }
    queueMicrotask(() => textareaEl?.focus());
  }

  const normalizedRange = $derived.by(() => {
    if (draftSide === null || draftStart === null || draftEnd === null) return null;
    return {
      side: draftSide,
      start: Math.min(draftStart, draftEnd),
      end: Math.max(draftStart, draftEnd),
    };
  });

  function isLineSelected(side: "old" | "new", lineNo: number | null): boolean {
    if (!normalizedRange || lineNo === null) return false;
    return (
      normalizedRange.side === side &&
      lineNo >= normalizedRange.start &&
      lineNo <= normalizedRange.end
    );
  }

  function commentsAt(side: "old" | "new", lineNo: number | null): ReviewComment[] {
    if (lineNo === null) return [];
    return fileComments.filter((c) => (c.side ?? "new") === side && c.endLine === lineNo);
  }

  function cancelDraft() {
    draftSide = null;
    draftStart = null;
    draftEnd = null;
    draftBody = "";
  }

  async function submitDraft() {
    const range = normalizedRange;
    const trimmed = draftBody.trim();
    if (!range || !trimmed || submitting) return;
    const srcLines = range.side === "old" ? origLines : modLines;
    const excerpt = srcLines.slice(range.start - 1, range.end).join("\n");
    submitting = true;
    try {
      await onAddComment({
        filePath,
        context: "diff",
        side: range.side,
        startLine: range.start,
        endLine: range.end,
        excerpt,
        body: trimmed,
      });
      cancelDraft();
    } finally {
      submitting = false;
    }
  }
</script>

<section class="diff-viewer" aria-label={`Diff for ${filePath}`}>
  <header class="diff-header">
    <div class="diff-title">
      <span class="diff-badge">DIFF</span>
      <span class="diff-path" title={filePath}>{filePath}</span>
      <span class="diff-counts">
        <span class="add">+{addedCount}</span>
        <span class="del">-{removedCount}</span>
      </span>
    </div>
    <div class="diff-actions">
      {#if hunkLineIndices.length > 0}
        <div class="hunk-nav" role="group" aria-label="Hunk navigation">
          <button
            type="button"
            class="diff-btn"
            title="Previous change hunk"
            aria-label="Previous change hunk"
            onclick={() => jumpHunk(-1)}
          >
            ↑
          </button>
          <span class="hunk-count">
            {Math.min(activeHunkIdx + 1, hunkLineIndices.length)}/{hunkLineIndices.length}
          </span>
          <button
            type="button"
            class="diff-btn"
            title="Next change hunk"
            aria-label="Next change hunk"
            onclick={() => jumpHunk(1)}
          >
            ↓
          </button>
        </div>
      {/if}
      {#if !compact}
        <div class="diff-mode" role="group" aria-label="Diff layout">
          <button
            type="button"
            class:active={layout === "unified"}
            onclick={() => (layout = "unified")}
          >
            Unified
          </button>
          <button type="button" class:active={layout === "split"} onclick={() => (layout = "split")}>
            Split
          </button>
        </div>
      {/if}
      <button type="button" class="diff-btn" onclick={onOpenFile}>Open File</button>
      <button type="button" class="diff-btn" title="Refresh diff" onclick={onRefresh}>↻</button>
      <button type="button" class="diff-btn" aria-label="Close diff" onclick={onClose}>×</button>
    </div>
  </header>

  <div class="diff-hint">
    {compact
      ? "Tap any line to add an AI review comment."
      : "Click any line to add an AI review comment (Shift+click to select a range)."}
  </div>

  <div class="diff-scroll" bind:this={diffScrollEl}>
    {#if diffLines.length === 0}
      <div class="diff-empty">No textual differences.</div>
    {:else if layout === "unified"}
      <div class="diff-table unified">
        {#each diffLines as line, idx (`u-${idx}`)}
          {@const side = line.kind === "del" ? "old" : "new"}
          {@const lineNo = line.kind === "del" ? line.oldLine : line.newLine}
          {@const selected = isLineSelected(side, lineNo)}
          {@const anchoredComments = commentsAt(side, lineNo)}
          <div
            class="diff-line"
            class:add={line.kind === "add"}
            class:del={line.kind === "del"}
            class:selected
            data-u-idx={idx}
            role="button"
            tabindex="0"
            onclick={(e) => {
              if (lineNo !== null) selectLine(side, lineNo, e.shiftKey);
            }}
            onkeydown={(e) => {
              if ((e.key === "Enter" || e.key === " ") && lineNo !== null) {
                e.preventDefault();
                selectLine(side, lineNo, e.shiftKey);
              }
            }}
          >
            <span class="ln old">{line.oldLine ?? ""}</span>
            <span class="ln new">{line.newLine ?? ""}</span>
            <span class="sign">{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}</span>
            <span class="code">{line.text}</span>
          </div>

          {#each anchoredComments as comment (comment.id)}
            <div class="inline-comment" class:resolved={comment.status === "resolved"}>
              <div class="comment-meta">
                <span>
                  {comment.startLine === comment.endLine
                    ? `Line ${comment.startLine}`
                    : `Lines ${comment.startLine}–${comment.endLine}`}
                  ({comment.side ?? "new"})
                  {#if isCommentStale(comment)}
                    <span class="stale-badge" title="Target lines changed since comment was created">
                      Target changed
                    </span>
                  {/if}
                </span>
                <span class="comment-actions">
                  <button type="button" onclick={() => onToggleStatus(comment)}>
                    {comment.status === "open" ? "Resolve" : "Reopen"}
                  </button>
                  <button type="button" onclick={() => onDeleteComment(comment.id)}>Delete</button>
                </span>
              </div>
              <div class="comment-body">{comment.body}</div>
            </div>
          {/each}

          {#if normalizedRange && normalizedRange.side === side && normalizedRange.end === lineNo}
            <div class="comment-composer">
              <div class="composer-head">
                Comment on {normalizedRange.start === normalizedRange.end
                  ? `line ${normalizedRange.start}`
                  : `lines ${normalizedRange.start}–${normalizedRange.end}`} ({normalizedRange.side})
              </div>
              <textarea
                bind:this={textareaEl}
                bind:value={draftBody}
                rows="3"
                placeholder="Write a review comment for the AI agent…"
                onkeydown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Escape") {
                    e.preventDefault();
                    cancelDraft();
                  } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    void submitDraft();
                  }
                }}
              ></textarea>
              <div class="composer-foot">
                <span class="composer-tip">Ctrl+Enter to save · Esc to cancel</span>
                <div class="composer-btns">
                  <button type="button" onclick={cancelDraft}>Cancel</button>
                  <button
                    type="button"
                    class="primary"
                    disabled={!draftBody.trim() || submitting}
                    onclick={() => void submitDraft()}
                  >
                    Add Comment
                  </button>
                </div>
              </div>
            </div>
          {/if}
        {/each}
      </div>
    {:else}
      <div class="diff-table split">
        {#each splitRows as row, idx (`s-${idx}`)}
          {@const leftSelected = isLineSelected("old", row.left?.line ?? null)}
          {@const rightSelected = isLineSelected("new", row.right?.line ?? null)}
          <div class="split-row" data-s-hunk={splitHunkRowMap.get(idx)}>
            <div
              class="split-cell"
              class:del={row.left?.kind === "del"}
              class:empty={row.left === null}
              class:selected={leftSelected}
              role="button"
              tabindex={row.left ? 0 : -1}
              onclick={(e) => {
                if (row.left) selectLine("old", row.left.line, e.shiftKey);
              }}
              onkeydown={(e) => {
                if ((e.key === "Enter" || e.key === " ") && row.left) {
                  e.preventDefault();
                  selectLine("old", row.left.line, e.shiftKey);
                }
              }}
            >
              <span class="ln">{row.left?.line ?? ""}</span>
              <span class="code">{row.left?.text ?? ""}</span>
            </div>
            <div
              class="split-cell"
              class:add={row.right?.kind === "add"}
              class:empty={row.right === null}
              class:selected={rightSelected}
              role="button"
              tabindex={row.right ? 0 : -1}
              onclick={(e) => {
                if (row.right) selectLine("new", row.right.line, e.shiftKey);
              }}
              onkeydown={(e) => {
                if ((e.key === "Enter" || e.key === " ") && row.right) {
                  e.preventDefault();
                  selectLine("new", row.right.line, e.shiftKey);
                }
              }}
            >
              <span class="ln">{row.right?.line ?? ""}</span>
              <span class="code">{row.right?.text ?? ""}</span>
            </div>
          </div>

          {#each [...commentsAt("old", row.left?.line ?? null), ...commentsAt("new", row.right?.line ?? null)] as comment (comment.id)}
            <div class="inline-comment" class:resolved={comment.status === "resolved"}>
              <div class="comment-meta">
                <span>
                  {comment.startLine === comment.endLine
                    ? `Line ${comment.startLine}`
                    : `Lines ${comment.startLine}–${comment.endLine}`}
                  ({comment.side ?? "new"})
                  {#if isCommentStale(comment)}
                    <span class="stale-badge" title="Target lines changed since comment was created">
                      Target changed
                    </span>
                  {/if}
                </span>
                <span class="comment-actions">
                  <button type="button" onclick={() => onToggleStatus(comment)}>
                    {comment.status === "open" ? "Resolve" : "Reopen"}
                  </button>
                  <button type="button" onclick={() => onDeleteComment(comment.id)}>Delete</button>
                </span>
              </div>
              <div class="comment-body">{comment.body}</div>
            </div>
          {/each}

          {#if normalizedRange && ((normalizedRange.side === "old" && normalizedRange.end === row.left?.line) || (normalizedRange.side === "new" && normalizedRange.end === row.right?.line))}
            <div class="comment-composer">
              <div class="composer-head">
                Comment on {normalizedRange.start === normalizedRange.end
                  ? `line ${normalizedRange.start}`
                  : `lines ${normalizedRange.start}–${normalizedRange.end}`} ({normalizedRange.side})
              </div>
              <textarea
                bind:this={textareaEl}
                bind:value={draftBody}
                rows="3"
                placeholder="Write a review comment for the AI agent…"
                onkeydown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Escape") {
                    e.preventDefault();
                    cancelDraft();
                  } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    void submitDraft();
                  }
                }}
              ></textarea>
              <div class="composer-foot">
                <span class="composer-tip">Ctrl+Enter to save · Esc to cancel</span>
                <div class="composer-btns">
                  <button type="button" onclick={cancelDraft}>Cancel</button>
                  <button
                    type="button"
                    class="primary"
                    disabled={!draftBody.trim() || submitting}
                    onclick={() => void submitDraft()}
                  >
                    Add Comment
                  </button>
                </div>
              </div>
            </div>
          {/if}
        {/each}
      </div>
    {/if}
  </div>
</section>

<style>
  .diff-viewer {
    display: flex;
    flex-direction: column;
    height: 100%;
    background: var(--ink-bg);
    color: var(--ink-fg);
    min-height: 0;
  }
  .diff-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 12px;
    background: var(--ink-surface);
    border-bottom: 1px solid var(--ink-border);
    flex-shrink: 0;
  }
  .diff-title {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .diff-badge {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.05em;
    padding: 1px 6px;
    border-radius: 4px;
    background: color-mix(in srgb, var(--ink-accent) 18%, transparent);
    color: var(--ink-accent);
    flex-shrink: 0;
  }
  .diff-path {
    font-size: 13px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .diff-counts {
    display: inline-flex;
    gap: 6px;
    font-family: ui-monospace, monospace;
    font-size: 12px;
    flex-shrink: 0;
  }
  .diff-counts .add {
    color: var(--ink-green);
  }
  .diff-counts .del {
    color: var(--ink-red);
  }
  .diff-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .diff-mode {
    display: inline-flex;
    background: var(--ink-bg);
    border: 1px solid var(--ink-border);
    border-radius: 5px;
    padding: 2px;
  }
  .diff-mode button {
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    font-size: 11.5px;
    padding: 2px 7px;
    border-radius: 3px;
    cursor: pointer;
  }
  .diff-mode button.active {
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
    font-weight: 600;
  }
  .diff-btn {
    border: 1px solid var(--ink-border);
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
    border-radius: 5px;
    padding: 2px 8px;
    font-size: 12px;
    cursor: pointer;
  }
  .diff-btn:hover {
    border-color: var(--ink-accent);
  }
  .hunk-nav {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }
  .hunk-count {
    font-size: 11px;
    font-family: ui-monospace, monospace;
    color: var(--ink-muted-fg);
    min-width: 28px;
    text-align: center;
  }
  .stale-badge {
    margin-left: 6px;
    padding: 0 5px;
    border-radius: 4px;
    font-size: 10.5px;
    background: color-mix(in srgb, var(--ink-orange) 18%, transparent);
    color: var(--ink-orange);
  }
  .diff-hint {
    padding: 4px 12px;
    font-size: 11.5px;
    color: var(--ink-muted-fg);
    border-bottom: 1px solid var(--ink-border);
    background: color-mix(in srgb, var(--ink-surface) 60%, transparent);
    flex-shrink: 0;
  }
  .diff-scroll {
    flex: 1;
    overflow: auto;
    font-family: var(--ink-font-mono, "JetBrains Mono", ui-monospace, monospace);
    font-size: 13px;
    line-height: 1.55;
  }
  .diff-empty {
    padding: 24px;
    color: var(--ink-muted-fg);
    font-family: system-ui, sans-serif;
  }
  .diff-table {
    min-width: 100%;
    padding: 6px 0 24px;
  }
  .diff-line {
    display: grid;
    grid-template-columns: 44px 44px 18px 1fr;
    padding: 0 12px 0 6px;
    cursor: pointer;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .diff-line:hover {
    background: color-mix(in srgb, var(--ink-surface-elevated) 55%, transparent);
  }
  .diff-line.add,
  .split-cell.add {
    background: color-mix(in srgb, var(--ink-green) 14%, transparent);
  }
  .diff-line.del,
  .split-cell.del {
    background: color-mix(in srgb, var(--ink-red) 14%, transparent);
  }
  .diff-line.selected,
  .split-cell.selected {
    background: color-mix(in srgb, var(--ink-accent) 26%, transparent);
  }
  .ln {
    color: var(--ink-muted-fg);
    text-align: right;
    padding-right: 8px;
    user-select: none;
    font-size: 11.5px;
  }
  .sign {
    text-align: center;
    user-select: none;
    color: var(--ink-muted-fg);
  }
  .diff-line.add .sign {
    color: var(--ink-green);
  }
  .diff-line.del .sign {
    color: var(--ink-red);
  }
  .split-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    border-bottom: 1px solid color-mix(in srgb, var(--ink-border) 30%, transparent);
  }
  .split-cell {
    display: grid;
    grid-template-columns: 44px 1fr;
    padding: 0 10px 0 4px;
    cursor: pointer;
    white-space: pre-wrap;
    word-break: break-word;
    min-width: 0;
  }
  .split-cell:first-child {
    border-right: 1px solid var(--ink-border);
  }
  .split-cell.empty {
    background: color-mix(in srgb, var(--ink-surface) 45%, transparent);
    cursor: default;
  }
  .inline-comment {
    margin: 6px 16px;
    padding: 8px 10px;
    border: 1px solid var(--ink-accent);
    border-radius: 6px;
    background: var(--ink-surface);
    font-family: system-ui, -apple-system, sans-serif;
    font-size: 12.5px;
  }
  .inline-comment.resolved {
    border-color: var(--ink-border);
    opacity: 0.65;
  }
  .comment-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11.5px;
    color: var(--ink-muted-fg);
    margin-bottom: 4px;
  }
  .comment-actions {
    display: flex;
    gap: 6px;
  }
  .comment-actions button {
    border: 1px solid var(--ink-border);
    background: transparent;
    color: var(--ink-muted-fg);
    border-radius: 4px;
    padding: 1px 6px;
    font-size: 11px;
    cursor: pointer;
  }
  .comment-actions button:hover {
    color: var(--ink-fg);
    background: var(--ink-surface-elevated);
  }
  .comment-body {
    white-space: pre-wrap;
    color: var(--ink-fg);
  }
  .comment-composer {
    margin: 6px 16px 10px;
    padding: 10px;
    border: 1px solid var(--ink-accent);
    border-radius: 7px;
    background: var(--ink-surface);
    font-family: system-ui, -apple-system, sans-serif;
  }
  .composer-head {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--ink-accent);
    margin-bottom: 6px;
  }
  .comment-composer textarea {
    width: 100%;
    resize: vertical;
    padding: 7px 8px;
    border-radius: 5px;
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
    color: var(--ink-fg);
    font: inherit;
    font-size: 13px;
    outline: none;
  }
  .comment-composer textarea:focus {
    border-color: var(--ink-accent);
  }
  .composer-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-top: 6px;
  }
  .composer-tip {
    font-size: 11px;
    color: var(--ink-muted-fg);
  }
  .composer-btns {
    display: flex;
    gap: 6px;
  }
  .composer-btns button {
    border: 1px solid var(--ink-border);
    background: transparent;
    color: var(--ink-fg);
    border-radius: 5px;
    padding: 3px 10px;
    font-size: 12px;
    cursor: pointer;
  }
  .composer-btns button.primary {
    border-color: var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 20%, transparent);
    color: var(--ink-fg);
    font-weight: 600;
  }
  .composer-btns button:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  @media (max-width: 768px) {
    .diff-header {
      flex-wrap: wrap;
      gap: 6px;
      padding: 8px 10px;
    }
    .diff-actions {
      flex-wrap: wrap;
    }
    .diff-btn {
      min-height: 32px;
      padding: 4px 10px;
    }
    .diff-line {
      min-height: 28px;
      align-items: center;
    }
    .composer-btns button {
      min-height: 34px;
      padding: 5px 12px;
    }
  }
</style>
