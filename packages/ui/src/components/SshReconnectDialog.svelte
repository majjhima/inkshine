<script lang="ts">
  import type {
    HostConnectionState,
    SshHostKeyChallenge,
    SshReconnectRequest,
  } from "@inkshine/contracts";
  import { modalFocus } from "../lib/modal-focus.ts";

  interface Props {
    open: boolean;
    connectionState: HostConnectionState;
    busy: boolean;
    errorMessage: string | null;
    passphraseRequired?: boolean;
    hostKeyChallenge: SshHostKeyChallenge | null;
    remoteHostDisabled: boolean;
    onReconnect: (creds?: SshReconnectRequest) => Promise<void>;
    onOpenHostSettings: () => void;
    onDisconnect: () => void;
    onViewReadOnly: () => void;
  }

  let {
    open,
    connectionState,
    busy,
    errorMessage,
    passphraseRequired = false,
    hostKeyChallenge,
    remoteHostDisabled,
    onReconnect,
    onOpenHostSettings,
    onDisconnect,
    onViewReadOnly,
  }: Props = $props();

  let passphrase = $state("");
  let password = $state("");
  let usePassphraseFallback = $state(false);
  let inputEl = $state<HTMLInputElement | undefined>(undefined);

  const authRequired = $derived(connectionState.sshAuthRequired ?? "none");
  const canUsePassphraseFallback = $derived(
    authRequired === "biometric" &&
      Boolean(connectionState.sshPassphraseFallback || passphraseRequired),
  );
  const showPassphraseForm = $derived(
    authRequired === "passphrase" || (authRequired === "biometric" && usePassphraseFallback),
  );
  const showPasswordForm = $derived(authRequired === "password");
  const showBiometricAction = $derived(authRequired === "biometric" && !usePassphraseFallback);
  const targetLabel = $derived(connectionState.sshTarget ?? "SSH Host");
  const keyLabel = $derived(connectionState.sshKeyName ?? "SSH key");

  function clearSecrets() {
    passphrase = "";
    password = "";
    usePassphraseFallback = false;
  }

  $effect(() => {
    if (!open || connectionState.status === "connected") {
      clearSecrets();
    }
  });

  $effect(() => {
    if (open && (showPassphraseForm || showPasswordForm) && !busy) {
      queueMicrotask(() => inputEl?.focus());
    }
  });

  function handleKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!busy) onViewReadOnly();
    }
  }

  async function submitPassphrase(event: Event) {
    event.preventDefault();
    if (busy || !passphrase) return;
    const value = passphrase;
    await onReconnect({ passphrase: value });
  }

  async function submitPassword(event: Event) {
    event.preventDefault();
    if (busy || !password) return;
    const value = password;
    await onReconnect({ password: value });
  }
</script>

