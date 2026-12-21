import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AppRuntimeInfo } from "@inkshine/contracts";
import type { AppDirectories } from "@inkshine/workspace-fs";
import { shellQuotePosix } from "./remote-host-shim.ts";

export const CLI_SHIM_MARKER_POSIX = "# inkshine-managed-cli-shim";
export const DESKTOP_ENTRY_MARKER = "# inkshine-managed-desktop-entry";

export type ManagedFileOutcome = "written" | "updated" | "unchanged" | "skipped-unmanaged";

export interface SyncDesktopIntegrationOptions {
  readonly isPackaged: boolean;
  readonly appVersion: string;
  readonly runtimeInfo?: AppRuntimeInfo;
  readonly dirs: AppDirectories;
  readonly assetsDir: string;
  readonly execPath: string;
  readonly platform?: NodeJS.Platform;
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly refreshDesktopCaches?: boolean;
}

export interface DesktopIntegrationDirs {
  readonly binDir: string;
  readonly xdgDataDir: string;
  readonly isIsolated: boolean;
}

export interface SyncDesktopIntegrationResult {
  readonly active: boolean;
  readonly cliPaths: readonly string[];
  readonly cliOutcomes: Readonly<Record<string, ManagedFileOutcome>>;
  readonly desktopEntryPath: string | null;
  readonly desktopEntryOutcome: ManagedFileOutcome | null;
  readonly iconOutcomes: Readonly<Record<string, ManagedFileOutcome>>;
}

