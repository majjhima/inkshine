import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  resolveAndroidApkFileName,
  resolveAndroidReleaseSigning,
} from "../scripts/android-signing.mjs";

const SENTINEL_STORE_PW = "SUPER_SECRET_STORE_PW_999";
const SENTINEL_KEY_PW = "SUPER_SECRET_KEY_PW_888";

function assertNoSecrets(result: {
  readonly statusLines: readonly string[];
  readonly podmanArgs: readonly string[];
  readonly gradleArgs: readonly string[];
  readonly errorMessage?: string;
}) {
  const combined = [
    ...result.statusLines,
    ...result.podmanArgs,
    ...result.gradleArgs,
    result.errorMessage ?? "",
  ].join("\n");
  expect(combined).not.toContain(SENTINEL_STORE_PW);
  expect(combined).not.toContain(SENTINEL_KEY_PW);
}

describe("resolveAndroidReleaseSigning", () => {
  it("skips release signing checks for debug builds", () => {
    const res = resolveAndroidReleaseSigning({
      isRelease: false,
      requireSigning: true,
      env: {
        ANDROID_KEYSTORE_PASSWORD: SENTINEL_STORE_PW,
        ANDROID_KEY_PASSWORD: SENTINEL_KEY_PW,
      },
      homeDir: "/home/alice",
      isFile: () => false,
    });
    expect(res).toEqual({
      ok: true,
      mode: "debug",
      statusLines: [],
      podmanArgs: [],
      gradleArgs: [],
    });
    assertNoSecrets(res);
  });

  it("configures signed Podman and Gradle args without exposing secrets when all inputs are valid", () => {
    const keystorePath = path.resolve("/home/alice/keys/inkshine-release.jks");
    const res = resolveAndroidReleaseSigning({
      isRelease: true,
      requireSigning: false,
      env: {
        ANDROID_KEYSTORE_PATH: keystorePath,
        ANDROID_KEY_ALIAS: "inkshine",
        ANDROID_KEYSTORE_PASSWORD: SENTINEL_STORE_PW,
        ANDROID_KEY_PASSWORD: SENTINEL_KEY_PW,
      },
      homeDir: "/home/alice",
      isFile: (p: string) => p === keystorePath,
    });
    expect(res.ok).toBe(true);
    expect(res.mode).toBe("signed");
    expect(res.podmanArgs).toEqual([
      "-v",
      `${keystorePath}:/run/keystore.jks:ro`,
      "-e",
      "ANDROID_KEYSTORE_PATH=/run/keystore.jks",
      "-e",
      "ANDROID_KEYSTORE_PASSWORD",
      "-e",
      "ANDROID_KEY_ALIAS",
      "-e",
      "ANDROID_KEY_PASSWORD",
    ]);
    expect(res.gradleArgs).toEqual(["-PrequireSigning=true"]);
    expect(res.statusLines.join("\n")).toContain("mode:     SIGNED");
    expect(res.statusLines.join("\n")).toContain("storePw:  set");
    expect(res.statusLines.join("\n")).toContain("keyPw:    set");
    expect(res.statusLines.join("\n")).toContain("alias:    inkshine");
    assertNoSecrets(res);
  });

  it("expands leading tilde in ANDROID_KEYSTORE_PATH", () => {
    const expected = path.resolve("/home/alice", "keys/release.jks");
    const res = resolveAndroidReleaseSigning({
      isRelease: true,
      requireSigning: true,
      env: {
        ANDROID_KEYSTORE_PATH: "~/keys/release.jks",
        ANDROID_KEY_ALIAS: "inkshine",
        ANDROID_KEYSTORE_PASSWORD: SENTINEL_STORE_PW,
        ANDROID_KEY_PASSWORD: SENTINEL_KEY_PW,
      },
      homeDir: "/home/alice",
      isFile: (p: string) => p === expected,
    });
    expect(res.ok).toBe(true);
    expect(res.mode).toBe("signed");
    expect(res.podmanArgs).toContain(`${expected}:/run/keystore.jks:ro`);
    assertNoSecrets(res);
  });

  it("fails closed when the keystore file does not exist", () => {
    const missing = path.resolve("/home/alice/keys/missing.jks");
    const res = resolveAndroidReleaseSigning({
      isRelease: true,
      requireSigning: false,
      env: {
        ANDROID_KEYSTORE_PATH: missing,
        ANDROID_KEY_ALIAS: "inkshine",
        ANDROID_KEYSTORE_PASSWORD: SENTINEL_STORE_PW,
        ANDROID_KEY_PASSWORD: SENTINEL_KEY_PW,
      },
      homeDir: "/home/alice",
      isFile: () => false,
    });
    expect(res.ok).toBe(false);
    expect(res.mode).toBe("invalid");
    expect(res.statusLines.join("\n")).toContain(`${missing} (NOT FOUND)`);
    assertNoSecrets(res);
  });

  it("fails closed when only partial signing env vars are set", () => {
    const keystorePath = path.resolve("/home/alice/keys/release.jks");
    const missingPw = resolveAndroidReleaseSigning({
      isRelease: true,
      requireSigning: false,
      env: {
        ANDROID_KEYSTORE_PATH: keystorePath,
        ANDROID_KEY_ALIAS: "inkshine",
      },
      homeDir: "/home/alice",
      isFile: (p: string) => p === keystorePath,
    });
    expect(missingPw.ok).toBe(false);
    expect(missingPw.mode).toBe("invalid");
    expect(missingPw.statusLines.join("\n")).toContain("storePw:  missing");
    expect(missingPw.statusLines.join("\n")).toContain("keyPw:    missing");

    const missingPath = resolveAndroidReleaseSigning({
      isRelease: true,
      requireSigning: false,
      env: {
        ANDROID_KEYSTORE_PASSWORD: SENTINEL_STORE_PW,
        ANDROID_KEY_PASSWORD: SENTINEL_KEY_PW,
      },
      homeDir: "/home/alice",
      isFile: () => true,
    });
    expect(missingPath.ok).toBe(false);
    expect(missingPath.mode).toBe("invalid");
    expect(missingPath.statusLines.join("\n")).toContain("keystore: (not set)");
    assertNoSecrets(missingPath);
  });

  it("fails closed with CI-vs-local hint when ANDROID_KEYSTORE_BASE64 is set without path", () => {
    const res = resolveAndroidReleaseSigning({
      isRelease: true,
      requireSigning: false,
      env: {
        ANDROID_KEYSTORE_BASE64: "ZmFrZS1rZXlzdG9yZQ==",
        ANDROID_KEY_ALIAS: "inkshine",
        ANDROID_KEYSTORE_PASSWORD: SENTINEL_STORE_PW,
        ANDROID_KEY_PASSWORD: SENTINEL_KEY_PW,
      },
      homeDir: "/home/alice",
      isFile: () => false,
    });
    expect(res.ok).toBe(false);
    expect(res.mode).toBe("invalid");
    expect(res.statusLines.join("\n")).toContain("ANDROID_KEYSTORE_BASE64 is set (for CI)");
    assertNoSecrets(res);
  });

  it("fails closed when --signed is required without signing env vars", () => {
    const res = resolveAndroidReleaseSigning({
      isRelease: true,
      requireSigning: true,
      env: {},
      homeDir: "/home/alice",
      isFile: () => false,
    });
    expect(res.ok).toBe(false);
    expect(res.mode).toBe("invalid");
    expect(res.errorMessage).toContain("incomplete");
  });

  it("allows unsigned release builds when neither --signed nor signing env vars are set", () => {
    const res = resolveAndroidReleaseSigning({
      isRelease: true,
      requireSigning: false,
      env: {},
      homeDir: "/home/alice",
      isFile: () => false,
    });
    expect(res.ok).toBe(true);
    expect(res.mode).toBe("unsigned");
    expect(res.statusLines.join("\n")).toContain("mode:     UNSIGNED");
    expect(res.statusLines.join("\n")).toContain("building UNSIGNED release APK");

    const withProps = resolveAndroidReleaseSigning({
      isRelease: true,
      requireSigning: false,
      env: {},
      homeDir: "/home/alice",
      isFile: () => false,
      hasKeystoreProperties: true,
    });
    expect(withProps.ok).toBe(true);
    expect(withProps.mode).toBe("unsigned");
    expect(withProps.statusLines.join("\n")).toContain("android/keystore.properties found");
  });
});

