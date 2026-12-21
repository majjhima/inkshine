import { describe, expect, it } from "vitest";
import { computeVersionCode, resolveVersionFromInputs } from "../scripts/resolve-version.mjs";

describe("resolve-version", () => {
  it("returns exact clean release and prerelease tag versions", () => {
    expect(
      resolveVersionFromInputs({
        baseVersion: "0.2.0",
        gitDescribe: "v0.2.0-0-gabc1234",
      }),
    ).toEqual({
      version: "0.2.0",
      baseVersion: "0.2.0",
      versionCode: 200,
      isDev: false,
      tagVersion: "0.2.0",
      commitsAhead: 0,
      gitSha: "abc1234",
      dirty: false,
    });

    expect(
      resolveVersionFromInputs({
        baseVersion: "0.2.0",
        gitDescribe: "v0.2.0-rc.1-0-gabc1234",
      }),
    ).toEqual({
      version: "0.2.0-rc.1",
      baseVersion: "0.2.0",
      versionCode: 200,
      isDev: false,
      tagVersion: "0.2.0-rc.1",
      commitsAhead: 0,
      gitSha: "abc1234",
      dirty: false,
    });
  });

  it("formats dev versions for commits ahead of tag or dirty trees", () => {
    expect(
      resolveVersionFromInputs({
        baseVersion: "0.2.0",
        gitDescribe: "v0.1.0-3-gabc1234",
      }),
    ).toEqual({
      version: "0.2.0-dev.3.gabc1234",
      baseVersion: "0.2.0",
      versionCode: 200,
      isDev: true,
      tagVersion: "0.1.0",
      commitsAhead: 3,
      gitSha: "abc1234",
      dirty: false,
    });

    expect(
      resolveVersionFromInputs({
        baseVersion: "0.2.0",
        gitDescribe: "v0.1.0-0-gdff2033-dirty",
      }),
    ).toEqual({
      version: "0.2.0-dev.0.gdff2033.dirty",
      baseVersion: "0.2.0",
      versionCode: 200,
      isDev: true,
      tagVersion: "0.1.0",
      commitsAhead: 0,
      gitSha: "dff2033",
      dirty: true,
    });

    expect(
      resolveVersionFromInputs({
        baseVersion: "0.2.0",
        gitDescribe: "v0.2.0-0-gabc1234-dirty",
      }),
    ).toEqual({
      version: "0.2.0-dev.0.gabc1234.dirty",
      baseVersion: "0.2.0",
      versionCode: 200,
      isDev: true,
      tagVersion: "0.2.0",
      commitsAhead: 0,
      gitSha: "abc1234",
      dirty: true,
    });
  });

  it("falls back for shallow clones without tags, source tarballs, and env overrides", () => {
    expect(
      resolveVersionFromInputs({
        baseVersion: "0.2.0",
        gitDescribe: null,
        gitSha: "def5678",
        gitCommitCount: 1,
        gitDirty: false,
      }),
    ).toEqual({
      version: "0.2.0-dev.1.gdef5678",
      baseVersion: "0.2.0",
      versionCode: 200,
      isDev: true,
      tagVersion: null,
      commitsAhead: 1,
      gitSha: "def5678",
      dirty: false,
    });

    expect(
      resolveVersionFromInputs({
        baseVersion: "0.2.0",
      }),
    ).toEqual({
      version: "0.2.0",
      baseVersion: "0.2.0",
      versionCode: 200,
      isDev: false,
      tagVersion: null,
      commitsAhead: null,
      gitSha: null,
      dirty: false,
    });

    expect(
      resolveVersionFromInputs({
        baseVersion: "0.2.0",
        envVersion: "0.2.0-custom.1",
        gitDescribe: "v0.1.0-5-g9999999-dirty",
      }),
    ).toEqual({
      version: "0.2.0-custom.1",
      baseVersion: "0.2.0",
      versionCode: 200,
      isDev: false,
      tagVersion: null,
      commitsAhead: null,
      gitSha: null,
      dirty: false,
    });
  });

  it("computes Android versionCode from base semver", () => {
    expect(computeVersionCode("0.1.0")).toBe(100);
    expect(computeVersionCode("0.2.0")).toBe(200);
    expect(computeVersionCode("0.2.0-dev.3.gabc1234.dirty")).toBe(200);
  });
});
