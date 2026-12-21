import * as path from "node:path";

export const SIGNING_ENV_KEYS = [
  "ANDROID_KEYSTORE_PATH",
  "ANDROID_KEY_ALIAS",
  "ANDROID_KEYSTORE_PASSWORD",
  "ANDROID_KEY_PASSWORD",
];

function expandTilde(rawPath, homeDir) {
  if (!homeDir) return rawPath;
  if (rawPath === "~") return homeDir;
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(homeDir, rawPath.slice(2));
  }
  return rawPath;
}

function hasAsciiControlChar(value) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves the GitHub Release-format APK filename for local and release Android builds.
 */
export function resolveAndroidApkFileName({ version, isRelease, isSigned = false }) {
  const rawVersion = typeof version === "string" ? version : "";
  if (hasAsciiControlChar(rawVersion)) {
    throw new Error("Invalid Android APK version: control characters are not allowed.");
  }

  const trimmed = rawVersion.trim();
  const cleanVersion = trimmed.replace(/^[vV]/, "");
  if (
    !cleanVersion ||
    cleanVersion.includes("/") ||
    cleanVersion.includes("\\") ||
    cleanVersion.includes("..")
  ) {
    throw new Error(`Invalid Android APK version: "${trimmed}"`);
  }

  if (!isRelease) {
    return `Inkshine-${cleanVersion}-android-universal-debug.apk`;
  }
  return isSigned
    ? `Inkshine-${cleanVersion}-android-universal.apk`
    : `Inkshine-${cleanVersion}-android-universal-unsigned.apk`;
}

/**
 * Evaluates Android release signing configuration without ever returning or logging secret values.
 */
export function resolveAndroidReleaseSigning({
  isRelease,
  requireSigning = false,
  env = process.env,
  homeDir = "",
  isFile = () => false,
  hasKeystoreProperties = false,
}) {
  if (!isRelease) {
    return {
      ok: true,
      mode: "debug",
      statusLines: [],
      podmanArgs: [],
      gradleArgs: [],
    };
  }

  const rawPath =
    typeof env.ANDROID_KEYSTORE_PATH === "string" ? env.ANDROID_KEYSTORE_PATH.trim() : "";
  const alias = typeof env.ANDROID_KEY_ALIAS === "string" ? env.ANDROID_KEY_ALIAS.trim() : "";
  const hasStorePw = Boolean(env.ANDROID_KEYSTORE_PASSWORD);
  const hasKeyPw = Boolean(env.ANDROID_KEY_PASSWORD);
  const hasBase64 =
    typeof env.ANDROID_KEYSTORE_BASE64 === "string" &&
    env.ANDROID_KEYSTORE_BASE64.trim().length > 0;

  const expandedPath = rawPath ? path.resolve(expandTilde(rawPath, homeDir)) : "";
  const keystoreExists = expandedPath ? Boolean(isFile(expandedPath)) : false;
  const anySigningInput = Boolean(rawPath || alias || hasStorePw || hasKeyPw || hasBase64);
  const allValid = Boolean(expandedPath && keystoreExists && alias && hasStorePw && hasKeyPw);

  const mode = allValid ? "signed" : requireSigning || anySigningInput ? "invalid" : "unsigned";
  const keystoreSummary = !expandedPath
    ? "(not set)"
    : keystoreExists
      ? `${expandedPath} (found -> mounted at /run/keystore.jks)`
      : `${expandedPath} (NOT FOUND)`;

  const statusLines = [
    "Android release signing:",
    `  mode:     ${mode.toUpperCase()}`,
    `  keystore: ${keystoreSummary}`,
    `  alias:    ${alias || "(not set)"}`,
    `  storePw:  ${hasStorePw ? "set" : "missing"}`,
    `  keyPw:    ${hasKeyPw ? "set" : "missing"}`,
  ];

  if (hasBase64 && !rawPath) {
    statusLines.push(
      "  note:     ANDROID_KEYSTORE_BASE64 is set (for CI), but local builds require ANDROID_KEYSTORE_PATH pointing to your .jks file.",
    );
  }

  if (mode === "signed") {
    // Pass -e VAR without "=value" so Podman inherits secrets from env instead of argv/ps.
    return {
      ok: true,
      mode: "signed",
      statusLines,
      podmanArgs: [
        "-v",
        `${expandedPath}:/run/keystore.jks:ro`,
        "-e",
        "ANDROID_KEYSTORE_PATH=/run/keystore.jks",
        "-e",
        "ANDROID_KEYSTORE_PASSWORD",
        "-e",
        "ANDROID_KEY_ALIAS",
        "-e",
        "ANDROID_KEY_PASSWORD",
      ],
      gradleArgs: ["-PrequireSigning=true"],
    };
  }

  if (mode === "invalid") {
    return {
      ok: false,
      mode: "invalid",
      statusLines,
      errorMessage:
        "Signed Android release build requested (or partial signing environment variables detected), but signing configuration is incomplete. Fix the missing items above or unset signing env vars to build an unsigned APK.",
      podmanArgs: [],
      gradleArgs: [],
    };
  }

  if (hasKeystoreProperties) {
    statusLines.push(
      "  note:     android/keystore.properties found on host; host paths outside android/ are not visible inside Podman unless ANDROID_KEYSTORE_PATH is set.",
    );
  } else {
    statusLines.push(
      "  note:     building UNSIGNED release APK (pass --signed or set ANDROID_KEYSTORE_* env vars to sign)",
    );
  }

  return {
    ok: true,
    mode: "unsigned",
    statusLines,
    podmanArgs: [],
    gradleArgs: [],
  };
}