describe("resolveAndroidApkFileName", () => {
  it("formats signed release APKs using semver and dev versions", () => {
    expect(resolveAndroidApkFileName({ version: "0.2.0", isRelease: true, isSigned: true })).toBe(
      "Inkshine-0.2.0-android-universal.apk",
    );
    expect(
      resolveAndroidApkFileName({
        version: "0.2.0-dev.8.g159981e",
        isRelease: true,
        isSigned: true,
      }),
    ).toBe("Inkshine-0.2.0-dev.8.g159981e-android-universal.apk");
  });

  it("formats unsigned release APKs", () => {
    expect(resolveAndroidApkFileName({ version: "0.2.0", isRelease: true, isSigned: false })).toBe(
      "Inkshine-0.2.0-android-universal-unsigned.apk",
    );
    expect(
      resolveAndroidApkFileName({
        version: "0.2.0-dev.8.g159981e",
        isRelease: true,
        isSigned: false,
      }),
    ).toBe("Inkshine-0.2.0-dev.8.g159981e-android-universal-unsigned.apk");
  });

  it("formats debug APKs regardless of isSigned", () => {
    expect(resolveAndroidApkFileName({ version: "0.2.0", isRelease: false, isSigned: false })).toBe(
      "Inkshine-0.2.0-android-universal-debug.apk",
    );
    expect(resolveAndroidApkFileName({ version: "0.2.0", isRelease: false, isSigned: true })).toBe(
      "Inkshine-0.2.0-android-universal-debug.apk",
    );
    expect(
      resolveAndroidApkFileName({
        version: "0.2.0-dev.8.g159981e",
        isRelease: false,
        isSigned: false,
      }),
    ).toBe("Inkshine-0.2.0-dev.8.g159981e-android-universal-debug.apk");
  });

  it("trims whitespace and strips a single leading v or V", () => {
    expect(resolveAndroidApkFileName({ version: "v0.2.0", isRelease: true, isSigned: true })).toBe(
      "Inkshine-0.2.0-android-universal.apk",
    );
    expect(resolveAndroidApkFileName({ version: "V0.2.0", isRelease: true, isSigned: true })).toBe(
      "Inkshine-0.2.0-android-universal.apk",
    );
    expect(
      resolveAndroidApkFileName({ version: "  v0.2.0  ", isRelease: true, isSigned: true }),
    ).toBe("Inkshine-0.2.0-android-universal.apk");
    expect(resolveAndroidApkFileName({ version: "vv0.2.0", isRelease: true, isSigned: true })).toBe(
      "Inkshine-v0.2.0-android-universal.apk",
    );
  });

  it("rejects empty versions, path separators, parent traversal, and control characters", () => {
    const invalidVersions = [
      "",
      "   ",
      "v",
      "V",
      "0.2.0/foo",
      "0.2.0\\foo",
      "..",
      "../0.2.0",
      "0.2..0",
      "0.2.0\x00",
      "0.2.0\n",
      "0.2\r0",
      "0.2.0\x1f",
      "0.2.0\x7f",
    ];
    for (const version of invalidVersions) {
      expect(() =>
        resolveAndroidApkFileName({ version, isRelease: true, isSigned: true }),
      ).toThrow();
    }
  });
});
