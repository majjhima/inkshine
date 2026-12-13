<script lang="ts">
  import type { FileTreeNode } from "@inkshine/contracts";
  import FileIcon from "./FileIcon.svelte";
  import Self from "./FileTreeNodeView.svelte";

  interface Props {
    node: FileTreeNode;
    depth: number;
    activePath: string | null;
    expandedDirs: ReadonlySet<string>;
    creatingInDir: string | null;
    renamingPath: string | null;
    confirmingTrashPath: string | null;
    onToggleDir: (dirPath: string) => void;
    onExpandDir: (dirPath: string) => void;
    onOpenFile: (path: string) => void;
    onStartCreateInDir: (dirPath: string) => void;
    onSubmitCreate: (dirPath: string, relativeName: string) => void;
    onCancelCreate: () => void;
    onStartRename: (node: FileTreeNode) => void;
    onSubmitRename: (node: FileTreeNode, newName: string) => void;
    onCancelRename: () => void;
    onRequestTrash: (node: FileTreeNode) => void;
    onConfirmTrash: (node: FileTreeNode) => void;
    onCancelTrash: () => void;
  }

  let {
    node,
    depth,
    activePath,
    expandedDirs,
    creatingInDir,
    renamingPath,
    confirmingTrashPath,
    onToggleDir,
    onExpandDir,
    onOpenFile,
    onStartCreateInDir,
    onSubmitCreate,
    onCancelCreate,
    onStartRename,
    onSubmitRename,
    onCancelRename,
    onRequestTrash,
    onConfirmTrash,
    onCancelTrash,
  }: Props = $props();

  const isCreatingHere = $derived(node.kind === "directory" && creatingInDir === node.path);
  const isExpanded = $derived(
    node.kind === "directory" && (isCreatingHere || expandedDirs.has(node.path)),
  );
  const isRenamingHere = $derived(renamingPath === node.path);
  const isConfirmingTrashHere = $derived(confirmingTrashPath === node.path);

  let createDraft = $state("");
  let createInputEl = $state<HTMLInputElement | undefined>(undefined);
  let renameDraft = $state("");
  let renameInputEl = $state<HTMLInputElement | undefined>(undefined);
  let touchActionsOpen = $state(false);

  $effect(() => {
    if (isCreatingHere) {
      createDraft = "";
      queueMicrotask(() => createInputEl?.focus());
    }
  });

  $effect(() => {
    if (isRenamingHere) {
      renameDraft = node.name;
      queueMicrotask(() => {
        renameInputEl?.focus();
        renameInputEl?.select();
      });
    }
  });

  function handleClick() {
    if (isRenamingHere || isConfirmingTrashHere) return;
    if (node.kind === "directory") {
      onToggleDir(node.path);
    } else {
      onOpenFile(node.path);
    }
  }

  function submitCreate() {
    const trimmed = createDraft.trim();
    if (!trimmed) {
      onCancelCreate();
      return;
    }
    onSubmitCreate(node.path, trimmed);
  }

  function submitRename() {
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === node.name) {
      onCancelRename();
      return;
    }
    onSubmitRename(node, trimmed);
  }
</script>

