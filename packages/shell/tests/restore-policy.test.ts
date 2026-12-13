import type { HotExitState, HotExitWindow } from "@inkshine/contracts";
import { describe, expect, it } from "vitest";
import { selectWindowsToRestore } from "../src/restore-policy.ts";

const win = (windowKey: string, extra: Partial<HotExitWindow> = {}): HotExitWindow => ({
  windowKey,
  workspaceRoot: `/repo/${windowKey}`,
  activeFilePath: null,
  tabs: [],
  ...extra,
});
const keys = (windows: HotExitWindow[]) =>
  selectWindowsToRestore({ schemaVersion: 1, windows } satisfies HotExitState).map(
    (w) => w.windowKey,
  );

describe("@inkshine/shell bare-launch restore policy", () => {
  it("restores nothing on first run", () => {
    expect(keys([])).toEqual([]);
  });

  it("restores only the single most recent window", () => {
    expect(keys([win("a"), win("b")])).toEqual(["b"]);
  });

  it("skips windows the user closed", () => {
    expect(keys([win("a"), win("b", { closed: true })])).toEqual(["a"]);
    expect(keys([win("a", { closed: true })])).toEqual([]);
  });

  it("does not pull in other windows just because they hold unsaved buffers", () => {
    const dirty = win("dirty", {
      tabs: [
        {
          filePath: "/x.md",
          dirtyContent: "unsaved",
          baseHash: null,
          mode: "raw",
          cursorOffset: 0,
        },
      ],
    });
    expect(keys([dirty, win("latest")])).toEqual(["latest"]);
  });
});
