import { describe, expect, it } from "vitest";
import { parseArgs } from "../bin/args.mjs";

describe("parseArgs", () => {
  it("returns plain targets", () => {
    expect(parseArgs([])).toEqual({ targets: [] });
    expect(parseArgs(["a.md", "docs/"])).toEqual({ targets: ["a.md", "docs/"] });
  });

  it("handles help", () => {
    expect(parseArgs(["-h"])).toEqual({ help: true });
    expect(parseArgs(["a.md", "--help"])).toEqual({ help: true });
  });

  it("handles version", () => {
    expect(parseArgs(["-v"])).toEqual({ version: true });
    expect(parseArgs(["--version"])).toEqual({ version: true });
  });

  it("rejects unknown options", () => {
    expect(parseArgs(["--bogus"])).toEqual({ error: "unknown option '--bogus'" });
    expect(parseArgs(["a.md", "-x"])).toEqual({ error: "unknown option '-x'" });
  });

  it("treats everything after -- as targets", () => {
    expect(parseArgs(["a.md", "--", "--help", "-x"])).toEqual({
      targets: ["a.md", "--help", "-x"],
    });
  });
});