<div class="tree-item-wrap">
  <div
    class="tree-row"
    class:active={node.path === activePath}
    class:actions-open={touchActionsOpen}
    style:padding-left={`${10 + depth * 14}px`}
    role="treeitem"
    aria-selected={node.path === activePath}
    aria-expanded={node.kind === "directory" ? isExpanded : undefined}
    tabindex="0"
    onclick={handleClick}
    onkeydown={(e) => {
      if (e.target !== e.currentTarget) return;
      if (isRenamingHere || isConfirmingTrashHere) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        handleClick();
      }
    }}
  >
    <span class="glyph">
      {#if node.kind === "directory"}
        {isExpanded ? "▾" : "▸"}
      {/if}
    </span>
    <FileIcon name={node.name} kind={node.kind} expanded={isExpanded} size={15} />

    {#if isRenamingHere}
      <input
        bind:this={renameInputEl}
        bind:value={renameDraft}
        class="inline-input"
        type="text"
        aria-label={`Rename ${node.name}`}
        onclick={(e) => e.stopPropagation()}
        onkeydown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            submitRename();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancelRename();
          }
        }}
        onblur={submitRename}
      />
    {:else if isConfirmingTrashHere}
      <span class="trash-confirm" onclick={(e) => e.stopPropagation()} role="presentation">
        <span class="trash-label">Trash {node.name}?</span>
        <button type="button" class="trash-yes" onclick={() => onConfirmTrash(node)}>Yes</button>
        <button type="button" class="trash-no" onclick={onCancelTrash}>No</button>
      </span>
    {:else}
      <span class="label" title={node.relativePath}>{node.name}</span>
      <span class="row-actions">
        {#if node.kind === "directory"}
          <button
            type="button"
            title={`New file in ${node.name}`}
            aria-label={`New file in ${node.name}`}
            onclick={(e) => {
              e.stopPropagation();
              touchActionsOpen = false;
              onExpandDir(node.path);
              onStartCreateInDir(node.path);
            }}
          >
            +
          </button>
        {/if}
        <button
          type="button"
          title="Rename"
          aria-label={`Rename ${node.name}`}
          onclick={(e) => {
            e.stopPropagation();
            touchActionsOpen = false;
            onStartRename(node);
          }}
        >
          ✎
        </button>
        <button
          type="button"
          title="Move to trash"
          aria-label={`Move ${node.name} to trash`}
          onclick={(e) => {
            e.stopPropagation();
            touchActionsOpen = false;
            onRequestTrash(node);
          }}
        >
          ×
        </button>
      </span>
      <button
        type="button"
        class="row-actions-toggle"
        aria-label={`Actions for ${node.name}`}
        aria-expanded={touchActionsOpen}
        onclick={(e) => {
          e.stopPropagation();
          touchActionsOpen = !touchActionsOpen;
        }}
      >
        ⋯
      </button>
    {/if}
  </div>

  {#if isCreatingHere}
    <div class="inline-create-row" style:padding-left={`${24 + depth * 14}px`}>
      <input
        bind:this={createInputEl}
        bind:value={createDraft}
        class="inline-input"
        type="text"
        aria-label={`New file in ${node.name}`}
        placeholder="new-file.md"
        onkeydown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            submitCreate();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancelCreate();
          }
        }}
        onblur={submitCreate}
      />
    </div>
  {/if}

  {#if node.kind === "directory" && isExpanded && node.children}
    {#each node.children as child (child.path)}
      <Self
        node={child}
        depth={depth + 1}
        {activePath}
        {expandedDirs}
        {creatingInDir}
        {renamingPath}
        {confirmingTrashPath}
        {onToggleDir}
        {onExpandDir}
        {onOpenFile}
        {onStartCreateInDir}
        {onSubmitCreate}
        {onCancelCreate}
        {onStartRename}
        {onSubmitRename}
        {onCancelRename}
        {onRequestTrash}
        {onConfirmTrash}
        {onCancelTrash}
      />
    {/each}
  {/if}
</div>

<style>
  .tree-row {
    display: flex;
    align-items: center;
    gap: 5px;
    height: 27px;
    padding-right: 6px;
    font-size: 13px;
    cursor: pointer;
    user-select: none;
    color: var(--ink-fg);
    border-radius: 4px;
    margin: 0 4px;
  }
  .tree-row:hover {
    background: var(--ink-surface-elevated);
  }
  .tree-row.active {
    background: color-mix(in srgb, var(--ink-accent) 20%, transparent);
    color: var(--ink-fg);
  }
  .glyph {
    width: 10px;
    text-align: center;
    font-size: 11px;
    color: var(--ink-muted-fg);
    flex-shrink: 0;
  }
  .label {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .row-actions {
    display: none;
    gap: 2px;
  }
  .tree-row:hover .row-actions,
  .tree-row:focus-within .row-actions {
    display: flex;
  }
  .row-actions button {
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    cursor: pointer;
    padding: 0 4px;
    border-radius: 3px;
    font-size: 12px;
  }
  .row-actions button:hover {
    background: var(--ink-border);
    color: var(--ink-fg);
  }
  .row-actions-toggle {
    display: none;
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    cursor: pointer;
    border-radius: 4px;
    font-size: 15px;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  @media (hover: none), (pointer: coarse) {
    .tree-row {
      height: 40px;
      font-size: 13.5px;
    }
    .row-actions-toggle {
      display: inline-flex;
      width: 34px;
      height: 34px;
    }
    .tree-row.actions-open .row-actions {
      display: flex;
    }
    .row-actions button {
      min-width: 32px;
      height: 32px;
      font-size: 14px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .inline-input {
      height: 32px;
      font-size: 13.5px;
    }
    .trash-yes,
    .trash-no {
      padding: 4px 10px;
      font-size: 12px;
    }
  }
  .inline-create-row {
    padding: 2px 8px 2px 0;
  }
  .inline-input {
    width: 100%;
    height: 22px;
    padding: 0 6px;
    border: 1px solid var(--ink-accent);
    border-radius: 4px;
    background: var(--ink-bg);
    color: var(--ink-fg);
    font-size: 12.5px;
    outline: none;
  }
  .trash-confirm {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 1;
    min-width: 0;
    font-size: 12px;
  }
  .trash-label {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ink-orange);
  }
  .trash-yes,
  .trash-no {
    border: 1px solid var(--ink-border);
    border-radius: 3px;
    padding: 1px 5px;
    font-size: 11px;
    cursor: pointer;
    background: var(--ink-surface-elevated);
  }
  .trash-yes {
    border-color: var(--ink-red);
    color: var(--ink-red);
  }
</style>
