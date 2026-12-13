import type { ThemePalette } from "@inkshine/contracts";

export function applyPaletteToDocument(palette: ThemePalette, fontSizePx: number): void {
  const root = document.documentElement;
  root.dataset.themeMode = palette.mode;
  root.style.setProperty("--ink-bg", palette.background);
  root.style.setProperty("--ink-surface", palette.surface);
  root.style.setProperty("--ink-surface-elevated", palette.surfaceElevated);
  root.style.setProperty("--ink-border", palette.border);
  root.style.setProperty("--ink-fg", palette.foreground);
  root.style.setProperty("--ink-muted-fg", palette.mutedForeground);
  root.style.setProperty("--ink-accent", palette.accent);
  root.style.setProperty("--ink-selection", palette.selection);
  root.style.setProperty("--ink-red", palette.red);
  root.style.setProperty("--ink-yellow", palette.yellow);
  root.style.setProperty("--ink-green", palette.green);
  root.style.setProperty("--ink-cyan", palette.cyan);
  root.style.setProperty("--ink-blue", palette.blue);
  root.style.setProperty("--ink-magenta", palette.magenta);
  root.style.setProperty("--ink-orange", palette.orange);
  root.style.setProperty("--ink-font-size", `${fontSizePx}px`);
}
