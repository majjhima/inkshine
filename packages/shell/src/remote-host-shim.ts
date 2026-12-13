import * as fs from "node:fs";
import * as path from "node:path";
import type { AppDirectories } from "@inkshine/workspace-fs";

export const SHIM_MARKER_POSIX = "# inkshine-managed-host-shim";
export const SHIM_MARKER_WIN = ":: inkshine-managed-host-shim";

export interface SyncRemoteHostShimOptions {
  readonly enabled: boolean;
  readonly dirs: AppDirectories;
  readonly bundledHostScriptPath: string | null;
  readonly execPath?: string;
  readonly platform?: NodeJS.Platform;
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface SyncRemoteHostShimResult {
  readonly shimPath: string;
  readonly scriptPath: string;
  readonly installed: boolean;
}

export function shellQuotePosix(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function resolveBundledHostScriptPath(shellDistDir: string): string | null {
  const candidates: string[] = [];
  if (shellDistDir.includes("app.asar")) {
    const unpackedShellDist = shellDistDir.replace(/app\.asar(?=[\\/]|$)/, "app.asar.unpacked");
    candidates.push(path.resolve(unpackedShellDist, "..", "..", "host", "inkshine-host.cjs"));
  }
  candidates.push(
    path.resolve(shellDistDir, "..", "..", "host", "inkshine-host.cjs"),
    path.resolve(shellDistDir, "..", "..", "host-server", "dist", "inkshine-host.cjs"),
  );
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function resolvePersistentHostScriptPath(dirs: AppDirectories): string {
  return path.join(dirs.data, "host", "inkshine-host.cjs");
}

export function resolveRemoteHostShimPath(options: {
  readonly platform: NodeJS.Platform;
  readonly homeDir: string;
  readonly dirs: AppDirectories;
  readonly env: NodeJS.ProcessEnv;
}): string {
  const fileName = options.platform === "win32" ? "inkshine-host.cmd" : "inkshine-host";
  const explicitDir = options.env.INKSHINE_SHIM_DIR?.trim();
  if (explicitDir) {
    return path.join(path.resolve(explicitDir), fileName);
  }
  if (options.env.INKSHINE_CONFIG_DIR || options.env.INKSHINE_DATA_DIR) {
    // Isolate test shims inside the temporary XDG data directory so live ~/.local/bin is untouched.
    return path.join(options.dirs.data, "bin", fileName);
  }
  return path.join(options.homeDir, ".local", "bin", fileName);
}

export function resolvePreferredDesktopRuntime(options: {
  readonly platform: NodeJS.Platform;
  readonly execPath: string;
  readonly env: NodeJS.ProcessEnv;
}): {
  readonly runtimePath: string;
  readonly isAppImage: boolean;
  readonly isWindowsPortable: boolean;
} {
  if (options.platform === "linux" && options.env.APPIMAGE?.trim()) {
    return {
      runtimePath: options.env.APPIMAGE.trim(),
      isAppImage: true,
      isWindowsPortable: false,
    };
  }
  if (options.platform === "win32" && options.env.PORTABLE_EXECUTABLE_FILE?.trim()) {
    return {
      runtimePath: options.env.PORTABLE_EXECUTABLE_FILE.trim(),
      isAppImage: false,
      isWindowsPortable: true,
    };
  }
  return {
    runtimePath: options.execPath,
    isAppImage: false,
    isWindowsPortable: false,
  };
}

export function renderPosixHostShim(options: {
  readonly scriptPath: string;
  readonly runtimePath: string;
  readonly isAppImage: boolean;
}): string {
  const qScript = shellQuotePosix(options.scriptPath);
  const qRuntime = shellQuotePosix(options.runtimePath);

  if (options.isAppImage) {
    return [
      "#!/bin/sh",
      SHIM_MARKER_POSIX,
      `SCRIPT=${qScript}`,
      `APPIMAGE_BIN=${qRuntime}`,
      'if command -v node >/dev/null 2>&1 && node -e "process.exit(parseInt(process.versions.node,10)>=18?0:1)" >/dev/null 2>&1; then',
      '  exec node "$SCRIPT" "$@"',
      "fi",
      'if [ -r "$APPIMAGE_BIN" ] && [ -x "$APPIMAGE_BIN" ]; then',
      "  if [ ! -e /dev/fuse ] || [ ! -r /dev/fuse ] || [ ! -w /dev/fuse ]; then",
      "    export APPIMAGE_EXTRACT_AND_RUN=1",
      "  fi",
      '  if ELECTRON_RUN_AS_NODE=1 "$APPIMAGE_BIN" -e "process.exit(0)" >/dev/null 2>&1; then',
      '    exec env ELECTRON_RUN_AS_NODE=1 "$APPIMAGE_BIN" "$SCRIPT" "$@"',
      "  fi",
      "fi",
      'echo "Inkshine host requires Node.js (>=18) or an executable AppImage/installed Inkshine binary." >&2',
      "exit 127",
      "",
    ].join("\n");
  }

  return [
    "#!/bin/sh",
    SHIM_MARKER_POSIX,
    `SCRIPT=${qScript}`,
    `RUNTIME_BIN=${qRuntime}`,
    'if [ -x "$RUNTIME_BIN" ]; then',
    '  exec env ELECTRON_RUN_AS_NODE=1 "$RUNTIME_BIN" "$SCRIPT" "$@"',
    "fi",
    "if command -v node >/dev/null 2>&1; then",
    '  exec node "$SCRIPT" "$@"',
    "fi",
    'echo "Inkshine desktop runtime and Node.js were not found. Re-open Inkshine Desktop to refresh remote host." >&2',
    "exit 127",
    "",
  ].join("\n");
}

function escapeBatchVarValue(value: string): string {
  // Inside `set "VAR=value"`, `%` must be doubled to `%%` to stop env expansion.
  return value.replace(/%/g, "%%");
}

export function renderWindowsHostShim(options: {
  readonly scriptPath: string;
  readonly runtimePath: string;
  readonly isPortable: boolean;
}): string {
  const safeScript = escapeBatchVarValue(options.scriptPath);
  const safeRuntime = escapeBatchVarValue(options.runtimePath);

  const lines = [
    "@echo off",
    SHIM_MARKER_WIN,
    "setlocal",
    `set "INKSHINE_HOST_SCRIPT=${safeScript}"`,
    `set "INKSHINE_RUNTIME=${safeRuntime}"`,
  ];

  if (options.isPortable) {
    lines.push(
      "where node >nul 2>nul",
      "if %ERRORLEVEL% equ 0 (",
      '  node "%INKSHINE_HOST_SCRIPT%" %*',
      "  exit /b %ERRORLEVEL%",
      ")",
      'if exist "%INKSHINE_RUNTIME%" (',
      '  set "ELECTRON_RUN_AS_NODE=1"',
      '  "%INKSHINE_RUNTIME%" "%INKSHINE_HOST_SCRIPT%" %*',
      "  exit /b %ERRORLEVEL%",
      ")",
    );
  } else {
    lines.push(
      'if exist "%INKSHINE_RUNTIME%" (',
      '  set "ELECTRON_RUN_AS_NODE=1"',
      '  "%INKSHINE_RUNTIME%" "%INKSHINE_HOST_SCRIPT%" %*',
      "  exit /b %ERRORLEVEL%",
      ")",
      "where node >nul 2>nul",
      "if %ERRORLEVEL% equ 0 (",
      '  node "%INKSHINE_HOST_SCRIPT%" %*',
      "  exit /b %ERRORLEVEL%",
      ")",
    );
  }

  lines.push(
    "echo Inkshine desktop runtime and Node.js were not found. Open Inkshine Desktop to refresh remote host. 1>&2",
    "exit /b 127",
  );
  return `${lines.join("\r\n")}\r\n`;
}

function writeFileAtomicSync(targetPath: string, data: Buffer | string, mode?: number): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpPath, data, typeof mode === "number" ? { mode } : undefined);
  if (typeof mode === "number") {
    fs.chmodSync(tmpPath, mode);
  }
  fs.renameSync(tmpPath, targetPath);
}

export function syncRemoteHostShim(options: SyncRemoteHostShimOptions): SyncRemoteHostShimResult {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? env.HOME ?? env.USERPROFILE ?? "";
  const execPath = options.execPath ?? process.execPath;

  const scriptPath = resolvePersistentHostScriptPath(options.dirs);
  const shimPath = resolveRemoteHostShimPath({
    platform,
    homeDir,
    dirs: options.dirs,
    env,
  });

  if (!options.enabled) {
    if (fs.existsSync(shimPath)) {
      const existing = fs.readFileSync(shimPath, "utf8");
      const marker = platform === "win32" ? SHIM_MARKER_WIN : SHIM_MARKER_POSIX;
      if (existing.includes(marker)) {
        fs.rmSync(shimPath, { force: true });
      }
    }
    return { shimPath, scriptPath, installed: false };
  }

  if (options.bundledHostScriptPath && fs.existsSync(options.bundledHostScriptPath)) {
    const content = fs.readFileSync(options.bundledHostScriptPath);
    writeFileAtomicSync(scriptPath, content, platform === "win32" ? undefined : 0o755);
  } else if (!fs.existsSync(scriptPath)) {
    throw new Error("Bundled inkshine-host.cjs script was not found");
  }

  const runtime = resolvePreferredDesktopRuntime({ platform, execPath, env });
  const shimContent =
    platform === "win32"
      ? renderWindowsHostShim({
          scriptPath,
          runtimePath: runtime.runtimePath,
          isPortable: runtime.isWindowsPortable,
        })
      : renderPosixHostShim({
          scriptPath,
          runtimePath: runtime.runtimePath,
          isAppImage: runtime.isAppImage,
        });

  writeFileAtomicSync(shimPath, shimContent, platform === "win32" ? undefined : 0o755);
  return { shimPath, scriptPath, installed: true };
}
