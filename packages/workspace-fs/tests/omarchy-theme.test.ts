import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BUILTIN_DARK_PALETTE,
  BUILTIN_LIGHT_PALETTE,
  loadActiveThemePalette,
} from "../src/omarchy-theme.ts";

let tmpHome = "";

beforeEach(async () => {
  tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "inkshine-theme-test-"));
});

afterEach(async () => {
  await fs.rm(tmpHome, { recursive: true, force: true });
});

describe("loadActiveThemePalette", () => {
  it("returns dark or light built-in palette for system preference", () => {
    expect(loadActiveThemePalette("system", tmpHome, true)).toEqual(BUILTIN_DARK_PALETTE);
    expect(loadActiveThemePalette("system", tmpHome, false)).toEqual(BUILTIN_LIGHT_PALETTE);
    expect(loadActiveThemePalette("system", tmpHome)).toEqual(BUILTIN_DARK_PALETTE);
  });

  it("respects explicit dark and light preferences regardless of system mode", () => {
    expect(loadActiveThemePalette("dark", tmpHome, false)).toEqual(BUILTIN_DARK_PALETTE);
    expect(loadActiveThemePalette("light", tmpHome, true)).toEqual(BUILTIN_LIGHT_PALETTE);
  });

  it("falls back to dark when no Omarchy theme exists and parses colors.toml when present", async () => {
    expect(loadActiveThemePalette("omarchy", tmpHome, false)).toEqual(BUILTIN_DARK_PALETTE);

    const themeDir = path.join(tmpHome, ".config", "omarchy", "current", "theme");
    await fs.mkdir(themeDir, { recursive: true });
    await fs.writeFile(
      path.join(themeDir, "colors.toml"),
      `mode = "light"\nbackground = "#fdf6e3"\nforeground = "#586e75"\naccent = "#268bd2"\n`,
      "utf8",
    );

    const parsed = loadActiveThemePalette("omarchy", tmpHome, true);
    expect(parsed.name).toBe("Omarchy");
    expect(parsed.mode).toBe("light");
    expect(parsed.background).toBe("#fdf6e3");
    expect(parsed.foreground).toBe("#586e75");
    expect(parsed.accent).toBe("#268bd2");
  });
});
