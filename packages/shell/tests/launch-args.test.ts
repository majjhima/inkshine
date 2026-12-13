import { describe, expect, it } from "vitest";
import { parseElectronLaunchArgs } from "../src/launch-args.ts";

describe("parseElectronLaunchArgs", () => {
  it("parses explicit CLI launcher handoff args", () => {
    expect(
      parseElectronLaunchArgs(
        [
          "/usr/bin/electron",
          "dist/main.cjs",
          "--inkshine-cwd=/tmp/ws",
          '--inkshine-targets=["notes.md","docs"]',
        ],
        false,
        "/fallback",
      ),
    ).toEqual({
      type: "open",
      cwd: "/tmp/ws",
      targets: ["notes.md", "docs"],
    });
  });

  it("ignores entry script args when unpackaged without explicit targets", () => {
    expect(
      parseElectronLaunchArgs(
        ["/usr/bin/electron", "/repo/packages/shell/dist/main.cjs", "--no-sandbox"],
        false,
        "/tmp/cwd",
      ),
    ).toEqual({
      type: "open",
      cwd: "/tmp/cwd",
      targets: [],
    });
  });

  it("extracts file and folder targets for packaged desktop launches", () => {
    expect(
      parseElectronLaunchArgs(
        [
          "/Applications/Inkshine.app/Contents/MacOS/Inkshine",
          "-psn_0_12345",
          "--enable-features=WaylandWindowDecorations",
          "/Users/demo/README.md",
          "/Users/demo/docs",
        ],
        true,
        "/Users/demo",
      ),
    ).toEqual({
      type: "open",
      cwd: "/Users/demo",
      targets: ["/Users/demo/README.md", "/Users/demo/docs"],
    });
  });

  it("preserves hyphen-prefixed filenames after -- in packaged launches", () => {
    expect(
      parseElectronLaunchArgs(
        ["inkshine.exe", "--", "-weird-name.md", "--help"],
        true,
        "C:\\Users\\demo",
      ),
    ).toEqual({
      type: "open",
      cwd: "C:\\Users\\demo",
      targets: ["-weird-name.md", "--help"],
    });
  });
});
