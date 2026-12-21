<script lang="ts">
  import type { EditorView } from "@codemirror/view";
  import type { EditorMode } from "@inkshine/contracts";
  import {
    editorIndentTab,
    editorRedo,
    editorUndo,
    insertLinePrefix,
    insertOrWrapSelection,
    moveEditorCursor,
    openEditorSearch,
    openLinkOrWikilinkAtCursor,
    sendVimKeyOrInsert,
    triggerEditorEscape,
  } from "@inkshine/editor-core";

  interface Props {
    view: EditorView | null;
    isMarkdown: boolean;
    mode: EditorMode;
    vimEnabled: boolean;
    dirty: boolean;
    locked?: boolean;
    onLockedAction?: () => void;
    onSave: () => void;
    onCycleMode: () => void;
    onSetMode?: (mode: EditorMode) => void;
  }

  let {
    view,
    isMarkdown,
    mode,
    vimEnabled,
    dirty,
    locked = false,
    onLockedAction,
    onSave,
    onCycleMode,
    onSetMode,
  }: Props = $props();

  function keepFocus(event: PointerEvent) {
    event.preventDefault();
  }

  function withView(fn: (v: EditorView) => void) {
    if (!view) return;
    fn(view);
  }

  function withEditableView(fn: (v: EditorView) => void) {
    if (locked) {
      onLockedAction?.();
      return;
    }
    if (!view) return;
    fn(view);
  }

  function handleSaveClick() {
    if (locked) {
      onLockedAction?.();
      return;
    }
    onSave();
  }
</script>

