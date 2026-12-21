<script lang="ts">
  import type {
    EditorMode,
    EditorSettings,
    HostConnectionState,
    ThemePreference,
    WindowControlAdapter,
  } from "@inkshine/contracts";
  import { modalFocus } from "../lib/modal-focus.ts";

  interface Props {
    open: boolean;
    settings: EditorSettings;
    platform: WindowControlAdapter["platform"];
    appVersion: string;
    activePaletteName?: string;
    connectionState?: HostConnectionState;
    hasHostConnection: boolean;
    onUpdateSettings: (patch: Partial<EditorSettings>) => Promise<void> | void;
    onOpenHostStorage?: () => void;
    onOpenAbout: () => void;
    onClose: () => void;
  }

  const FONT_MIN_PX = 11;
  const FONT_MAX_PX = 28;
  const SIDEBAR_MIN_PX = 160;
  const SIDEBAR_MAX_PX = 520;
  const SIDEBAR_DEFAULT_PX = 250;
  const AUTOSAVE_MIN_MS = 250;
  const AUTOSAVE_MAX_MS = 30_000;

  const AUTOSAVE_PRESETS: readonly { readonly label: string; readonly ms: number }[] = [
    { label: "500ms", ms: 500 },
    { label: "1.2s", ms: 1200 },
    { label: "3s", ms: 3000 },
    { label: "5s", ms: 5000 },
  ];

  const MODE_OPTIONS: readonly { readonly value: EditorMode; readonly label: string }[] = [
    { value: "wysiwyg", label: "Live Preview" },
    { value: "raw", label: "Raw" },
    { value: "reading", label: "Reading" },
  ];

  interface ThemeOption {
    readonly value: ThemePreference;
    readonly label: string;
    readonly subtitle: string;
  }

  let {
    open,
    settings,
    platform,
    appVersion,
    activePaletteName,
    connectionState,
    hasHostConnection,
    onUpdateSettings,
    onOpenHostStorage,
    onOpenAbout,
    onClose,
  }: Props = $props();

  let sidebarWidthDraft = $state(SIDEBAR_DEFAULT_PX);
  let autosaveDelayDraft = $state("1200");
  let sidebarWidthTimer: ReturnType<typeof setTimeout> | null = null;

  const isDesktop = $derived(platform === "linux" || platform === "darwin" || platform === "win32");

  const themeOptions = $derived<readonly ThemeOption[]>(
    platform === "linux"
      ? [
          { value: "omarchy", label: "Omarchy", subtitle: "Live desktop" },
          { value: "system", label: "System", subtitle: "Follow OS" },
          { value: "dark", label: "Dark", subtitle: "Inkshine Dark" },
          { value: "light", label: "Light", subtitle: "Inkshine Light" },
        ]
      : [
          { value: "system", label: "System", subtitle: "Follow OS" },
          { value: "dark", label: "Dark", subtitle: "Inkshine Dark" },
          { value: "light", label: "Light", subtitle: "Inkshine Light" },
        ],
  );

  const connectionSummary = $derived.by(() => {
    if (!connectionState) return "Local Filesystem";
    switch (connectionState.mode) {
      case "local":
        return "Local Filesystem";
      case "local-saf":
        return "Local Storage (SAF)";
      case "termux":
        return "Termux Host";
      case "ssh":
        return connectionState.sshTarget ? `SSH (${connectionState.sshTarget})` : "SSH Host";
      case "remote":
        return connectionState.serverUrl
          ? `Remote (${connectionState.serverUrl})`
          : "Remote Host";
    }
  });

  const allowedFoldersSummary = $derived.by(() => {
    if (settings.remoteAllowAnyFolder) return "Any folder (unrestricted)";
    const count = settings.remoteAllowedRoots?.length ?? 0;
    if (count > 0) return `${count} allowed folder${count === 1 ? "" : "s"}`;
    return "No allowed folders configured";
  });

  $effect(() => {
    sidebarWidthDraft = settings.sidebarWidthPx;
  });

  $effect(() => {
    autosaveDelayDraft = String(settings.autosaveDelayMs);
  });

  $effect(() => {
    if (!open && sidebarWidthTimer) {
      clearTimeout(sidebarWidthTimer);
      sidebarWidthTimer = null;
    }
    return () => {
      if (sidebarWidthTimer) {
        clearTimeout(sidebarWidthTimer);
        sidebarWidthTimer = null;
      }
    };
  });

  function clampInt(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, Math.round(value)));
  }

  function flushSidebarWidth() {
    if (sidebarWidthTimer) {
      clearTimeout(sidebarWidthTimer);
      sidebarWidthTimer = null;
    }
    const clamped = clampInt(sidebarWidthDraft, SIDEBAR_MIN_PX, SIDEBAR_MAX_PX);
    if (clamped !== settings.sidebarWidthPx) {
      void onUpdateSettings({ sidebarWidthPx: clamped });
    }
  }

  function handleSidebarWidthInput(raw: string) {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    const clamped = clampInt(parsed, SIDEBAR_MIN_PX, SIDEBAR_MAX_PX);
    sidebarWidthDraft = clamped;
    if (sidebarWidthTimer) clearTimeout(sidebarWidthTimer);
    sidebarWidthTimer = setTimeout(() => {
      sidebarWidthTimer = null;
      if (clamped !== settings.sidebarWidthPx) {
        void onUpdateSettings({ sidebarWidthPx: clamped });
      }
    }, 80);
  }

  function handleSidebarWidthChange(raw: string) {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    sidebarWidthDraft = clampInt(parsed, SIDEBAR_MIN_PX, SIDEBAR_MAX_PX);
    flushSidebarWidth();
  }

  function resetSidebarWidth() {
    if (sidebarWidthTimer) {
      clearTimeout(sidebarWidthTimer);
      sidebarWidthTimer = null;
    }
    sidebarWidthDraft = SIDEBAR_DEFAULT_PX;
    if (settings.sidebarWidthPx !== SIDEBAR_DEFAULT_PX) {
      void onUpdateSettings({ sidebarWidthPx: SIDEBAR_DEFAULT_PX });
    }
  }

  function setFontSize(nextSize: number) {
    const clamped = clampInt(nextSize, FONT_MIN_PX, FONT_MAX_PX);
    if (clamped !== settings.fontSizePx) {
      void onUpdateSettings({ fontSizePx: clamped });
    }
  }

  function commitAutosaveDelay() {
    const parsed = Number(autosaveDelayDraft.trim());
    const nextMs = Number.isFinite(parsed)
      ? clampInt(parsed, AUTOSAVE_MIN_MS, AUTOSAVE_MAX_MS)
      : settings.autosaveDelayMs;
    autosaveDelayDraft = String(nextMs);
    if (nextMs !== settings.autosaveDelayMs) {
      void onUpdateSettings({ autosaveDelayMs: nextMs });
    }
  }

  function setAutosavePreset(ms: number) {
    const clamped = clampInt(ms, AUTOSAVE_MIN_MS, AUTOSAVE_MAX_MS);
    autosaveDelayDraft = String(clamped);
    if (clamped !== settings.autosaveDelayMs) {
      void onUpdateSettings({ autosaveDelayMs: clamped });
    }
  }

  function handleClose() {
    flushSidebarWidth();
    onClose();
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      handleClose();
    }
  }
