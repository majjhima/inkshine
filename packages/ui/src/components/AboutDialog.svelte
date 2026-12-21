<script lang="ts">
  import type { AppRuntimeInfo, WindowControlAdapter } from "@inkshine/contracts";
  import { modalFocus } from "../lib/modal-focus.ts";

  interface Props {
    open: boolean;
    appVersion: string;
    platform: WindowControlAdapter["platform"];
    runtimeInfo?: AppRuntimeInfo;
    onOpenExternalUrl: (url: string) => void;
    onClose: () => void;
  }

  let { open, appVersion, platform, runtimeInfo, onOpenExternalUrl, onClose }: Props = $props();
  let copied = $state(false);
  let copyTimer: ReturnType<typeof setTimeout> | null = null;

  const platformLabel = $derived.by(() => {
    switch (platform) {
      case "linux":
        return "Linux";
      case "darwin":
        return "macOS";
      case "win32":
        return "Windows";
      case "android":
        return "Android";
      case "web":
        return "Web";
    }
  });

  const distributionLabel = $derived.by(() => {
    switch (runtimeInfo?.distribution) {
      case "appimage":
        return "AppImage";
      case "portable":
        return "Portable";
      case "packaged":
        return "Installed";
      case "development":
        return "Development";
      default:
        return null;
    }
  });

  const runtimeSummary = $derived.by(() => {
    const parts: string[] = [];
    if (runtimeInfo?.electronVersion) parts.push(`Electron ${runtimeInfo.electronVersion}`);
    if (runtimeInfo?.chromiumVersion) parts.push(`Chromium ${runtimeInfo.chromiumVersion}`);
    if (runtimeInfo?.nodeVersion) parts.push(`Node ${runtimeInfo.nodeVersion}`);
    return parts.join(" · ");
  });

  $effect(() => {
    if (!open) {
      copied = false;
      if (copyTimer) {
        clearTimeout(copyTimer);
        copyTimer = null;
      }
    }
  });

  async function copyVersionInfo() {
    const lines = [
      `Inkshine v${appVersion}`,
      `Platform: ${platformLabel}${distributionLabel ? ` (${distributionLabel})` : ""}`,
    ];
    if (runtimeSummary) {
      lines.push(`Runtime: ${runtimeSummary}`);
    }
    lines.push("License: MIT", "Copyright: Copyright © 2026 Matthew S. Moore");
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      copied = true;
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copied = false;
        copyTimer = null;
      }, 2000);
    } catch {
      copied = false;
    }
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  }
</script>

