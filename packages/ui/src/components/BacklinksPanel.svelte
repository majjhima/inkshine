<script lang="ts">
  import type { Backlink } from "@inkshine/contracts";

  interface Props {
    backlinks: readonly Backlink[];
    collapsed: boolean;
    relativeName: (filePath: string) => string;
    onToggle: () => void;
    onOpen: (link: Backlink) => void;
  }

  let { backlinks, collapsed, relativeName, onToggle, onOpen }: Props = $props();
</script>

<section class="backlinks" aria-label="Backlinks">
  <button type="button" class="backlinks-head" aria-expanded={!collapsed} onclick={onToggle}>
    <span class="chevron" aria-hidden="true">{collapsed ? "▸" : "▾"}</span>
    Backlinks
    <span class="count">{backlinks.length}</span>
  </button>
  {#if !collapsed}
    <div class="backlinks-list">
      {#if backlinks.length === 0}
        <div class="empty">No notes link here.</div>
      {/if}
      {#each backlinks as link, idx (`${link.filePath}:${link.line}:${idx}`)}
        <button type="button" class="link-row" onclick={() => onOpen(link)}>
          <div class="link-head">
            <span class="link-file">{relativeName(link.filePath)}</span>
            <span class="link-line">:{link.line}</span>
          </div>
          <div class="link-preview">{link.text}</div>
        </button>
      {/each}
    </div>
  {/if}
</section>

<style>
  .backlinks {
    border-top: 1px solid var(--ink-border);
    display: flex;
    flex-direction: column;
    max-height: 40%;
    min-height: 0;
    flex-shrink: 0;
  }
  .backlinks-head {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    font-size: 11.5px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    padding: 7px 10px;
    cursor: pointer;
    text-align: left;
  }
  .backlinks-head:hover {
    color: var(--ink-fg);
  }
  .count {
    margin-left: auto;
    color: var(--ink-accent);
  }
  .backlinks-list {
    overflow-y: auto;
    padding: 0 4px 8px;
  }
  .empty {
    padding: 2px 10px 6px;
    font-size: 12px;
    color: var(--ink-muted-fg);
  }
  .link-row {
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
  .link-row:hover,
  .link-row:focus-visible {
    background: var(--ink-surface-elevated);
  }
  .link-head {
    display: flex;
    font-size: 12px;
    color: var(--ink-fg);
  }
  .link-file {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .link-line {
    color: var(--ink-accent);
    flex-shrink: 0;
  }
  .link-preview {
    font-family: ui-monospace, monospace;
    font-size: 11.5px;
    color: var(--ink-muted-fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  @media (hover: none), (pointer: coarse) {
    .backlinks-head {
      min-height: 38px;
    }
    .link-row {
      min-height: 44px;
      padding: 8px 10px;
    }
  }
</style>
