<script lang="ts">
  import type { ReviewComment } from "@inkshine/contracts";

  interface Props {
    comments: readonly ReviewComment[];
    collapsed: boolean;
    onToggleCollapse: () => void;
    onCopyPrompt: () => void;
    onExportFile?: () => void;
    onOpenComment: (comment: ReviewComment) => void;
    onToggleStatus: (comment: ReviewComment) => void;
    onDelete: (commentId: string) => void;
  }

  let {
    comments,
    collapsed,
    onToggleCollapse,
    onCopyPrompt,
    onExportFile,
    onOpenComment,
    onToggleStatus,
    onDelete,
  }: Props = $props();

  let showResolved = $state(false);
  const openCount = $derived(comments.filter((c) => c.status === "open").length);
  const visibleComments = $derived(
    showResolved ? comments : comments.filter((c) => c.status === "open"),
  );
</script>

<section class="review-panel" aria-label="Review comments">
  <div class="review-head">
    <button
      type="button"
      class="review-toggle"
      aria-expanded={!collapsed}
      onclick={onToggleCollapse}
    >
      <span class="chevron" aria-hidden="true">{collapsed ? "▸" : "▾"}</span>
      Review
      <span class="count">{openCount}</span>
    </button>
    {#if openCount > 0}
      <div class="review-head-actions">
        <button
          type="button"
          class="copy-prompt-btn"
          title="Copy open review comments as AI prompt"
          onclick={onCopyPrompt}
        >
          Copy Prompt
        </button>
        {#if onExportFile}
          <button
            type="button"
            class="copy-prompt-btn"
            title="Write latest-review.md and copy its file path"
            onclick={onExportFile}
          >
            Export File
          </button>
        {/if}
      </div>
    {/if}
  </div>

  {#if !collapsed}
    <div class="review-controls">
      <button
        type="button"
        class="filter-btn"
        class:active={!showResolved}
        onclick={() => (showResolved = false)}
      >
        Open ({openCount})
      </button>
      <button
        type="button"
        class="filter-btn"
        class:active={showResolved}
        onclick={() => (showResolved = true)}
      >
        All ({comments.length})
      </button>
    </div>

    <div class="review-list">
      {#if visibleComments.length === 0}
        <div class="empty">
          {comments.length === 0 ? "No review comments yet." : "No open review comments."}
        </div>
      {:else}
        {#each visibleComments as comment (comment.id)}
          <div class="review-item" class:resolved={comment.status === "resolved"}>
            <button
              type="button"
              class="review-open"
              onclick={() => onOpenComment(comment)}
            >
              <div class="review-loc">
                <span class="review-file">{comment.filePath}</span>
                <span class="review-lines">
                  :{comment.startLine === comment.endLine
                    ? comment.startLine
                    : `${comment.startLine}-${comment.endLine}`}
                </span>
              </div>
              <div class="review-body">{comment.body}</div>
            </button>
            <div class="review-item-actions">
              <button type="button" onclick={() => onToggleStatus(comment)}>
                {comment.status === "open" ? "Resolve" : "Reopen"}
              </button>
              <button type="button" onclick={() => onDelete(comment.id)}>×</button>
            </div>
          </div>
        {/each}
      {/if}
    </div>
  {/if}
</section>

<style>
  .review-panel {
    border-top: 1px solid var(--ink-border);
    display: flex;
    flex-direction: column;
    max-height: 42%;
    min-height: 0;
    flex-shrink: 0;
  }
  .review-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 5px 8px;
  }
  .review-toggle {
    display: flex;
    align-items: center;
    gap: 6px;
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    font-size: 11.5px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    cursor: pointer;
    padding: 2px;
  }
  .review-toggle:hover {
    color: var(--ink-fg);
  }
  .count {
    color: var(--ink-accent);
  }
  .review-head-actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .copy-prompt-btn {
    border: 1px solid var(--ink-border);
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
    border-radius: 4px;
    padding: 2px 7px;
    font-size: 11px;
    cursor: pointer;
  }
  .copy-prompt-btn:hover {
    border-color: var(--ink-accent);
    color: var(--ink-accent);
  }
  .review-controls {
    display: flex;
    gap: 4px;
    padding: 0 8px 4px;
  }
  .filter-btn {
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    font-size: 11px;
    padding: 2px 6px;
    border-radius: 4px;
    cursor: pointer;
  }
  .filter-btn.active {
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
  }
  .review-list {
    overflow-y: auto;
    padding: 0 4px 8px;
  }
  .empty {
    padding: 4px 8px 6px;
    font-size: 12px;
    color: var(--ink-muted-fg);
  }
  .review-item {
    display: flex;
    align-items: flex-start;
    gap: 4px;
    padding: 4px 6px;
    border-radius: 5px;
  }
  .review-item:hover {
    background: var(--ink-surface-elevated);
  }
  .review-item.resolved {
    opacity: 0.6;
  }
  .review-open {
    flex: 1;
    min-width: 0;
    border: none;
    background: transparent;
    text-align: left;
    padding: 0;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .review-loc {
    display: flex;
    font-size: 11.5px;
    color: var(--ink-fg);
  }
  .review-file {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .review-lines {
    color: var(--ink-accent);
    flex-shrink: 0;
  }
  .review-body {
    font-size: 12px;
    color: var(--ink-muted-fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .review-item-actions {
    display: flex;
    gap: 3px;
    flex-shrink: 0;
  }
  .review-item-actions button {
    border: 1px solid var(--ink-border);
    background: transparent;
    color: var(--ink-muted-fg);
    border-radius: 3px;
    font-size: 10.5px;
    padding: 1px 5px;
    cursor: pointer;
  }
  .review-item-actions button:hover {
    color: var(--ink-fg);
    border-color: var(--ink-accent);
  }
  @media (hover: none), (pointer: coarse) {
    .review-toggle {
      min-height: 34px;
    }
    .copy-prompt-btn,
    .filter-btn {
      min-height: 32px;
      padding: 4px 10px;
    }
    .review-item {
      padding: 8px 6px;
    }
    .review-item-actions button {
      min-height: 32px;
      padding: 3px 8px;
      font-size: 11.5px;
    }
  }
</style>
