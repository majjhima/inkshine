<script lang="ts">
  import type { GitDiffFileStat } from "@inkshine/contracts";

  interface Props {
    isGitRepo: boolean;
    loading: boolean;
    stats: readonly GitDiffFileStat[];
    selectedFile: string | null;
    onSelectDiff: (filePath: string) => void;
    onOpenFile: (filePath: string) => void;
    onRefresh: () => void;
  }

  let { isGitRepo, loading, stats, selectedFile, onSelectDiff, onOpenFile, onRefresh }: Props =
    $props();
</script>

<div class="changes-panel">
  <div class="changes-bar">
    <span class="changes-summary">
      {#if !isGitRepo}
        Not a git repo
      {:else if loading}
        Refreshing…
      {:else if stats.length === 0}
        Working tree clean
      {:else}
        {stats.length} changed file{stats.length === 1 ? "" : "s"}
      {/if}
    </span>
    {#if isGitRepo}
      <button
        type="button"
        class="changes-refresh"
        title="Refresh git status"
        aria-label="Refresh git status"
        onclick={onRefresh}
      >
        ↻
      </button>
    {/if}
  </div>

  <div class="changes-list">
    {#if isGitRepo && stats.length === 0 && !loading}
      <div class="changes-empty">No uncommitted changes.</div>
    {:else if !isGitRepo}
      <div class="changes-empty">Open a git repository to inspect working-tree diffs.</div>
    {:else}
      {#each stats as item (item.filePath)}
        <div
          class="change-row"
          class:active={selectedFile === item.filePath}
          role="button"
          tabindex="0"
          onclick={() => onSelectDiff(item.filePath)}
          onkeydown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onSelectDiff(item.filePath);
            }
          }}
        >
          <span
            class="status-badge"
            class:st-m={item.status === "M"}
            class:st-a={item.status === "A"}
            class:st-d={item.status === "D"}
            class:st-r={item.status === "R"}
            class:st-u={item.status === "?"}
            title={item.staged ? `Staged (${item.status})` : `Unstaged (${item.status})`}
          >
            {item.status}
          </span>
          <span class="change-path" title={item.filePath}>{item.filePath}</span>
          <span class="change-delta">
            {#if item.added > 0}
              <span class="delta-add">+{item.added}</span>
            {/if}
            {#if item.removed > 0}
              <span class="delta-del">-{item.removed}</span>
            {/if}
          </span>
          {#if item.status !== "D"}
            <button
              type="button"
              class="open-file-btn"
              title={`Open ${item.filePath} in editor`}
              aria-label={`Open ${item.filePath} in editor`}
              onclick={(e) => {
                e.stopPropagation();
                onOpenFile(item.filePath);
              }}
            >
              ✎
            </button>
          {/if}
        </div>
      {/each}
    {/if}
  </div>
</div>

<style>
  .changes-panel {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
  .changes-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 10px;
    font-size: 11.5px;
    color: var(--ink-muted-fg);
    border-bottom: 1px solid var(--ink-border);
  }
  .changes-refresh {
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    width: 22px;
    height: 22px;
    border-radius: 4px;
    cursor: pointer;
    font-size: 13px;
  }
  .changes-refresh:hover {
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
  }
  .changes-list {
    flex: 1;
    overflow-y: auto;
    padding: 4px 0 8px;
  }
  .changes-empty {
    padding: 14px 12px;
    font-size: 12.5px;
    color: var(--ink-muted-fg);
  }
  .change-row {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 8px;
    margin: 0 4px;
    border-radius: 4px;
    cursor: pointer;
    font-size: 12.5px;
    color: var(--ink-fg);
    user-select: none;
  }
  .change-row:hover {
    background: var(--ink-surface-elevated);
  }
  .change-row.active {
    background: color-mix(in srgb, var(--ink-accent) 20%, transparent);
  }
  .status-badge {
    width: 16px;
    text-align: center;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    flex-shrink: 0;
  }
  .st-m {
    color: var(--ink-orange);
  }
  .st-a {
    color: var(--ink-green);
  }
  .st-d {
    color: var(--ink-red);
  }
  .st-r {
    color: var(--ink-cyan);
  }
  .st-u {
    color: var(--ink-muted-fg);
  }
  .change-path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .change-delta {
    display: inline-flex;
    gap: 4px;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    flex-shrink: 0;
  }
  .delta-add {
    color: var(--ink-green);
  }
  .delta-del {
    color: var(--ink-red);
  }
  .open-file-btn {
    display: none;
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    cursor: pointer;
    padding: 0 4px;
    border-radius: 3px;
    font-size: 12px;
  }
  .change-row:hover .open-file-btn,
  .change-row:focus-within .open-file-btn {
    display: inline-flex;
  }
  .open-file-btn:hover {
    background: var(--ink-border);
    color: var(--ink-fg);
  }
  @media (hover: none), (pointer: coarse) {
    .changes-refresh {
      width: 34px;
      height: 34px;
      font-size: 16px;
    }
    .change-row {
      height: 40px;
      font-size: 13px;
    }
    .open-file-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 34px;
      min-height: 34px;
      font-size: 14px;
    }
  }
</style>