{#if open}
  <div class="about-backdrop" role="presentation" onclick={onClose}>
    <div
      class="about-box"
      role="dialog"
      tabindex="-1"
      aria-modal="true"
      aria-label="About Inkshine"
      use:modalFocus={{ initialFocusSelector: ".about-close-btn" }}
      onclick={(e) => e.stopPropagation()}
      onkeydown={onKeydown}
    >
      <div class="about-header">
        <img class="about-logo" src="./logo.svg" alt="Inkshine logo" width="52" height="52" />
        <div class="about-heading">
          <div class="about-title-row">
            <h2>Inkshine</h2>
            <span class="about-version-badge">v{appVersion}</span>
          </div>
          <p class="about-tagline">
            Fast, lightweight standalone Markdown and code editor built for AI-assisted projects.
          </p>
        </div>
      </div>

      <dl class="about-details">
        <div class="about-detail-row">
          <dt>Version</dt>
          <dd class="about-mono">v{appVersion}</dd>
        </div>
        <div class="about-detail-row">
          <dt>Platform</dt>
          <dd>
            {platformLabel}{#if distributionLabel} ({distributionLabel}){/if}
          </dd>
        </div>
        {#if runtimeSummary}
          <div class="about-detail-row">
            <dt>Runtime</dt>
            <dd class="about-mono">{runtimeSummary}</dd>
          </div>
        {/if}
        <div class="about-detail-row">
          <dt>License</dt>
          <dd>MIT</dd>
        </div>
        <div class="about-detail-row">
          <dt>Copyright</dt>
          <dd>Copyright © 2026 Matthew S. Moore</dd>
        </div>
      </dl>

      <div class="about-links" aria-label="Project links">
        <button
          type="button"
          class="about-link-btn"
          onclick={() => onOpenExternalUrl("https://github.com/majjhima/inkshine")}
        >
          GitHub Repository
        </button>
        <button
          type="button"
          class="about-link-btn"
          onclick={() => onOpenExternalUrl("https://github.com/majjhima/inkshine/releases")}
        >
          Releases
        </button>
        <button
          type="button"
          class="about-link-btn"
          onclick={() => onOpenExternalUrl("https://github.com/majjhima/inkshine/issues")}
        >
          Report an Issue
        </button>
      </div>

      <div class="about-footer">
        <button type="button" class="about-btn" onclick={() => void copyVersionInfo()}>
          {copied ? "Copied" : "Copy Version Info"}
        </button>
        <button type="button" class="about-btn primary about-close-btn" onclick={onClose}>
          Close
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .about-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.48);
    display: flex;
    justify-content: center;
    align-items: center;
    padding: 20px;
    z-index: 120;
  }
  .about-box {
    width: min(480px, calc(100vw - 32px));
    background: var(--ink-surface);
    border: 1px solid var(--ink-border);
    border-radius: 10px;
    box-shadow: 0 20px 52px rgba(0, 0, 0, 0.5);
    padding: 20px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    outline: none;
  }
  .about-header {
    display: flex;
    align-items: flex-start;
    gap: 14px;
  }
  .about-logo {
    flex-shrink: 0;
    border-radius: 10px;
    user-select: none;
    -webkit-user-drag: none;
  }
  .about-heading {
    min-width: 0;
    flex: 1;
  }
  .about-title-row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .about-title-row h2 {
    margin: 0;
    font-size: 20px;
    letter-spacing: -0.02em;
    color: var(--ink-fg);
  }
  .about-version-badge {
    font-size: 12px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 18%, transparent);
    color: var(--ink-accent);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  .about-tagline {
    margin: 6px 0 0;
    font-size: 13px;
    line-height: 1.45;
    color: var(--ink-muted-fg);
  }
  .about-details {
    margin: 0;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid var(--ink-border);
    background: var(--ink-bg);
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .about-detail-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 16px;
    font-size: 12.5px;
  }
  .about-detail-row dt {
    color: var(--ink-muted-fg);
    flex-shrink: 0;
  }
  .about-detail-row dd {
    margin: 0;
    color: var(--ink-fg);
    text-align: right;
    overflow-wrap: anywhere;
  }
  .about-mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px;
  }
  .about-links {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    font-size: 12.5px;
  }
  .about-link-btn {
    border: none;
    background: transparent;
    color: var(--ink-accent);
    padding: 0;
    cursor: pointer;
    font: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .about-link-btn:hover {
    filter: brightness(1.12);
  }
  .about-footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding-top: 4px;
    border-top: 1px solid var(--ink-border);
  }
  .about-btn {
    border: 1px solid var(--ink-border);
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
    border-radius: 6px;
    padding: 6px 12px;
    font-size: 12.5px;
    cursor: pointer;
  }
  .about-btn:hover {
    filter: brightness(1.08);
  }
  .about-btn.primary {
    border-color: var(--ink-accent);
    background: color-mix(in srgb, var(--ink-accent) 22%, transparent);
    color: var(--ink-fg);
    font-weight: 600;
  }
  @media (max-width: 768px) {
    .about-detail-row {
      flex-direction: column;
      gap: 2px;
    }
    .about-detail-row dd {
      text-align: left;
    }
    .about-btn {
      min-height: 36px;
      padding: 6px 14px;
    }
  }
</style>
