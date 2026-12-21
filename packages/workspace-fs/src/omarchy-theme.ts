import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ThemePalette, ThemePreference, Unsubscribe } from "@inkshine/contracts";

export const BUILTIN_DARK_PALETTE: ThemePalette = {
  name: "Inkshine Dark",
  mode: "dark",
  background: "#181a1f",
  surface: "#21252b",
  surfaceElevated: "#2c313c",
  border: "#343a46",
  foreground: "#dcdfe4",
  mutedForeground: "#8b93a2",
  accent: "#61afef",
  selection: "#3e4451",
  red: "#e06c75",
  yellow: "#e5c07b",
  green: "#98c379",
  cyan: "#56b6c2",
  blue: "#61afef",
  magenta: "#c678dd",
  orange: "#d19a66",
};

export const BUILTIN_LIGHT_PALETTE: ThemePalette = {
  name: "Inkshine Light",
  mode: "light",
  background: "#fafafa",
  surface: "#f0f1f4",
  surfaceElevated: "#e4e6ec",
  border: "#d5d8e0",
  foreground: "#23262e",
  mutedForeground: "#636a78",
  accent: "#2563eb",
  selection: "#bfdbfe",
  red: "#dc2626",
  yellow: "#b45309",
  green: "#15803d",
  cyan: "#0e7490",
  blue: "#2563eb",
  magenta: "#9333ea",
  orange: "#c2410c",
};

/**
 * Parses Omarchy's `colors.toml` (key = "value" pairs) into a ThemePalette.
 */
export function parseOmarchyColorsToml(tomlText: string): ThemePalette | null {
  const values = new Map<string, string>();
  for (const line of tomlText.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9_]+)\s*=\s*"([^"]+)"/.exec(line);
    if (match?.[1] && match[2]) {
      values.set(match[1], match[2]);
    }
  }
  const bg = values.get("background");
  const fg = values.get("foreground");
  if (!bg || !fg) return null;

  const mode = values.get("mode") === "light" ? "light" : "dark";
  const fallback = mode === "light" ? BUILTIN_LIGHT_PALETTE : BUILTIN_DARK_PALETTE;

  return {
    name: "Omarchy",
    mode,
    background: bg,
    surface: values.get("dark_background") ?? values.get("lighter_background") ?? fallback.surface,
    surfaceElevated: values.get("lighter_background") ?? fallback.surfaceElevated,
    border: values.get("muted") ?? values.get("selection") ?? fallback.border,
    foreground: fg,
    mutedForeground:
      values.get("dark_foreground") ?? values.get("muted") ?? fallback.mutedForeground,
    accent: values.get("accent") ?? values.get("blue") ?? fallback.accent,
    selection: values.get("selection") ?? fallback.selection,
    red: values.get("red") ?? fallback.red,
    yellow: values.get("yellow") ?? fallback.yellow,
    green: values.get("green") ?? fallback.green,
    cyan: values.get("cyan") ?? fallback.cyan,
    blue: values.get("blue") ?? fallback.blue,
    magenta: values.get("magenta") ?? fallback.magenta,
    orange: values.get("orange") ?? fallback.orange,
  };
}

export function candidateOmarchyThemePaths(homeDir = os.homedir()): readonly string[] {
  return [
    path.join(homeDir, ".local", "state", "omarchy", "current", "theme", "colors.toml"),
    path.join(homeDir, ".config", "omarchy", "current", "theme", "colors.toml"),
  ];
}

export function loadActiveThemePalette(
  preference: ThemePreference,
  homeDir = os.homedir(),
  systemIsDark = true,
): ThemePalette {
  if (preference === "dark") return BUILTIN_DARK_PALETTE;
  if (preference === "light") return BUILTIN_LIGHT_PALETTE;
  if (preference === "system") {
    return systemIsDark ? BUILTIN_DARK_PALETTE : BUILTIN_LIGHT_PALETTE;
  }

  for (const file of candidateOmarchyThemePaths(homeDir)) {
    try {
      const content = fs.readFileSync(file, "utf8");
      const parsed = parseOmarchyColorsToml(content);
      if (parsed) return parsed;
    } catch {
      // Try next candidate
    }
  }
  return BUILTIN_DARK_PALETTE;
}

export function watchOmarchyTheme(
  onChange: (palette: ThemePalette) => void,
  homeDir = os.homedir(),
): Unsubscribe {
  const dirsToWatch = [
    path.join(homeDir, ".local", "state", "omarchy", "current"),
    path.join(homeDir, ".config", "omarchy", "current"),
  ];
  const watchers: fs.FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const notify = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      onChange(loadActiveThemePalette("omarchy", homeDir));
    }, 120);
  };

  for (const dir of dirsToWatch) {
    if (!fs.existsSync(dir)) continue;
    try {
      const w = fs.watch(dir, { recursive: true }, notify);
      w.on("error", () => undefined);
      watchers.push(w);
    } catch {
      // Ignore watch error
    }
  }

  return () => {
    if (timer) clearTimeout(timer);
    for (const w of watchers) w.close();
  };
}