{#if open}
  <div
    class="ssh-reconnect-backdrop"
    role="presentation"
    onclick={() => {
      if (!busy) onViewReadOnly();
    }}
  >
    <div
      class="ssh-reconnect-box"
      role="dialog"
      tabindex="-1"
      aria-modal="true"
      aria-label="Reconnect SSH session"
      use:modalFocus={{
        initialFocusSelector: showPassphraseForm || showPasswordForm
          ? ".ssh-reconnect-input"
          : ".ssh-reconnect-primary",
      }}
      onclick={(e) => e.stopPropagation()}
      onkeydown={handleKeydown}
    >
      <div class="ssh-reconnect-header">
        <h2>Reconnect to {targetLabel}</h2>
        <p class="ssh-reconnect-status">
          {#if busy}
            Unlocking &amp; reconnecting…
          {:else}
            SSH connection lost — editing is locked until reconnected.
          {/if}
        </p>
      </div>

      {#if errorMessage}
        <div class="ssh-reconnect-notice error" role="alert">{errorMessage}</div>
      {/if}

      {#if hostKeyChallenge}
        <div class="ssh-reconnect-notice warning" role="alert">
          <strong>
            {hostKeyChallenge.mismatch
              ? "SSH host key changed"
              : "SSH host key verification required"}
          </strong>
          <span>
            {hostKeyChallenge.host}:{hostKeyChallenge.port} ({hostKeyChallenge.keyType})
          </span>
          <code class="ssh-reconnect-fp">{hostKeyChallenge.fingerprint}</code>
          <span>Review or trust this host key in Host &amp; Storage…</span>
        </div>
      {/if}

      {#if remoteHostDisabled}
        <div class="ssh-reconnect-notice warning" role="alert">
          <strong>Remote host access is disabled</strong>
          <span>
            Enable SSH remote host access on the remote machine, then reconnect or open Host &amp; Storage….
          </span>
        </div>
      {/if}

      {#if showBiometricAction}
        <div class="ssh-reconnect-actions-main">
          <button
            type="button"
            class="ssh-reconnect-btn primary ssh-reconnect-primary"
            disabled={busy}
            onclick={() => void onReconnect()}
          >
            {busy ? "Unlocking & reconnecting…" : "Unlock with Biometric & Reconnect"}
          </button>
          {#if canUsePassphraseFallback}
            <button
              type="button"
              class="ssh-reconnect-link"
              disabled={busy}
              onclick={() => {
                usePassphraseFallback = true;
              }}
            >
              Use passphrase instead
            </button>
          {/if}
        </div>
      {:else if showPassphraseForm}
        <form class="ssh-reconnect-form" onsubmit={submitPassphrase}>
          <label class="ssh-reconnect-label" for="ssh-reconnect-passphrase">
            Passphrase for "{keyLabel}"
          </label>
          <input
            bind:this={inputEl}
            bind:value={passphrase}
            id="ssh-reconnect-passphrase"
            class="ssh-reconnect-input"
            type="password"
            autocomplete="off"
            placeholder="Enter key passphrase"
            disabled={busy}
          />
          <div class="ssh-reconnect-actions-main">
            <button
              type="submit"
              class="ssh-reconnect-btn primary ssh-reconnect-primary"
              disabled={busy || !passphrase}
            >
              {busy ? "Unlocking & reconnecting…" : "Unlock & Reconnect"}
            </button>
            {#if authRequired === "biometric"}
              <button
                type="button"
                class="ssh-reconnect-link"
                disabled={busy}
                onclick={() => {
                  passphrase = "";
                  usePassphraseFallback = false;
                }}
              >
                Use biometric instead
              </button>
            {/if}
          </div>
        </form>
      {:else if showPasswordForm}
        <form class="ssh-reconnect-form" onsubmit={submitPassword}>
          <label class="ssh-reconnect-label" for="ssh-reconnect-password">
            SSH password for {targetLabel}
          </label>
          <input
            bind:this={inputEl}
            bind:value={password}
            id="ssh-reconnect-password"
            class="ssh-reconnect-input"
            type="password"
            autocomplete="off"
            placeholder="Enter SSH password"
            disabled={busy}
          />
          <div class="ssh-reconnect-actions-main">
            <button
              type="submit"
              class="ssh-reconnect-btn primary ssh-reconnect-primary"
              disabled={busy || !password}
            >
              {busy ? "Unlocking & reconnecting…" : "Reconnect"}
            </button>
          </div>
        </form>
      {:else}
        <div class="ssh-reconnect-actions-main">
          <button
            type="button"
            class="ssh-reconnect-btn primary ssh-reconnect-primary"
            disabled={busy}
            onclick={() => void onReconnect()}
          >
            {busy ? "Unlocking & reconnecting…" : "Reconnect Now"}
          </button>
        </div>
      {/if}

      <div class="ssh-reconnect-footer">
        <button
          type="button"
          class="ssh-reconnect-btn"
          disabled={busy}
          onclick={onOpenHostSettings}
        >
          Host &amp; Storage…
        </button>
        <div class="ssh-reconnect-footer-right">
          <button
            type="button"
            class="ssh-reconnect-btn"
            disabled={busy}
            onclick={onViewReadOnly}
          >
            View Read-Only
          </button>
          <button
            type="button"
            class="ssh-reconnect-btn danger"
            disabled={busy}
            onclick={onDisconnect}
          >
            Disconnect
          </button>
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  .ssh-reconnect-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.52);
    display: flex;
    justify-content: center;
    align-items: center;
    padding: 20px;
    z-index: 120;
  }
  .ssh-reconnect-box {
    width: min(460px, calc(100vw - 32px));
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
  .ssh-reconnect-header h2 {
    margin: 0;
    font-size: 16.5px;
    letter-spacing: -0.015em;
    color: var(--ink-fg);
    overflow-wrap: anywhere;
  }
  .ssh-reconnect-status {
    margin: 6px 0 0;
    font-size: 13px;
    line-height: 1.45;
    color: var(--ink-muted-fg);
  }
  .ssh-reconnect-notice {
    padding: 9px 11px;
    border-radius: 7px;
    font-size: 12.5px;
    line-height: 1.45;
    display: flex;
    flex-direction: column;
    gap: 4px;
    overflow-wrap: anywhere;
  }
  .ssh-reconnect-notice.error {
    border: 1px solid var(--ink-red);
    background: color-mix(in srgb, var(--ink-red) 14%, transparent);
    color: var(--ink-red);
  }
  .ssh-reconnect-notice.warning {
    border: 1px solid var(--ink-orange, var(--ink-yellow, var(--ink-accent)));
    background: color-mix(
      in srgb,
      var(--ink-orange, var(--ink-yellow, var(--ink-accent))) 14%,
      transparent
    );
    color: var(--ink-fg);
  }
  .ssh-reconnect-fp {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px;
    padding: 4px 6px;
    border-radius: 4px;
    background: var(--ink-bg);
    border: 1px solid var(--ink-border);
    overflow-wrap: anywhere;
  }
  .ssh-reconnect-form {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .ssh-reconnect-label {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--ink-fg);
    overflow-wrap: anywhere;
  }
  .ssh-reconnect-input {
    width: 100%;
    padding: 8px 10px;
    border-radius: 6px;
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
    color: var(--ink-fg);
    font: inherit;
    font-size: 13.5px;
    outline: none;
  }
  .ssh-reconnect-input:focus {
    border-color: var(--ink-accent);
  }
  .ssh-reconnect-actions-main {
    display: flex;
    flex-direction: column;
    gap: 8px;
    align-items: stretch;
  }
  .ssh-reconnect-link {
    border: none;
    background: transparent;
    color: var(--ink-accent);
    font-size: 12.5px;
    cursor: pointer;
    padding: 2px 4px;
    align-self: flex-start;
  }
  .ssh-reconnect-link:disabled {
    opacity: 0.55;
    cursor: default;
  }
  .ssh-reconnect-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    padding-top: 10px;
    border-top: 1px solid var(--ink-border);
  }
  .ssh-reconnect-footer-right {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .ssh-reconnect-btn {
    border: 1px solid var(--ink-border);
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
    border-radius: 6px;
    padding: 7px 12px;
    font-size: 12.5px;
    cursor: pointer;
  }
  .ssh-reconnect-btn:hover:not(:disabled) {
    filter: brightness(1.08);
  }
  .ssh-reconnect-btn:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .ssh-reconnect-btn.primary {
    border-color: var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 24%, var(--ink-surface));
    font-weight: 600;
    padding: 9px 14px;
  }
  .ssh-reconnect-btn.danger {
    border-color: color-mix(in srgb, var(--ink-red) 55%, var(--ink-border));
    color: var(--ink-red);
  }
  @media (max-width: 768px) {
    .ssh-reconnect-btn {
      min-height: 36px;
      padding: 7px 13px;
    }
    .ssh-reconnect-input {
      min-height: 40px;
    }
  }
</style>