const DESKTOP_EXEC_SPECIAL_RE = /[\s"'\\$`<>~|&;*?#()%]/;

const WARM_OPEN_NODE_SCRIPT = [
  'const net = require("node:net");',
  'const os = require("node:os");',
  'const path = require("node:path");',
  'const uid = typeof process.getuid === "function" ? process.getuid() : 0;',
  'const sock = process.env.INKSHINE_SOCKET_PATH || path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), "inkshine-" + uid + ".sock");',
  'const payload = JSON.stringify({ type: "open", cwd: process.env.INKSHINE_CLI_CWD || process.cwd(), targets: process.argv.slice(1) }) + "\\n";',
  "const c = net.createConnection(sock);",
  "let done = false;",
  "const end = (ok) => { if (done) return; done = true; c.destroy(); process.exit(ok ? 0 : 1); };",
  "c.setTimeout(350, () => end(false));",
  'c.on("error", () => end(false));',
  'c.on("connect", () => c.write(payload));',
  'c.on("data", (buf) => end(buf.toString("utf8").includes(\'"ok":true\')));',
].join(" ");

export function formatDesktopExecArg(value: string): string {
  if (!value) return "";
  if (!DESKTOP_EXEC_SPECIAL_RE.test(value)) return value;
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/`/g, "\\`")
    .replace(/\$/g, "\\$")
    .replace(/%/g, "%%");
  return `"${escaped}"`;
}

export function formatDesktopStringValue(value: string): string {
  return value.replace(/\\/g, "\\\\");
}

export function hasExpectedManagedMode(
  statMode: number,
  expectedMode: number,
  hostPlatform: NodeJS.Platform = process.platform,
): boolean {
  return hostPlatform === "win32" || (statMode & 0o777) === expectedMode;
}

function platformDisplayLabel(platform: NodeJS.Platform): string {
  switch (platform) {
    case "darwin":
      return "macOS";
    case "win32":
      return "Windows";
    default:
      return "Linux";
  }
}

function distributionDisplayLabel(distribution?: AppRuntimeInfo["distribution"]): string | null {
  switch (distribution) {
    case "appimage":
      return "AppImage";
    case "portable":
      return "Portable";
    case "packaged":
      return "Installed";
    case "development":
      return "Development";
    default:
      return null;
  }
}

export function formatCliVersionInfo(options: {
  readonly appVersion: string;
  readonly platform: NodeJS.Platform;
  readonly distribution?: AppRuntimeInfo["distribution"];
  readonly runtimeInfo?: AppRuntimeInfo;
}): string {
  const dist = options.distribution ?? options.runtimeInfo?.distribution;
  const distLabel = distributionDisplayLabel(dist);
  const runtimeParts: string[] = [];
  if (options.runtimeInfo?.electronVersion) {
    runtimeParts.push(`Electron ${options.runtimeInfo.electronVersion}`);
  }
  if (options.runtimeInfo?.chromiumVersion) {
    runtimeParts.push(`Chromium ${options.runtimeInfo.chromiumVersion}`);
  }
  if (options.runtimeInfo?.nodeVersion) {
    runtimeParts.push(`Node ${options.runtimeInfo.nodeVersion}`);
  }

  const lines = [
    `Inkshine v${options.appVersion}`,
    `Platform: ${platformDisplayLabel(options.platform)}${distLabel ? ` (${distLabel})` : ""}`,
  ];
  if (runtimeParts.length > 0) {
    lines.push(`Runtime: ${runtimeParts.join(" · ")}`);
  }
  lines.push("License: MIT", "Copyright: Copyright © 2026 Matthew S. Moore");
  return lines.join("\n");
}

export function renderPosixCliWrapper(options: {
  readonly appVersion: string;
  readonly runtimePath: string;
  readonly isAppImage: boolean;
  readonly platform?: NodeJS.Platform;
  readonly distribution?: AppRuntimeInfo["distribution"];
  readonly runtimeInfo?: AppRuntimeInfo;
}): string {
  const qRuntime = shellQuotePosix(options.runtimePath);
  const qWarmJs = shellQuotePosix(WARM_OPEN_NODE_SCRIPT);
  const versionInfo = formatCliVersionInfo({
    appVersion: options.appVersion,
    platform: options.platform ?? (options.isAppImage ? "linux" : "darwin"),
    distribution: options.distribution ?? (options.isAppImage ? "appimage" : "packaged"),
    runtimeInfo: options.runtimeInfo,
  });

  const lines = [
    "#!/bin/sh",
    CLI_SHIM_MARKER_POSIX,
    "set -eu",
    `APP_BIN=${qRuntime}`,
    `WARM_JS=${qWarmJs}`,
    "",
    "print_usage() {",
    "  cat <<'EOF'",
    "Usage: inkshine [options] [--] [file|dir ...]",
    "       is [options] [--] [file|dir ...]",
    "",
    "Open files or folders in Inkshine (reuses a running instance if any).",
    "",
    "Options:",
    "  -h, --help     Show this help and exit",
    "  -v, --version  Print version and exit",
    "  --             Treat all following arguments as paths",
    "EOF",
    "}",
    "",
    "print_version() {",
    "  cat <<'INKSHINE_VERSION_EOF'",
    versionInfo,
    "INKSHINE_VERSION_EOF",
    "}",
    "",
    "TOTAL=$#",
    "I=0",
    "SAW_DD=0",
    'while [ "$I" -lt "$TOTAL" ]; do',
    "  ARG=$1",
    "  shift",
    "  I=$((I + 1))",
    '  if [ "$SAW_DD" -eq 0 ]; then',
    '    case "$ARG" in',
    "      --)",
    "        SAW_DD=1",
    "        continue",
    "        ;;",
    "      -h|--help)",
    "        print_usage",
    "        exit 0",
    "        ;;",
    "      -v|--version)",
    "        print_version",
    "        exit 0",
    "        ;;",
    "      -)",
    "        ;;",
    "      -*)",
    "        printf \"inkshine: unknown option '%s'\\nTry 'inkshine --help' for usage.\\n\" \"$ARG\" >&2",
    "        exit 2",
    "        ;;",
    "    esac",
    "  fi",
    '  if [ "$#" -gt 0 ]; then',
    '    set -- "$@" "$ARG"',
    "  else",
    '    set -- "$ARG"',
    "  fi",
    "done",
    "",
    "if command -v node >/dev/null 2>&1; then",
    '  if [ "$#" -gt 0 ]; then',
    '    INKSHINE_CLI_CWD="$PWD" node -e "$WARM_JS" -- "$@" && exit 0 || true',
    "  else",
    '    INKSHINE_CLI_CWD="$PWD" node -e "$WARM_JS" -- && exit 0 || true',
    "  fi",
    "fi",
    "",
    'if [ ! -x "$APP_BIN" ]; then',
    '  printf "inkshine: executable not found at \'%s\'.\\n" "$APP_BIN" >&2',
    "  exit 127",
    "fi",
    "",
    "unset ELECTRON_RUN_AS_NODE",
  ];

  if (options.isAppImage) {
    lines.push(
      "if [ ! -e /dev/fuse ] || [ ! -r /dev/fuse ] || [ ! -w /dev/fuse ]; then",
      "  export APPIMAGE_EXTRACT_AND_RUN=1",
      "fi",
    );
  }

  lines.push(
    "",
    "if command -v nohup >/dev/null 2>&1; then",
    '  if [ "$#" -gt 0 ]; then',
    '    nohup "$APP_BIN" -- "$@" >/dev/null 2>&1 </dev/null &',
    "  else",
    '    nohup "$APP_BIN" >/dev/null 2>&1 </dev/null &',
    "  fi",
    "else",
    '  if [ "$#" -gt 0 ]; then',
    '    ("$APP_BIN" -- "$@" >/dev/null 2>&1 </dev/null &)',
    "  else",
    '    ("$APP_BIN" >/dev/null 2>&1 </dev/null &)',
    "  fi",
    "fi",
    "",
  );

  return lines.join("\n");
}

export function renderAppImageDesktopEntry(options: {
  readonly execPath: string;
  readonly tryExecPath: string;
  readonly appVersion: string;
}): string {
  const safeTryExec = formatDesktopStringValue(options.tryExecPath);
  return [
    DESKTOP_ENTRY_MARKER,
    "[Desktop Entry]",
    "Type=Application",
    "Name=Inkshine",
    "Comment=Fast, lightweight Markdown and code editor for AI-assisted projects",
    "Icon=inkshine",
    `Exec=${formatDesktopExecArg(options.execPath)} %F`,
    `TryExec=${safeTryExec}`,
    "Terminal=false",
    "Categories=TextEditor;Development;Utility;",
    "MimeType=text/markdown;text/plain;",
    "StartupWMClass=inkshine",
    `X-AppImage-Version=${options.appVersion}`,
    "",
  ].join("\n");
}

export function resolveDesktopIntegrationDirs(options: {
  readonly dirs: AppDirectories;
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
}): DesktopIntegrationDirs {
  const { dirs, homeDir, env } = options;
  const hasExplicitXdgOverride = Boolean(env.INKSHINE_CONFIG_DIR || env.INKSHINE_DATA_DIR);
  const explicitBin = env.INKSHINE_CLI_BIN_DIR?.trim();
  const explicitXdgData = env.INKSHINE_XDG_DATA_DIR?.trim();
  const isIsolated = Boolean(hasExplicitXdgOverride || explicitBin || explicitXdgData);

  const binDir = explicitBin
    ? path.resolve(explicitBin)
    : hasExplicitXdgOverride
      ? path.join(dirs.data, "bin")
      : env.XDG_BIN_HOME?.trim()
        ? path.resolve(env.XDG_BIN_HOME.trim())
        : path.join(homeDir, ".local", "bin");

  const xdgDataDir = explicitXdgData
    ? path.resolve(explicitXdgData)
    : hasExplicitXdgOverride
      ? path.join(dirs.data, "xdg")
      : env.XDG_DATA_HOME?.trim()
        ? path.resolve(env.XDG_DATA_HOME.trim())
        : path.join(homeDir, ".local", "share");

  return { binDir, xdgDataDir, isIsolated };
}

function writeFileAtomicSync(targetPath: string, data: Buffer | string, mode: number): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmpPath, data, { mode });
    fs.chmodSync(tmpPath, mode);
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

