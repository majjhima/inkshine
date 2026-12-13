<script lang="ts">
  import { modalFocus } from "../lib/modal-focus.ts";

  export interface PaletteItem {
    readonly id: string;
    readonly label: string;
    readonly detail?: string;
    readonly shortcut?: string;
    readonly run: () => void;
  }

  interface Props {
    open: boolean;
    placeholder: string;
    items: readonly PaletteItem[];
    onClose: () => void;
  }

  let { open, placeholder, items, onClose }: Props = $props();
  let query = $state("");
  let selectedIndex = $state(0);
  let inputEl = $state<HTMLInputElement | undefined>(undefined);
  let listEl = $state<HTMLDivElement | undefined>(undefined);
  const listboxId = "ink-command-palette-listbox";
  const optionId = (idx: number) => `ink-command-palette-option-${idx}`;

  function fuzzyScore(needle: string, haystack: string): number {
    if (!needle) return 1;
    const n = needle.toLowerCase();
    const h = haystack.toLowerCase();
    const direct = h.indexOf(n);
    if (direct >= 0) return 100 - direct;
    let ni = 0;
    let score = 0;
    for (let hi = 0; hi < h.length && ni < n.length; hi += 1) {
      if (h[hi] === n[ni]) {
        ni += 1;
        score += 1;
      }
    }
    return ni === n.length ? score : -1;
  }

  const filtered = $derived.by(() => {
    const trimmed = query.trim();
    const ranked = items
      .map((item) => ({
        item,
        score: Math.max(
          fuzzyScore(trimmed, item.label),
          item.detail ? fuzzyScore(trimmed, item.detail) : -1,
        ),
      }))
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => b.score - a.score);
    return ranked.slice(0, 60).map((r) => r.item);
  });

  $effect(() => {
    if (open) {
      query = "";
      selectedIndex = 0;
    }
  });

  $effect(() => {
    if (selectedIndex >= filtered.length) {
      selectedIndex = Math.max(0, filtered.length - 1);
    }
  });

  $effect(() => {
    if (!open || !listEl) return;
    listEl
      .querySelector<HTMLElement>(`[data-palette-idx="${selectedIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  });

  function execute(item: PaletteItem | undefined) {
    if (!item) return;
    onClose();
    item.run();
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      selectedIndex = Math.min(filtered.length - 1, selectedIndex + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      selectedIndex = Math.max(0, selectedIndex - 1);
    } else if (event.key === "Enter" && event.target === inputEl) {
      event.preventDefault();
      execute(filtered[selectedIndex]);
    }
  }
</script>

{#if open}
  <div
    class="palette-backdrop"
    role="presentation"
    onclick={onClose}
  >
    <div
      class="palette-box"
      role="dialog"
      tabindex="-1"
      aria-modal="true"
      aria-label="Command palette"
      use:modalFocus={{ initialFocusSelector: ".palette-input" }}
      onclick={(e) => e.stopPropagation()}
      onkeydown={onKeydown}
    >
      <input
        bind:this={inputEl}
        bind:value={query}
        type="text"
        class="palette-input"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded="true"
        aria-controls={listboxId}
        aria-activedescendant={filtered.length > 0 ? optionId(selectedIndex) : undefined}
        aria-label={placeholder}
        {placeholder}
      />
      <div
        bind:this={listEl}
        id={listboxId}
        class="palette-list"
        role="listbox"
        aria-label={placeholder}
      >
        {#if filtered.length === 0}
          <div class="palette-empty">No matches</div>
        {:else}
          {#each filtered as item, idx (item.id)}
            <button
              id={optionId(idx)}
              data-palette-idx={idx}
              type="button"
              class="palette-item"
              class:selected={idx === selectedIndex}
              role="option"
              aria-selected={idx === selectedIndex}
              onmouseenter={() => (selectedIndex = idx)}
              onclick={() => execute(item)}
            >
              <span class="palette-main">
                <span class="palette-label">{item.label}</span>
                {#if item.detail}
                  <span class="palette-detail">{item.detail}</span>
                {/if}
              </span>
              {#if item.shortcut}
                <kbd class="palette-kbd">{item.shortcut}</kbd>
              {/if}
            </button>
          {/each}
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .palette-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.45);
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding-top: 64px;
    z-index: 100;
  }
  .palette-box {
    width: min(620px, calc(100vw - 32px));
    background: var(--ink-surface);
    border: 1px solid var(--ink-border);
    border-radius: 10px;
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
    overflow: hidden;
  }
  .palette-input {
    width: 100%;
    padding: 12px 14px;
    border: none;
    border-bottom: 1px solid var(--ink-border);
    background: var(--ink-bg);
    color: var(--ink-fg);
    font-size: 14px;
    outline: none;
  }
  .palette-list {
    max-height: 360px;
    overflow-y: auto;
    padding: 6px;
  }
  .palette-item {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 10px;
    border: none;
    border-radius: 6px;
    background: transparent;
    text-align: left;
    cursor: pointer;
  }
  .palette-item.selected {
    background: color-mix(in srgb, var(--ink-accent) 22%, transparent);
  }
  .palette-item:focus-visible {
    outline: 1px solid var(--ink-accent);
    outline-offset: -1px;
  }
  .palette-main {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .palette-label {
    font-size: 13.5px;
    color: var(--ink-fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .palette-detail {
    font-size: 11.5px;
    color: var(--ink-muted-fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .palette-kbd {
    font-size: 11px;
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--ink-surface-elevated);
    border: 1px solid var(--ink-border);
    color: var(--ink-muted-fg);
    flex-shrink: 0;
  }
  .palette-empty {
    padding: 18px;
    text-align: center;
    color: var(--ink-muted-fg);
    font-size: 13px;
  }
  @media (max-width: 768px) {
    .palette-backdrop {
      padding-top: max(16px, var(--ink-safe-top, 16px));
    }
    .palette-list {
      max-height: min(360px, 50dvh);
    }
    .palette-item {
      padding: 11px 12px;
    }
  }
  @media (hover: none), (pointer: coarse) {
    .palette-kbd {
      display: none;
    }
  }
</style>
