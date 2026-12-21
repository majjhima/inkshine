<script lang="ts">
  import type { PendingCreateFileRequest } from "@inkshine/contracts";
  import { modalFocus } from "../lib/modal-focus.ts";

  interface Props {
    request: PendingCreateFileRequest | null;
    busy?: boolean;
    errorMessage?: string | null;
    onConfirm: () => void;
    onCancel: () => void;
  }

  let { request, busy = false, errorMessage = null, onConfirm, onCancel }: Props = $props();
  let dialogEl = $state<HTMLDivElement | undefined>(undefined);

  function pathName(p: string): string {
    const trimmed = p.replace(/[\\/]+$/, "");
    if (!trimmed) return p || "/";
    const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
    return idx >= 0 ? trimmed.slice(idx + 1) || p : trimmed;
  }

  const fileName = $derived(request ? pathName(request.filePath) : "");
  const workspaceName = $derived(request ? pathName(request.workspaceRoot) : "");

  $effect(() => {
    const current = request;
    const isBusy = busy;
    if (!current || isBusy) return;
    queueMicrotask(() => {
      if (!dialogEl) return;
      if (!dialogEl.contains(document.activeElement) || document.activeElement === dialogEl) {
        const confirmBtn = dialogEl.querySelector<HTMLButtonElement>(".create-file-confirm-btn");
        confirmBtn?.focus();
      }
    });
  });

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!busy) onCancel();
    } else if (
      event.key === "Enter" &&
      !busy &&
      (event.target as HTMLElement | null)?.tagName !== "BUTTON"
    ) {
      event.preventDefault();
      event.stopPropagation();
      onConfirm();
    }
  }
</script>

{#if request}
  <div
    class="create-file-backdrop"
    role="presentation"
    onclick={() => {
      if (!busy) onCancel();
    }}
  >
    <div
      bind:this={dialogEl}
      class="create-file-box"
      role="dialog"
      tabindex="-1"
      aria-modal="true"
      aria-label="Create missing file"
      use:modalFocus={{ initialFocusSelector: ".create-file-confirm-btn" }}
      onclick={(e) => e.stopPropagation()}
      onkeydown={onKeydown}
    >
      <div class="create-file-header">
        <h2>Create missing file?</h2>
        <p class="create-file-summary">
          {#if request.isNewWorkspace}
            Create file and open new workspace <strong>{workspaceName}</strong> ({request.workspaceRoot})
          {:else}
            Create in workspace <strong>{workspaceName}</strong> ({request.workspaceRoot})
          {/if}
        </p>
      </div>

      <dl class="create-file-details">
        <div class="create-file-detail-row">
          <dt>File</dt>
          <dd class="create-file-mono">{fileName}</dd>
        </div>
        <div class="create-file-detail-row">
          <dt>Path</dt>
          <dd class="create-file-mono">{request.filePath}</dd>
        </div>
        <div class="create-file-detail-row">
          <dt>Workspace</dt>
          <dd class="create-file-mono">
            {workspaceName} ({request.workspaceRoot}){#if request.isNewWorkspace} · new{/if}
          </dd>
        </div>
      </dl>

      {#if errorMessage}
        <div class="create-file-error" role="alert">{errorMessage}</div>
      {/if}

      <div class="create-file-footer">
        <button
          type="button"
          class="create-file-btn create-file-cancel-btn"
          disabled={busy}
          onclick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          class="create-file-btn primary create-file-confirm-btn"
          disabled={busy}
          onclick={onConfirm}
        >
          {busy ? "Creating…" : "Create File"}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .create-file-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.48);
    display: flex;
    justify-content: center;
    align-items: center;
    padding: 20px;
    z-index: 130;
  }
  .create-file-box {
    width: min(520px, calc(100vw - 32px));
    background: var(--ink-surface);
    border: 1px solid var(--ink-border);
    border-radius: 10px;
    box-shadow: 0 20px 52px rgba(0, 0, 0, 0.5);
    padding: 20px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    outline: none;
  }
  .create-file-header h2 {
    margin: 0;
    font-size: 17px;
    letter-spacing: -0.015em;
    color: var(--ink-fg);
  }
  .create-file-summary {
    margin: 6px 0 0;
    font-size: 13px;
    line-height: 1.45;
    color: var(--ink-muted-fg);
    overflow-wrap: anywhere;
  }
  .create-file-summary strong {
    color: var(--ink-fg);
    font-weight: 600;
  }
  .create-file-details {
    margin: 0;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .create-file-detail-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 16px;
    font-size: 12.5px;
  }
  .create-file-detail-row dt {
    color: var(--ink-muted-fg);
    flex-shrink: 0;
  }
  .create-file-detail-row dd {
    margin: 0;
    color: var(--ink-fg);
    text-align: right;
    overflow-wrap: anywhere;
  }
  .create-file-mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px;
  }
  .create-file-error {
    padding: 8px 10px;
    border-radius: 6px;
    border: 1px solid var(--ink-red);
    background: color-mix(in srgb, var(--ink-red) 14%, transparent);
    color: var(--ink-red);
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }
  .create-file-footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding-top: 4px;
    border-top: 1px solid var(--ink-border);
  }
  .create-file-btn {
    border: 1px solid var(--ink-border);
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
    border-radius: 6px;
    padding: 6px 12px;
    font-size: 12.5px;
    cursor: pointer;
  }
  .create-file-btn:hover:not(:disabled) {
    filter: brightness(1.08);
  }
  .create-file-btn:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .create-file-btn.primary {
    border-color: var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 22%, transparent);
    color: var(--ink-fg);
    font-weight: 600;
  }
  @media (max-width: 768px) {
    .create-file-detail-row {
      flex-direction: column;
      gap: 2px;
    }
    .create-file-detail-row dd {
      text-align: left;
    }
    .create-file-btn {
      min-height: 36px;
      padding: 6px 14px;
    }
  }
</style>
