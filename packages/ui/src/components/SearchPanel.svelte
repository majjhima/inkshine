<script lang="ts">
  import type { SearchMatch } from "@inkshine/contracts";

  interface Props {
    query: string;
    caseSensitive: boolean;
    searching: boolean;
    results: readonly SearchMatch[];
    onQueryChange: (next: string) => void;
    onToggleCase: () => void;
    onSelectMatch: (match: SearchMatch) => void;
  }

  let {
    query,
    caseSensitive,
    searching,
    results,
    onQueryChange,
    onToggleCase,
    onSelectMatch,
  }: Props = $props();

  let inputEl: HTMLInputElement | undefined;

  export function focusInput() {
    inputEl?.focus();
    inputEl?.select();
  }
</script>

<div class="search-panel">
  <div class="search-controls">
    <div class="search-input-wrap">
      <input
        bind:this={inputEl}
        type="text"
        value={query}
        placeholder="Search in folder…"
        oninput={(e) => onQueryChange((e.currentTarget as HTMLInputElement).value)}
      />
      {#if query.length > 0}
        <button
          type="button"
          class="clear-btn"
          aria-label="Clear search"
          title="Clear search"
          onclick={() => {
            onQueryChange("");
            inputEl?.focus();
          }}
        >
          ×
        </button>
      {/if}
    </div>
    <button
      type="button"
      class="case-btn"
      class:active={caseSensitive}
      title="Match case"
      onclick={onToggleCase}
    >
      Aa
    </button>
  </div>

  <div class="search-meta">
    {#if searching}
      Searching…
    {:else if query.trim().length > 0}
      {results.length} match{results.length === 1 ? "" : "es"}
    {:else}
      Type to search workspace files
    {/if}
  </div>

  <div class="search-results">
    {#each results as match (`${match.filePath}:${match.line}:${match.column}`)}
      <button type="button" class="match-row" onclick={() => onSelectMatch(match)}>
        <div class="match-head">
          <span class="match-file">{match.relativePath}</span>
          <span class="match-line">:{match.line}</span>
        </div>
        <div class="match-preview">{match.preview}</div>
      </button>
    {/each}
  </div>
</div>

<style>
  .search-panel {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
  }
  .search-controls {
    display: flex;
    gap: 4px;
    padding: 8px;
  }
  .search-input-wrap {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
  }
  .search-controls input {
    width: 100%;
    min-width: 0;
    padding: 5px 24px 5px 8px;
    border-radius: 5px;
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
    color: var(--ink-fg);
    font-size: 13px;
    outline: none;
  }
  .search-controls input:focus {
    border-color: var(--ink-accent);
  }
  .clear-btn {
    position: absolute;
    right: 4px;
    width: 18px;
    height: 18px;
    border: none;
    border-radius: 3px;
    background: transparent;
    color: var(--ink-muted-fg);
    font-size: 14px;
    line-height: 1;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
  }
  .clear-btn:hover {
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
  }
  .case-btn {
    border: 1px solid var(--ink-border);
    background: var(--ink-surface-elevated);
    color: var(--ink-muted-fg);
    border-radius: 5px;
    padding: 0 7px;
    font-size: 12px;
    cursor: pointer;
  }
  .case-btn.active {
    border-color: var(--ink-accent);
    color: var(--ink-accent);
  }
  .search-meta {
    padding: 0 10px 6px;
    font-size: 11.5px;
    color: var(--ink-muted-fg);
  }
  .search-results {
    flex: 1;
    overflow-y: auto;
    padding: 0 4px 8px;
  }
  .match-row {
    width: 100%;
    text-align: left;
    border: none;
    background: transparent;
    padding: 6px 8px;
    border-radius: 5px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .match-row:hover {
    background: var(--ink-surface-elevated);
  }
  .match-head {
    display: flex;
    font-size: 12px;
    color: var(--ink-fg);
  }
  .match-file {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .match-line {
    color: var(--ink-accent);
    flex-shrink: 0;
  }
  .match-preview {
    font-family: ui-monospace, monospace;
    font-size: 11.5px;
    color: var(--ink-muted-fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  @media (hover: none), (pointer: coarse) {
    .search-controls input {
      min-height: 36px;
      font-size: 14px;
    }
    .case-btn {
      min-width: 36px;
      min-height: 36px;
    }
    .clear-btn {
      width: 24px;
      height: 24px;
    }
    .match-row {
      min-height: 44px;
      padding: 8px 10px;
    }
  }
</style>