function writeManagedFileIfSafe(
  targetPath: string,
  content: string,
  marker: string,
  mode: number,
): ManagedFileOutcome {
  let stat: fs.Stats | null = null;
  try {
    stat = fs.lstatSync(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
  }

  if (!stat) {
    writeFileAtomicSync(targetPath, content, mode);
    return "written";
  }

  if (stat.isSymbolicLink() || !stat.isFile()) {
    return "skipped-unmanaged";
  }

  const existing = fs.readFileSync(targetPath, "utf8");
  if (!existing.includes(marker)) {
    return "skipped-unmanaged";
  }
  if (existing === content && hasExpectedManagedMode(stat.mode, mode)) {
    return "unchanged";
  }
  writeFileAtomicSync(targetPath, content, mode);
  return "updated";
}

function syncIconFile(sourcePath: string, destPath: string): ManagedFileOutcome | null {
  if (!fs.existsSync(sourcePath)) return null;
  const sourceBuf = fs.readFileSync(sourcePath);

  let stat: fs.Stats | null = null;
  try {
    stat = fs.lstatSync(destPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
  }

  if (!stat) {
    writeFileAtomicSync(destPath, sourceBuf, 0o644);
    return "written";
  }

  if (stat.isSymbolicLink() || !stat.isFile()) {
    return "skipped-unmanaged";
  }

  const existingBuf = fs.readFileSync(destPath);
  if (existingBuf.equals(sourceBuf)) {
    return "unchanged";
  }
  writeFileAtomicSync(destPath, sourceBuf, 0o644);
  return "updated";
}

function refreshLinuxDesktopCaches(applicationsDir: string, iconRoot: string): void {
  const runDetached = (cmd: string, args: string[]) => {
    try {
      const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
      child.on("error", () => {
        // Optional helper not installed
      });
      child.unref();
    } catch {
      // Optional helper not installed
    }
  };
  runDetached("update-desktop-database", [applicationsDir]);
  runDetached("gtk-update-icon-cache", ["-f", "-t", iconRoot]);
}

export function syncDesktopIntegration(
  options: SyncDesktopIntegrationOptions,
): SyncDesktopIntegrationResult {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? env.HOME ?? env.USERPROFILE ?? "";

  const emptyResult: SyncDesktopIntegrationResult = {
    active: false,
    cliPaths: [],
    cliOutcomes: {},
    desktopEntryPath: null,
    desktopEntryOutcome: null,
    iconOutcomes: {},
  };

  if (!options.isPackaged || env.INKSHINE_DISABLE_DESKTOP_INTEGRATION === "1") {
    return emptyResult;
  }

  const isLinuxAppImage = platform === "linux" && Boolean(env.APPIMAGE?.trim());
  const isMacPackaged = platform === "darwin";
  if (!isLinuxAppImage && !isMacPackaged) {
    return emptyResult;
  }

  const { binDir, xdgDataDir, isIsolated } = resolveDesktopIntegrationDirs({
    dirs: options.dirs,
    homeDir,
    env,
  });

  const runtimePath = isLinuxAppImage ? path.resolve(env.APPIMAGE?.trim() ?? "") : options.execPath;
  const wrapperContent = renderPosixCliWrapper({
    appVersion: options.appVersion,
    runtimePath,
    isAppImage: isLinuxAppImage,
    platform,
    distribution: options.runtimeInfo?.distribution ?? (isLinuxAppImage ? "appimage" : "packaged"),
    runtimeInfo: options.runtimeInfo,
  });

  const inkshineCliPath = path.join(binDir, "inkshine");
  const isCliPath = path.join(binDir, "is");
  const inkshineOutcome = writeManagedFileIfSafe(
    inkshineCliPath,
    wrapperContent,
    CLI_SHIM_MARKER_POSIX,
    0o755,
  );
  const isOutcome = writeManagedFileIfSafe(isCliPath, wrapperContent, CLI_SHIM_MARKER_POSIX, 0o755);

  const cliOutcomes: Record<string, ManagedFileOutcome> = {
    [inkshineCliPath]: inkshineOutcome,
    [isCliPath]: isOutcome,
  };

  if (!isLinuxAppImage) {
    return {
      active: true,
      cliPaths: [inkshineCliPath, isCliPath],
      cliOutcomes,
      desktopEntryPath: null,
      desktopEntryOutcome: null,
      iconOutcomes: {},
    };
  }

  const iconRoot = path.join(xdgDataDir, "icons", "hicolor");
  const iconOutcomes: Record<string, ManagedFileOutcome> = {};
  const iconsToCopy: Array<[string, string]> = [
    ["inkshine.svg", path.join(iconRoot, "scalable", "apps", "inkshine.svg")],
    ["inkshine.png", path.join(iconRoot, "512x512", "apps", "inkshine.png")],
  ];
  let desktopAssetsChanged = false;

  for (const [assetName, destPath] of iconsToCopy) {
    const outcome = syncIconFile(path.join(options.assetsDir, assetName), destPath);
    if (outcome) {
      iconOutcomes[destPath] = outcome;
      if (outcome === "written" || outcome === "updated") {
        desktopAssetsChanged = true;
      }
    }
  }

  const applicationsDir = path.join(xdgDataDir, "applications");
  const desktopEntryPath = path.join(applicationsDir, "inkshine.desktop");
  const desktopExecPath = inkshineOutcome !== "skipped-unmanaged" ? inkshineCliPath : runtimePath;
  const desktopContent = renderAppImageDesktopEntry({
    execPath: desktopExecPath,
    tryExecPath: runtimePath,
    appVersion: options.appVersion,
  });
  const desktopEntryOutcome = writeManagedFileIfSafe(
    desktopEntryPath,
    desktopContent,
    DESKTOP_ENTRY_MARKER,
    0o644,
  );
  if (desktopEntryOutcome === "written" || desktopEntryOutcome === "updated") {
    desktopAssetsChanged = true;
  }

  if (desktopAssetsChanged && !isIsolated && options.refreshDesktopCaches !== false) {
    refreshLinuxDesktopCaches(applicationsDir, iconRoot);
  }

  return {
    active: true,
    cliPaths: [inkshineCliPath, isCliPath],
    cliOutcomes,
    desktopEntryPath,
    desktopEntryOutcome,
    iconOutcomes,
  };
}