</script>

{#if open}
  <div class="settings-backdrop" role="presentation" onclick={handleClose}>
    <div
      class="settings-box"
      role="dialog"
      tabindex="-1"
      aria-modal="true"
      aria-label="Options and Settings"
      use:modalFocus={{ initialFocusSelector: ".settings-close" }}
      onclick={(e) => e.stopPropagation()}
      onkeydown={onKeydown}
    >
      <div class="settings-header">
        <div>
          <h2 class="settings-title">Options</h2>
          <div class="settings-subtitle">Preferences &amp; appearance</div>
        </div>
        <button
          type="button"
          class="settings-close"
          aria-label="Close options"
          onclick={handleClose}
        >
          ×
        </button>
      </div>

      <div class="settings-body">
        <section class="settings-section" aria-labelledby="settings-appearance-heading">
          <h3 id="settings-appearance-heading" class="section-title">Appearance</h3>

          <div class="theme-block">
            <div class="row-label-wrap">
              <span class="row-label">Theme</span>
              {#if activePaletteName}
                <span class="active-palette-pill">{activePaletteName}</span>
              {/if}
            </div>

            <div class="theme-grid" role="radiogroup" aria-label="Theme">
              {#each themeOptions as opt (opt.value)}
                <button
                  type="button"
                  role="radio"
                  aria-checked={settings.theme === opt.value}
                  class="theme-card"
                  class:active={settings.theme === opt.value}
                  onclick={() => void onUpdateSettings({ theme: opt.value })}
                >
                  <span
                    class="theme-swatch swatch-{opt.value}"
                    class:swatch-live={opt.value === "omarchy" && settings.theme === "omarchy"}
                    aria-hidden="true"
                  >
                    <span class="swatch-strip"></span>
                    <span class="swatch-line"></span>
                    <span class="swatch-dot"></span>
                    {#if opt.value === "system" || opt.value === "omarchy"}
                      <span class="swatch-dot secondary"></span>
                    {/if}
                  </span>
                  <span class="theme-card-text">
                    <span class="theme-card-label">{opt.label}</span>
                    <span class="theme-card-sub">{opt.subtitle}</span>
                  </span>
                </button>
              {/each}
            </div>
          </div>

          <div class="setting-row">
            <div class="setting-meta">
              <label for="settings-font-size" class="row-label">Font Size</label>
              <span class="row-desc">Editor text size ({FONT_MIN_PX}–{FONT_MAX_PX}px)</span>
            </div>
            <div class="range-control">
              <button
                type="button"
                class="step-btn"
                aria-label="Decrease font size"
                disabled={settings.fontSizePx <= FONT_MIN_PX}
                onclick={() => setFontSize(settings.fontSizePx - 1)}
              >
                −
              </button>
              <input
                id="settings-font-size"
                type="range"
                min={FONT_MIN_PX}
                max={FONT_MAX_PX}
                step="1"
                aria-label="Font size"
                value={settings.fontSizePx}
                oninput={(e) => setFontSize(Number(e.currentTarget.value))}
              />
              <button
                type="button"
                class="step-btn"
                aria-label="Increase font size"
                disabled={settings.fontSizePx >= FONT_MAX_PX}
                onclick={() => setFontSize(settings.fontSizePx + 1)}
              >
                +
              </button>
              <span class="mono-value">{settings.fontSizePx}px</span>
            </div>
          </div>

          <div class="setting-row">
            <div class="setting-meta">
              <label for="settings-sidebar-visible" class="row-label">Sidebar Visible</label>
              <span class="row-desc">Show the files, search, and git sidebar</span>
            </div>
            <label class="toggle-control">
              <input
                id="settings-sidebar-visible"
                type="checkbox"
                checked={settings.sidebarVisible}
                onchange={(e) =>
                  void onUpdateSettings({ sidebarVisible: e.currentTarget.checked })}
              />
              <span class="toggle-track" aria-hidden="true"></span>
            </label>
          </div>

          <div class="setting-row" class:dimmed={!settings.sidebarVisible}>
            <div class="setting-meta">
              <label for="settings-sidebar-width" class="row-label">Sidebar Width</label>
              <span class="row-desc">Desktop width ({SIDEBAR_MIN_PX}–{SIDEBAR_MAX_PX}px)</span>
            </div>
            <div class="range-control">
              <input
                id="settings-sidebar-width"
                type="range"
                min={SIDEBAR_MIN_PX}
                max={SIDEBAR_MAX_PX}
                step="1"
                aria-label="Sidebar width"
                disabled={!settings.sidebarVisible}
                value={sidebarWidthDraft}
                oninput={(e) => handleSidebarWidthInput(e.currentTarget.value)}
                onchange={(e) => handleSidebarWidthChange(e.currentTarget.value)}
              />
              <span class="mono-value wide">{sidebarWidthDraft}px</span>
              <button
                type="button"
                class="mini-btn"
                disabled={!settings.sidebarVisible || settings.sidebarWidthPx === SIDEBAR_DEFAULT_PX}
                onclick={resetSidebarWidth}
              >
                Reset
              </button>
            </div>
          </div>
        </section>

        <section class="settings-section" aria-labelledby="settings-editor-heading">
          <h3 id="settings-editor-heading" class="section-title">Editor &amp; Markdown</h3>

          <div class="setting-row stacked-on-compact">
            <div class="setting-meta">
              <span class="row-label">Default Markdown Mode</span>
              <span class="row-desc">Initial mode when opening a Markdown file</span>
            </div>
            <div class="segmented-group" role="radiogroup" aria-label="Default Markdown mode">
              {#each MODE_OPTIONS as modeOpt (modeOpt.value)}
                <button
                  type="button"
                  role="radio"
                  aria-checked={settings.defaultMode === modeOpt.value}
                  class="segmented-btn"
                  class:active={settings.defaultMode === modeOpt.value}
                  onclick={() => void onUpdateSettings({ defaultMode: modeOpt.value })}
                >
                  {modeOpt.label}
                </button>
              {/each}
            </div>
          </div>

          <div class="setting-row">
            <div class="setting-meta">
              <label for="settings-word-wrap" class="row-label">
                Word Wrap <kbd class="hint-kbd">Alt+Z</kbd>
              </label>
              <span class="row-desc">Soft-wrap long lines to fit the editor viewport</span>
            </div>
            <label class="toggle-control">
              <input
                id="settings-word-wrap"
                type="checkbox"
                checked={settings.wordWrap}
                onchange={(e) => void onUpdateSettings({ wordWrap: e.currentTarget.checked })}
              />
              <span class="toggle-track" aria-hidden="true"></span>
            </label>
          </div>

          <div class="setting-row">
            <div class="setting-meta">
              <label for="settings-vim-mode" class="row-label">Vim Mode</label>
              <span class="row-desc">Enable Vim keybindings inside the editor</span>
            </div>
            <label class="toggle-control">
              <input
                id="settings-vim-mode"
                type="checkbox"
                checked={settings.vimEnabled}
                onchange={(e) => void onUpdateSettings({ vimEnabled: e.currentTarget.checked })}
              />
              <span class="toggle-track" aria-hidden="true"></span>
            </label>
          </div>

          <div class="setting-row">
            <div class="setting-meta">
              <label for="settings-backlinks" class="row-label">Backlinks Panel</label>
              <span class="row-desc">Show notes that link to the active Markdown file</span>
            </div>
            <label class="toggle-control">
              <input
                id="settings-backlinks"
                type="checkbox"
                checked={settings.backlinksEnabled}
                onchange={(e) =>
                  void onUpdateSettings({ backlinksEnabled: e.currentTarget.checked })}
              />
              <span class="toggle-track" aria-hidden="true"></span>
            </label>
          </div>
        </section>

        <section class="settings-section" aria-labelledby="settings-saving-heading">
          <h3 id="settings-saving-heading" class="section-title">Saving</h3>

          <div class="setting-row">
            <div class="setting-meta">
              <label for="settings-autosave" class="row-label">Autosave</label>
              <span class="row-desc">Automatically save modified files after typing stops</span>
            </div>
            <label class="toggle-control">
              <input
                id="settings-autosave"
                type="checkbox"
                checked={settings.autosave}
                onchange={(e) => void onUpdateSettings({ autosave: e.currentTarget.checked })}
              />
              <span class="toggle-track" aria-hidden="true"></span>
            </label>
          </div>

          <div class="setting-row stacked-on-compact" class:dimmed={!settings.autosave}>
            <div class="setting-meta">
              <label for="settings-autosave-delay" class="row-label">Autosave Delay</label>
              <span class="row-desc">Idle time before saving ({AUTOSAVE_MIN_MS}–{AUTOSAVE_MAX_MS} ms)</span>
            </div>
            <div class="delay-control">
              <div class="delay-input-wrap">
                <input
                  id="settings-autosave-delay"
                  type="number"
                  min={AUTOSAVE_MIN_MS}
                  max={AUTOSAVE_MAX_MS}
                  step="50"
                  aria-label="Autosave delay in milliseconds"
                  bind:value={autosaveDelayDraft}
                  onchange={commitAutosaveDelay}
                  onblur={commitAutosaveDelay}
                  onkeydown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitAutosaveDelay();
                    }
                  }}
                />
                <span class="unit-label">ms</span>
              </div>
              <div class="preset-group" aria-label="Autosave delay presets">
                {#each AUTOSAVE_PRESETS as preset (preset.ms)}
                  <button
                    type="button"
                    class="preset-chip"
                    class:active={settings.autosaveDelayMs === preset.ms}
                    onclick={() => setAutosavePreset(preset.ms)}
                  >
                    {preset.label}
                  </button>
                {/each}
              </div>
            </div>
          </div>
        </section>

        {#if hasHostConnection}
          <section class="settings-section" aria-labelledby="settings-host-heading">
            <h3 id="settings-host-heading" class="section-title">Host &amp; Storage</h3>

            <div class="summary-card">
              <div class="summary-lines">
                <div class="summary-primary-row">
                  <span class="summary-primary">{connectionSummary}</span>
                  {#if connectionState?.status}
                    <span
                      class="status-badge"
                      class:ok={connectionState.status === "connected"}
                    >
                      {connectionState.status}
                    </span>
                  {/if}
                </div>
                {#if isDesktop}
                  <div class="summary-secondary">
                    Incoming SSH Host:
                    <strong>{settings.remoteHostEnabled ? "Enabled" : "Disabled"}</strong>
                    · {allowedFoldersSummary}
                  </div>
                {/if}
              </div>
              <button
                type="button"
                class="settings-btn"
                onclick={() => {
                  handleClose();
                  onOpenHostStorage?.();
                }}
              >
                Open Host &amp; Storage…
              </button>
            </div>
          </section>
        {/if}

        <section class="settings-section" aria-labelledby="settings-about-heading">
          <h3 id="settings-about-heading" class="section-title">About</h3>

          <div class="summary-card">
            <div class="summary-lines">
              <div class="summary-primary-row">
                <span class="summary-primary">Inkshine</span>
                <span class="version-badge">v{appVersion}</span>
              </div>
              <div class="summary-secondary">Version details, runtime info, license, and links</div>
            </div>
            <button
              type="button"
              class="settings-btn"
              onclick={() => {
                handleClose();
                onOpenAbout();
              }}
            >
              About Inkshine…
            </button>
          </div>
        </section>
      </div>

      <div class="settings-footer">
        <button type="button" class="settings-btn primary" onclick={handleClose}>Close</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .settings-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.52);
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding: max(18px, var(--ink-safe-top, 18px)) 12px max(18px, var(--ink-safe-bottom, 18px));
    z-index: 115;
  }
  .settings-box {
    width: min(620px, 100%);
    max-height: 100%;
    display: flex;
    flex-direction: column;
    background: var(--ink-surface);
    border: 1px solid var(--ink-border);
    border-radius: 12px;
    box-shadow: 0 20px 52px rgba(0, 0, 0, 0.5);
    overflow: hidden;
    outline: none;
  }
  .settings-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 16px;
    border-bottom: 1px solid var(--ink-border);
    background: var(--ink-bg);
  }
  .settings-title {
    margin: 0;
    font-size: 15.5px;
    font-weight: 700;
    color: var(--ink-fg);
  }
  .settings-subtitle {
    font-size: 12px;
    color: var(--ink-muted-fg);
    margin-top: 2px;
  }
  .settings-close {
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    width: 34px;
    height: 34px;
    font-size: 20px;
    border-radius: 6px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .settings-close:hover {
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
  }
  .settings-body {
    overflow-y: auto;
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .settings-section {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding-bottom: 14px;
    border-bottom: 1px solid var(--ink-border);
  }
  .settings-section:last-child {
    padding-bottom: 0;
    border-bottom: none;
  }
  .section-title {
    margin: 0;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-muted-fg);
  }
  .theme-block {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .row-label-wrap {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .row-label {
    font-size: 13px;
    font-weight: 600;
    color: var(--ink-fg);
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .row-desc {
    font-size: 12px;
    color: var(--ink-muted-fg);
  }
  .active-palette-pill {
    font-size: 11px;
    padding: 1px 7px;
    border-radius: 999px;
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
    color: var(--ink-muted-fg);
  }
  .theme-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(126px, 1fr));
    gap: 8px;
  }
  .theme-card {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 8px;
    border-radius: 8px;
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
    color: var(--ink-fg);
    text-align: left;
    cursor: pointer;
    transition: border-color 0.12s ease, background 0.12s ease;
  }
  .theme-card:hover {
    border-color: color-mix(in srgb, var(--ink-accent) 60%, var(--ink-border));
    background: var(--ink-surface-elevated);
  }
  .theme-card.active {
    border-color: var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 12%, var(--ink-bg));
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--ink-accent) 45%, transparent);
  }
  .theme-swatch {
    position: relative;
    height: 36px;
    border-radius: 5px;
    border: 1px solid rgba(128, 128, 128, 0.25);
    overflow: hidden;
    display: block;
  }
  .swatch-strip {
    position: absolute;
    inset: 0 auto 0 0;
    width: 28%;
  }
  .swatch-line {
    position: absolute;
    top: 11px;
    left: 36%;
    width: 46%;
    height: 4px;
    border-radius: 2px;
  }
  .swatch-dot {
    position: absolute;
    right: 7px;
    bottom: 7px;
    width: 8px;
    height: 8px;
    border-radius: 999px;
  }
  .swatch-dot.secondary {
    right: 19px;
  }
  .swatch-omarchy {
    background: linear-gradient(135deg, #1b1f2a 0%, #262c3a 55%, #161922 100%);
  }
  .swatch-omarchy .swatch-strip {
    background: rgba(255, 255, 255, 0.08);
  }
  .swatch-omarchy .swatch-line {
    background: #d8dee9;
  }
  .swatch-omarchy .swatch-dot {
    background: #61afef;
  }
  .swatch-omarchy .swatch-dot.secondary {
    background: #98c379;
  }
  .swatch-omarchy.swatch-live {
    background: var(--ink-bg);
  }
  .swatch-omarchy.swatch-live .swatch-strip {
    background: var(--ink-surface);
  }
  .swatch-omarchy.swatch-live .swatch-line {
    background: var(--ink-fg);
  }
  .swatch-omarchy.swatch-live .swatch-dot {
    background: var(--ink-accent);
  }
  .swatch-omarchy.swatch-live .swatch-dot.secondary {
    background: var(--ink-green);
  }
  .swatch-system {
    background: linear-gradient(135deg, #181a1f 0%, #181a1f 49.5%, #fafafa 50.5%, #fafafa 100%);
  }
  .swatch-system .swatch-strip {
    background: rgba(97, 175, 239, 0.14);
  }
  .swatch-system .swatch-line {
    background: linear-gradient(90deg, #dcdfe4 0%, #23262e 100%);
  }
  .swatch-system .swatch-dot {
    background: #2563eb;
  }
  .swatch-system .swatch-dot.secondary {
    background: #61afef;
  }
  .swatch-dark {
    background: #181a1f;
  }
  .swatch-dark .swatch-strip {
    background: #21252b;
  }
  .swatch-dark .swatch-line {
    background: #dcdfe4;
  }
  .swatch-dark .swatch-dot {
    background: #61afef;
  }
  .swatch-light {
    background: #fafafa;
  }
  .swatch-light .swatch-strip {
    background: #f0f1f4;
  }
  .swatch-light .swatch-line {
    background: #23262e;
  }
  .swatch-light .swatch-dot {
    background: #2563eb;
  }
  .theme-card-text {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .theme-card-label {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--ink-fg);
  }
  .theme-card-sub {
    font-size: 11px;
    color: var(--ink-muted-fg);
  }
  .setting-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
  }
  .setting-row.dimmed {
    opacity: 0.55;
  }
  .setting-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .hint-kbd {
    font-size: 10.5px;
    font-weight: 500;
    padding: 1px 5px;
    border-radius: 4px;
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
    color: var(--ink-muted-fg);
  }
  .range-control {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .range-control input[type="range"] {
    width: 124px;
    accent-color: var(--ink-accent);
    cursor: pointer;
  }
  .range-control input[type="range"]:disabled {
    cursor: not-allowed;
  }
  .step-btn {
    width: 26px;
    height: 26px;
    border-radius: 5px;
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
    color: var(--ink-fg);
    font-size: 14px;
    line-height: 1;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .step-btn:hover:not(:disabled) {
    background: var(--ink-surface-elevated);
  }
  .step-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .mini-btn {
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
    color: var(--ink-muted-fg);
    border-radius: 5px;
    padding: 3px 8px;
    font-size: 11.5px;
    cursor: pointer;
  }
  .mini-btn:hover:not(:disabled) {
    color: var(--ink-fg);
    background: var(--ink-surface-elevated);
  }
  .mini-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .mono-value {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px;
    color: var(--ink-fg);
    min-width: 34px;
    text-align: right;
  }
  .mono-value.wide {
    min-width: 42px;
  }
  .toggle-control {
    position: relative;
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    cursor: pointer;
  }
  .toggle-control input {
    position: absolute;
    opacity: 0;
    width: 1px;
    height: 1px;
  }
  .toggle-track {
    width: 38px;
    height: 22px;
    border-radius: 999px;
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
    position: relative;
    transition: background 0.14s ease, border-color 0.14s ease;
  }
  .toggle-track::after {
    content: "";
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 999px;
    background: var(--ink-muted-fg);
    transition: transform 0.14s ease, background 0.14s ease;
  }
  .toggle-control input:checked + .toggle-track {
    border-color: var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 28%, var(--ink-bg));
  }
  .toggle-control input:checked + .toggle-track::after {
    transform: translateX(16px);
    background: var(--ink-accent);
  }
  .toggle-control input:focus-visible + .toggle-track {
    outline: 2px solid var(--ink-accent);
    outline-offset: 2px;
  }
  .segmented-group {
    display: inline-flex;
    background: var(--ink-bg);
    border: 1px solid var(--ink-border);
    border-radius: 7px;
    padding: 2px;
    flex-shrink: 0;
  }
  .segmented-btn {
    border: none;
    background: transparent;
    color: var(--ink-muted-fg);
    font-size: 12px;
    padding: 4px 10px;
    border-radius: 5px;
    cursor: pointer;
    white-space: nowrap;
  }
  .segmented-btn:hover {
    color: var(--ink-fg);
  }
  .segmented-btn.active {
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
    font-weight: 600;
  }
  .delay-control {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 6px;
    flex-shrink: 0;
  }
  .delay-input-wrap {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .delay-input-wrap input {
    width: 86px;
    padding: 4px 8px;
    border-radius: 6px;
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
    color: var(--ink-fg);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12.5px;
    text-align: right;
    outline: none;
  }
  .delay-input-wrap input:focus {
    border-color: var(--ink-accent);
  }
  .unit-label {
    font-size: 12px;
    color: var(--ink-muted-fg);
  }
  .preset-group {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .preset-chip {
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
    color: var(--ink-muted-fg);
    border-radius: 999px;
    padding: 2px 8px;
    font-size: 11px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    cursor: pointer;
  }
  .preset-chip:hover {
    color: var(--ink-fg);
    background: var(--ink-surface-elevated);
  }
  .preset-chip.active {
    border-color: var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 18%, transparent);
    color: var(--ink-accent);
    font-weight: 600;
  }
  .summary-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
  }
  .summary-lines {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .summary-primary-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .summary-primary {
    font-size: 13px;
    font-weight: 600;
    color: var(--ink-fg);
    overflow-wrap: anywhere;
  }
  .summary-secondary {
    font-size: 12px;
    color: var(--ink-muted-fg);
    overflow-wrap: anywhere;
  }
  .status-badge,
  .version-badge {
    font-size: 11px;
    padding: 1px 7px;
    border-radius: 999px;
    border: 1px solid var(--ink-border);
    color: var(--ink-muted-fg);
  }
  .status-badge.ok {
    border-color: var(--ink-green);
    color: var(--ink-green);
    background: color-mix(in srgb, var(--ink-green) 14%, transparent);
  }
  .version-badge {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    border-color: var(--ink-accent);
    color: var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 14%, transparent);
  }
  .settings-footer {
    display: flex;
    justify-content: flex-end;
    padding: 10px 16px;
    border-top: 1px solid var(--ink-border);
    background: var(--ink-bg);
  }
  .settings-btn {
    border: 1px solid var(--ink-border);
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
    border-radius: 6px;
    padding: 6px 12px;
    font-size: 12.5px;
    cursor: pointer;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .settings-btn:hover {
    filter: brightness(1.08);
  }
  .settings-btn.primary {
    border-color: var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 22%, transparent);
    font-weight: 600;
  }
  @media (max-width: 768px) {
    .settings-backdrop {
      padding: max(12px, var(--ink-safe-top, 12px)) 10px max(12px, var(--ink-safe-bottom, 12px));
    }
    .settings-body {
      padding: 12px;
    }
    .setting-row.stacked-on-compact,
    .summary-card {
      flex-direction: column;
      align-items: stretch;
    }
    .range-control input[type="range"] {
      width: 96px;
    }
    .delay-control {
      align-items: flex-start;
    }
    .preset-group {
      justify-content: flex-start;
    }
    .step-btn,
    .mini-btn,
    .segmented-btn,
    .preset-chip,
    .settings-btn {
      min-height: 36px;
    }
    .delay-input-wrap input {
      min-height: 36px;
    }
  }
</style>