<div class="mobile-toolbar" role="toolbar" aria-label="Editor touch toolbar">
  {#if isMarkdown && mode === "reading"}
    <button
      type="button"
      class="tb-btn accent"
      data-action="edit-live"
      onpointerdown={keepFocus}
      onclick={() => (onSetMode ? onSetMode("wysiwyg") : onCycleMode())}
    >
      Edit
    </button>
    <button
      type="button"
      class="tb-btn"
      data-action="mode-raw"
      onpointerdown={keepFocus}
      onclick={() => (onSetMode ? onSetMode("raw") : onCycleMode())}
    >
      Raw
    </button>
    <button
      type="button"
      class="tb-btn"
      data-action="find"
      onpointerdown={keepFocus}
      onclick={() => withView((v) => openEditorSearch(v))}
    >
      Find
    </button>
  {:else}
    {#if vimEnabled}
      <button
        type="button"
        class="tb-btn vim-esc"
        data-action="vim-esc"
        aria-label="Vim Escape"
        onpointerdown={keepFocus}
        onclick={() => withView((v) => triggerEditorEscape(v))}
      >
        Esc
      </button>
    {/if}

    <button
      type="button"
      class="tb-btn"
      class:locked-btn={locked}
      data-action="tab"
      aria-label="Indent"
      onpointerdown={keepFocus}
      onclick={() => withEditableView((v) => editorIndentTab(v))}
    >
      Tab
    </button>

    <button
      type="button"
      class="tb-btn icon"
      data-action="left"
      aria-label="Move cursor left"
      onpointerdown={keepFocus}
      onclick={() => withView((v) => moveEditorCursor(v, "left"))}
    >
      ←
    </button>
    <button
      type="button"
      class="tb-btn icon"
      data-action="down"
      aria-label="Move cursor down"
      onpointerdown={keepFocus}
      onclick={() => withView((v) => moveEditorCursor(v, "down"))}
    >
      ↓
    </button>
    <button
      type="button"
      class="tb-btn icon"
      data-action="up"
      aria-label="Move cursor up"
      onpointerdown={keepFocus}
      onclick={() => withView((v) => moveEditorCursor(v, "up"))}
    >
      ↑
    </button>
    <button
      type="button"
      class="tb-btn icon"
      data-action="right"
      aria-label="Move cursor right"
      onpointerdown={keepFocus}
      onclick={() => withView((v) => moveEditorCursor(v, "right"))}
    >
      →
    </button>

    {#if vimEnabled}
      <button
        type="button"
        class="tb-btn"
        class:locked-btn={locked}
        data-action="vim-colon"
        aria-label="Vim command"
        onpointerdown={keepFocus}
        onclick={() => withEditableView((v) => sendVimKeyOrInsert(v, ":"))}
      >
        :
      </button>
      <button
        type="button"
        class="tb-btn"
        class:locked-btn={locked}
        data-action="vim-slash"
        aria-label="Vim search"
        onpointerdown={keepFocus}
        onclick={() => withEditableView((v) => sendVimKeyOrInsert(v, "/"))}
      >
        /
      </button>
    {/if}

    <button
      type="button"
      class="tb-btn"
      class:locked-btn={locked}
      data-action="undo"
      aria-label="Undo"
      onpointerdown={keepFocus}
      onclick={() => withEditableView((v) => editorUndo(v))}
    >
      ↶
    </button>
    <button
      type="button"
      class="tb-btn"
      class:locked-btn={locked}
      data-action="redo"
      aria-label="Redo"
      onpointerdown={keepFocus}
      onclick={() => withEditableView((v) => editorRedo(v))}
    >
      ↷
    </button>

    <button
      type="button"
      class="tb-btn"
      class:dirty
      class:locked-btn={locked}
      data-action="save"
      aria-label="Save file"
      onpointerdown={keepFocus}
      onclick={handleSaveClick}
    >
      Save
    </button>

    <button
      type="button"
      class="tb-btn"
      data-action="find"
      aria-label="Find in file"
      onpointerdown={keepFocus}
      onclick={() => withView((v) => openEditorSearch(v))}
    >
      Find
    </button>

    {#if isMarkdown}
      <button
        type="button"
        class="tb-btn"
        data-action="open-link"
        aria-label="Follow link at cursor"
        onpointerdown={keepFocus}
        onclick={() => withView((v) => openLinkOrWikilinkAtCursor(v))}
      >
        Link
      </button>
      <button
        type="button"
        class="tb-btn"
        class:locked-btn={locked}
        data-action="md-heading"
        aria-label="Cycle heading"
        onpointerdown={keepFocus}
        onclick={() => withEditableView((v) => insertLinePrefix(v, "# "))}
      >
        #
      </button>
      <button
        type="button"
        class="tb-btn"
        class:locked-btn={locked}
        data-action="md-task"
        aria-label="Toggle task checkbox"
        onpointerdown={keepFocus}
        onclick={() => withEditableView((v) => insertLinePrefix(v, "- [ ] "))}
      >
        ☐
      </button>
      <button
        type="button"
        class="tb-btn"
        class:locked-btn={locked}
        data-action="md-bold"
        aria-label="Bold"
        onpointerdown={keepFocus}
        onclick={() => withEditableView((v) => insertOrWrapSelection(v, "**", "**"))}
      >
        **
      </button>
      <button
        type="button"
        class="tb-btn"
        class:locked-btn={locked}
        data-action="md-code"
        aria-label="Inline code"
        onpointerdown={keepFocus}
        onclick={() => withEditableView((v) => insertOrWrapSelection(v, "`", "`"))}
      >
        `
      </button>
      <button
        type="button"
        class="tb-btn"
        class:locked-btn={locked}
        data-action="md-fence"
        aria-label="Code block"
        onpointerdown={keepFocus}
        onclick={() => withEditableView((v) => insertOrWrapSelection(v, "```\n", "\n```"))}
      >
        ```
      </button>
      <button
        type="button"
        class="tb-btn"
        class:locked-btn={locked}
        data-action="md-wikilink"
        aria-label="Wikilink"
        onpointerdown={keepFocus}
        onclick={() => withEditableView((v) => insertOrWrapSelection(v, "[[", "]]"))}
      >
        [[]]
      </button>
    {/if}

    <button
      type="button"
      class="tb-btn"
      class:locked-btn={locked}
      data-action="pipe"
      aria-label="Pipe"
      onpointerdown={keepFocus}
      onclick={() => withEditableView((v) => insertOrWrapSelection(v, "|"))}
    >
      |
    </button>
    <button
      type="button"
      class="tb-btn"
      class:locked-btn={locked}
      data-action="parens"
      aria-label="Parentheses"
      onpointerdown={keepFocus}
      onclick={() => withEditableView((v) => insertOrWrapSelection(v, "(", ")"))}
    >
      ()
    </button>
    <button
      type="button"
      class="tb-btn"
      class:locked-btn={locked}
      data-action="braces"
      aria-label="Braces"
      onpointerdown={keepFocus}
      onclick={() => withEditableView((v) => insertOrWrapSelection(v, "{", "}"))}
    >
      {"{}"}
    </button>

    {#if isMarkdown}
      <button
        type="button"
        class="tb-btn"
        data-action="cycle-mode"
        aria-label="Cycle Markdown mode"
        onpointerdown={keepFocus}
        onclick={onCycleMode}
      >
        {mode === "wysiwyg" ? "Live" : "Raw"}
      </button>
    {/if}

    <button
      type="button"
      class="tb-btn"
      data-action="hide-kb"
      aria-label="Hide keyboard"
      onclick={() => view?.contentDOM.blur()}
    >
      ⌨↓
    </button>
  {/if}
</div>

<style>
  .mobile-toolbar {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 5px 8px;
    background: var(--ink-surface);
    border-top: 1px solid var(--ink-border);
    overflow-x: auto;
    overflow-y: hidden;
    flex-shrink: 0;
    scrollbar-width: none;
    user-select: none;
    -webkit-overflow-scrolling: touch;
  }
  .mobile-toolbar::-webkit-scrollbar {
    display: none;
  }
  .tb-btn {
    border: 1px solid var(--ink-border);
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
    border-radius: 6px;
    min-width: 34px;
    height: 32px;
    padding: 0 9px;
    font-size: 12.5px;
    font-weight: 500;
    font-family: ui-monospace, system-ui, sans-serif;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    cursor: pointer;
  }
  .tb-btn:active {
    border-color: var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 22%, var(--ink-surface-elevated));
  }
  .tb-btn.icon {
    min-width: 34px;
    padding: 0 6px;
    font-size: 14px;
  }
  .tb-btn.vim-esc,
  .tb-btn.accent {
    border-color: var(--ink-accent);
    color: var(--ink-accent);
    font-weight: 700;
  }
  .tb-btn.dirty {
    border-color: var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 22%, transparent);
    color: var(--ink-accent);
    font-weight: 700;
  }
  .tb-btn.locked-btn {
    opacity: 0.48;
  }
</style>
