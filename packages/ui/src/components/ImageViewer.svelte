<script lang="ts">
  interface Props {
    filePath: string;
    name: string;
    srcUrl: string;
  }

  let { filePath, name, srcUrl }: Props = $props();

  let zoomMode = $state<"fit" | "custom">("fit");
  let zoom = $state(1);
  let naturalWidth = $state(0);
  let naturalHeight = $state(0);
  let loadError = $state(false);

  $effect(() => {
    void srcUrl;
    zoomMode = "fit";
    zoom = 1;
    naturalWidth = 0;
    naturalHeight = 0;
    loadError = false;
  });

  const MIN_ZOOM = 0.1;
  const MAX_ZOOM = 8;

  function stepZoom(factor: number) {
    const base = zoomMode === "fit" ? 1 : zoom;
    zoomMode = "custom";
    zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number((base * factor).toFixed(2))));
  }

  function resetActual() {
    zoomMode = "custom";
    zoom = 1;
  }

  function fitWindow() {
    zoomMode = "fit";
    zoom = 1;
  }

  function handleWheel(event: WheelEvent) {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    stepZoom(event.deltaY < 0 ? 1.15 : 1 / 1.15);
  }
</script>

<section class="image-viewer" aria-label={`Image viewer: ${name}`} onwheel={handleWheel}>
  <header class="image-toolbar">
    <div class="image-meta">
      <span class="image-name" title={filePath}>{name}</span>
      {#if naturalWidth > 0 && naturalHeight > 0}
        <span class="image-dims">{naturalWidth} × {naturalHeight}</span>
      {/if}
    </div>
    <div class="image-controls" role="group" aria-label="Zoom controls">
      <button
        type="button"
        title="Zoom out"
        aria-label="Zoom out"
        onclick={() => stepZoom(1 / 1.25)}
      >
        −
      </button>
      <span class="zoom-readout">
        {zoomMode === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`}
      </span>
      <button
        type="button"
        title="Zoom in"
        aria-label="Zoom in"
        onclick={() => stepZoom(1.25)}
      >
        +
      </button>
      <button
        type="button"
        class:active={zoomMode === "custom" && zoom === 1}
        title="Actual size (100%)"
        onclick={resetActual}
      >
        100%
      </button>
      <button
        type="button"
        class:active={zoomMode === "fit"}
        title="Fit to window"
        onclick={fitWindow}
      >
        Fit
      </button>
    </div>
  </header>

  <div class="image-canvas" class:fit={zoomMode === "fit"}>
    {#if loadError}
      <div class="image-error">Could not load image: {name}</div>
    {:else}
      <img
        src={srcUrl}
        alt={name}
        class:fit-img={zoomMode === "fit"}
        style:width={zoomMode === "custom" && naturalWidth > 0
          ? `${Math.round(naturalWidth * zoom)}px`
          : undefined}
        style:height={zoomMode === "custom" && naturalHeight > 0
          ? `${Math.round(naturalHeight * zoom)}px`
          : undefined}
        onload={(e) => {
          const el = e.currentTarget as HTMLImageElement;
          naturalWidth = el.naturalWidth;
          naturalHeight = el.naturalHeight;
        }}
        onerror={() => (loadError = true)}
      />
    {/if}
  </div>
</section>

<style>
  .image-viewer {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    background: var(--ink-bg);
    color: var(--ink-fg);
  }
  .image-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 6px 12px;
    background: var(--ink-surface);
    border-bottom: 1px solid var(--ink-border);
    flex-shrink: 0;
    user-select: none;
  }
  .image-meta {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .image-name {
    font-size: 13px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .image-dims {
    font-size: 11.5px;
    color: var(--ink-muted-fg);
    font-family: ui-monospace, monospace;
    flex-shrink: 0;
  }
  .image-controls {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
  .image-controls button {
    border: 1px solid var(--ink-border);
    background: var(--ink-surface-elevated);
    color: var(--ink-fg);
    border-radius: 4px;
    padding: 2px 8px;
    font-size: 12px;
    cursor: pointer;
  }
  .image-controls button:hover {
    border-color: var(--ink-accent);
  }
  .image-controls button.active {
    border-color: var(--ink-accent);
    color: var(--ink-accent);
  }
  .zoom-readout {
    min-width: 44px;
    text-align: center;
    font-size: 12px;
    font-family: ui-monospace, monospace;
    color: var(--ink-muted-fg);
  }
  .image-canvas {
    flex: 1;
    min-height: 0;
    overflow: auto;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background-image: radial-gradient(
      color-mix(in srgb, var(--ink-border) 55%, transparent) 1px,
      transparent 1px
    );
    background-size: 16px 16px;
  }
  .image-canvas.fit {
    overflow: hidden;
  }
  .image-canvas img {
    display: block;
    border-radius: 4px;
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35);
    flex-shrink: 0;
  }
  .image-canvas img.fit-img {
    max-width: 100%;
    max-height: 100%;
    width: auto;
    height: auto;
    object-fit: contain;
  }
  .image-error {
    padding: 10px 14px;
    border-radius: 6px;
    background: color-mix(in srgb, var(--ink-red) 15%, transparent);
    color: var(--ink-red);
    font-size: 13px;
  }
</style>
