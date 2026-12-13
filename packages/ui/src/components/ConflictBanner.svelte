<script lang="ts">
  interface Props {
    fileName: string;
    localContent: string;
    diskContent: string;
    onReloadDisk: () => void;
    onKeepMine: () => void;
    onOpenFullDiff?: () => void;
  }

  let { fileName, localContent, diskContent, onReloadDisk, onKeepMine, onOpenFullDiff }: Props =
    $props();
  let showDiff = $state(false);

  const diffPreview = $derived.by(() => {
    const localLines = localContent.split(/\r?\n/);
    const diskLines = diskContent.split(/\r?\n/);
    const maxLen = Math.max(localLines.length, diskLines.length);
    const out: Array<{ kind: "same" | "mine" | "disk"; lineNo: number; text: string }> = [];
    for (let i = 0; i < maxLen && out.length < 160; i += 1) {
      const a = localLines[i];
      const b = diskLines[i];
      if (a === b) continue;
      if (a !== undefined) out.push({ kind: "mine", lineNo: i + 1, text: a });
      if (b !== undefined) out.push({ kind: "disk", lineNo: i + 1, text: b });
    }
    return out;
  });
</script>

<div class="conflict-wrap" role="alert">
  <div class="conflict-bar">
    <span class="conflict-msg">
      <strong>{fileName}</strong> changed on disk while you have unsaved edits.
    </span>
    <div class="conflict-actions">
      <button type="button" class="btn-secondary" onclick={() => (showDiff = !showDiff)}>
        {showDiff ? "Hide Diff" : "View Diff"}
      </button>
      {#if onOpenFullDiff}
        <button type="button" class="btn-secondary" onclick={onOpenFullDiff}>
          Full Diff
        </button>
      {/if}
      <button type="button" class="btn-secondary" onclick={onKeepMine}>
        Keep Mine
      </button>
      <button type="button" class="btn-primary" onclick={onReloadDisk}>
        Reload From Disk
      </button>
    </div>
  </div>

  {#if showDiff}
    <div class="conflict-diff">
      {#if diffPreview.length === 0}
        <div class="diff-empty">Contents are identical.</div>
      {:else}
        {#each diffPreview as row, i (`${row.kind}-${row.lineNo}-${i}`)}
          <div class={`diff-line ${row.kind}`}>
            <span class="diff-tag">{row.kind === "mine" ? "MINE" : "DISK"} L{row.lineNo}</span>
            <code>{row.text}</code>
          </div>
        {/each}
      {/if}
    </div>
  {/if}
</div>

<style>
  .conflict-wrap {
    background: color-mix(in srgb, var(--ink-orange) 16%, var(--ink-surface));
    border-bottom: 1px solid var(--ink-orange);
    font-size: 13px;
  }
  .conflict-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 14px;
    flex-wrap: wrap;
  }
  .conflict-actions {
    display: flex;
    gap: 6px;
  }
  .conflict-actions button {
    padding: 4px 10px;
    border-radius: 5px;
    font-size: 12px;
    cursor: pointer;
  }
  .btn-secondary {
    border: 1px solid var(--ink-border);
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
  }
  .btn-primary {
    border: 1px solid var(--ink-accent);
    background: var(--ink-accent);
    color: var(--ink-bg);
    font-weight: 600;
  }
  .conflict-diff {
    max-height: 220px;
    overflow-y: auto;
    border-top: 1px solid var(--ink-border);
    background: var(--ink-bg);
    font-family: ui-monospace, monospace;
    font-size: 12px;
  }
  .diff-line {
    display: flex;
    gap: 10px;
    padding: 2px 12px;
  }
  .diff-line.mine {
    background: color-mix(in srgb, var(--ink-red) 15%, transparent);
  }
  .diff-line.disk {
    background: color-mix(in srgb, var(--ink-green) 15%, transparent);
  }
  .diff-tag {
    color: var(--ink-muted-fg);
    min-width: 72px;
    flex-shrink: 0;
  }
  .diff-empty {
    padding: 10px 12px;
    color: var(--ink-muted-fg);
  }
</style>
