<script lang="ts">
  import { type KnownWorkspaceEntry, sortKnownWorkspaces } from "@inkshine/contracts";
  import { modalFocus } from "../lib/modal-focus.ts";

  interface Props {
    open: boolean;
    workspaces: readonly KnownWorkspaceEntry[];
    currentRoot: string | null;
    supportsMultipleWindows?: boolean;
    onOpenConnection?: () => void;
    // folderPath null means "pick with the native folder dialog"
    onOpen: (folderPath: string | null, newWindow: boolean) => void;
    onForget: (folderPath: string) => void;
    onClose: () => void;
  }

  let {
    open,
    workspaces,
    currentRoot,
    supportsMultipleWindows = true,
    onOpenConnection,
    onOpen,
    onForget,
    onClose,
  }: Props = $props();
  let sortBy = $state<"recent" | "name">("recent");
  let selectedIndex = $state(0);
  let boxEl = $state<HTMLDivElement | undefined>(undefined);

  // Row 0 is "Open folder…", rows 1..n are known workspaces
  const rows = $derived<(KnownWorkspaceEntry | null)[]>([
    null,
    ...sortKnownWorkspaces(workspaces, sortBy),
  ]);

  function nameOf(p: string): string {
    return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
  }

  $effect(() => {
    if (open) {
      selectedIndex = 0;
    }
  });

  $effect(() => {
    if (selectedIndex >= rows.length) selectedIndex = rows.length - 1;
  });

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      selectedIndex = Math.min(rows.length - 1, selectedIndex + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      selectedIndex = Math.max(0, selectedIndex - 1);
    } else if (event.key === "Enter" && (event.target as HTMLElement).tagName !== "BUTTON") {
      // A focused button handles its own Enter
      event.preventDefault();
      onOpen(rows[selectedIndex]?.path ?? null, event.shiftKey);
    }
  }
</script>

{#if open}
  <div class="palette-backdrop" role="presentation" onclick={onClose}>
    <div
      bind:this={boxEl}
      class="palette-box"
      role="dialog"
      tabindex="-1"
      aria-modal="true"
      aria-label="Workspaces"
      use:modalFocus
      onclick={(e) => e.stopPropagation()}
      onkeydown={onKeydown}
    >
      <div class="ws-header">
        <span class="ws-title">Workspaces</span>
        <div class="ws-header-actions">
          {#if onOpenConnection}
            <button
              type="button"
              class="ws-conn-btn"
              onclick={() => {
                onClose();
                onOpenConnection();
              }}
            >
              Host / Remote…
            </button>
          {/if}
          <button
            type="button"
            class="ws-sort"
            aria-label={`Sorted by ${sortBy === "recent" ? "last visited" : "name"}. Switch sort`}
            onclick={() => (sortBy = sortBy === "recent" ? "name" : "recent")}
          >
            Sort: {sortBy === "recent" ? "Last visited" : "Name"}
          </button>
        </div>
      </div>
      <div class="palette-list" role="listbox" aria-label="Known workspaces">
        {#each rows as row, idx (row?.path ?? "")}
          {@const label = row ? nameOf(row.path) : "Open folder…"}
          <div
            class="ws-row"
            class:selected={idx === selectedIndex}
            class:missing={row !== null && !row.exists}
            role="option"
            aria-selected={idx === selectedIndex}
            aria-label={`Open ${label} in this window`}
            tabindex="-1"
            data-path={row?.path ?? ""}
            onmouseenter={() => (selectedIndex = idx)}
            onclick={() => onOpen(row?.path ?? null, false)}
            onkeydown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onOpen(row?.path ?? null, e.shiftKey);
              }
            }}
          >
            <span class="ws-main">
              <span class="ws-label">
                {label}{#if row && row.path === currentRoot}<span class="ws-tag">current</span>{/if}
              </span>
              <span class="ws-detail">
                {row ? (row.exists ? row.path : `${row.path} (missing)`) : "Choose a folder on disk"}
              </span>
            </span>
            <span class="ws-actions">
              {#if supportsMultipleWindows}
                <button
                  type="button"
                  aria-label={`Open ${label} in a new window`}
                  onclick={(e) => {
                    e.stopPropagation();
                    onOpen(row?.path ?? null, true);
                  }}
                >
                  New window
                </button>
              {/if}
              {#if row}
                <button
                  type="button"
                  aria-label={`Forget ${label}`}
                  onclick={(e) => {
                    e.stopPropagation();
                    onForget(row.path);
                    boxEl?.focus(); // the clicked row is about to disappear
                  }}
                >
                  Forget
                </button>
              {/if}
            </span>
          </div>
        {/each}
      </div>
      <div class="ws-hint">↑↓ select · Enter open here · Shift+Enter new window · Esc close</div>
    </div>
  </div>
{/if}

<style>
  /* Same look as CommandPalette */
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
    outline: none;
  }
  .palette-list {
    max-height: 360px;
    overflow-y: auto;
    padding: 6px;
  }
  .ws-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 14px;
    border-bottom: 1px solid var(--ink-border);
    background: var(--ink-bg);
  }
  .ws-header-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .ws-title {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--ink-fg);
  }
  .ws-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 6px;
    cursor: pointer;
  }
  .ws-row.selected {
    background: color-mix(in srgb, var(--ink-accent) 22%, transparent);
  }
  .ws-row.missing .ws-main {
    opacity: 0.5;
  }
  .ws-main {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .ws-label {
    font-size: 13.5px;
    color: var(--ink-fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ws-tag {
    margin-left: 6px;
    font-size: 10.5px;
    color: var(--ink-accent);
  }
  .ws-detail {
    font-size: 11.5px;
    color: var(--ink-muted-fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ws-actions {
    display: flex;
    gap: 4px;
    flex-shrink: 0;
  }
  .ws-actions button,
  .ws-conn-btn,
  .ws-sort {
    border: 1px solid var(--ink-border);
    background: transparent;
    color: var(--ink-muted-fg);
    font-size: 11px;
    padding: 2px 7px;
    border-radius: 5px;
    cursor: pointer;
  }
  .ws-actions button:hover,
  .ws-conn-btn:hover,
  .ws-sort:hover {
    color: var(--ink-fg);
    background: var(--ink-surface-elevated);
  }
  .ws-hint {
    padding: 6px 14px;
    border-top: 1px solid var(--ink-border);
    font-size: 11px;
    color: var(--ink-muted-fg);
  }
  @media (hover: none), (pointer: coarse) {
    .palette-backdrop {
      padding-top: max(16px, var(--ink-safe-top, 16px));
    }
    .palette-list {
      max-height: min(360px, 55dvh);
    }
    .ws-row {
      padding: 11px 12px;
    }
    .ws-actions button,
    .ws-conn-btn,
    .ws-sort {
      min-height: 34px;
      padding: 4px 10px;
      font-size: 12px;
    }
    .ws-hint {
      display: none;
    }
  }
</style>
