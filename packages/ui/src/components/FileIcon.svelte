<script lang="ts">
  import { resolveFileIcon } from "../lib/file-icons.ts";

  interface Props {
    name: string;
    kind: "file" | "directory";
    expanded?: boolean;
    size?: number;
  }

  let { name, kind, expanded = false, size = 15 }: Props = $props();
  const icon = $derived(resolveFileIcon(name, kind, expanded));
</script>

<svg
  class="ink-file-icon"
  data-file-icon={icon.id}
  width={size}
  height={size}
  viewBox="0 0 16 16"
  fill="none"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  style:--ic-dark={icon.darkColor}
  style:--ic-light={icon.lightColor}
>
  {#each icon.shapes as s, idx (`${icon.id}-${idx}`)}
    {#if s.tag === "path"}
      <path
        d={s.d}
        fill={s.fill ?? "none"}
        stroke={s.stroke ?? "none"}
        stroke-width={s.sw}
        opacity={s.opacity}
      />
    {:else if s.tag === "rect"}
      <rect
        x={s.x}
        y={s.y}
        width={s.w}
        height={s.h}
        rx={s.rx}
        fill={s.fill ?? "none"}
        stroke={s.stroke ?? "none"}
        stroke-width={s.sw}
        opacity={s.opacity}
      />
    {:else if s.tag === "circle"}
      <circle
        cx={s.cx}
        cy={s.cy}
        r={s.r}
        fill={s.fill ?? "none"}
        stroke={s.stroke ?? "none"}
        stroke-width={s.sw}
        opacity={s.opacity}
      />
    {:else if s.tag === "line"}
      <line
        x1={s.x1}
        y1={s.y1}
        x2={s.x2}
        y2={s.y2}
        stroke={s.stroke ?? "none"}
        stroke-width={s.sw}
        opacity={s.opacity}
      />
    {/if}
  {/each}
</svg>

<style>
  .ink-file-icon {
    flex-shrink: 0;
    display: block;
    color: var(--ic-dark);
  }
  :global([data-theme-mode="light"]) .ink-file-icon {
    color: var(--ic-light);
  }
</style>
