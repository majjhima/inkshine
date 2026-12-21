#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveVersion } from "./resolve-version.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const shellDistDir = path.join(repoRoot, "packages", "shell", "dist");
const shellAssetsDir = path.join(repoRoot, "packages", "shell", "assets");
const uiDistDir = path.join(repoRoot, "packages", "ui", "dist");
const hostServerBundle = path.join(
  repoRoot,
  "packages",
  "host-server",
  "dist",
  "inkshine-host.cjs",
);
const stageDir = path.join(repoRoot, "dist", "desktop-app");
const cliStageDir = path.join(repoRoot, "dist", "desktop-cli");

function shellQuotePosix(value) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function renderRelocatablePosixCliWrapper({ appVersion, relativeAppBin, platformLabel }) {
  const warmJs = [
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

  return [
    "#!/bin/sh",
    "# inkshine-managed-cli-shim",
    "set -eu",
    `APP_VERSION=${shellQuotePosix(appVersion)}`,
    `PLATFORM_LABEL=${shellQuotePosix(platformLabel)}`,
    `WARM_JS=${shellQuotePosix(warmJs)}`,
    "",
    'SELF="$0"',
    'while [ -L "$SELF" ]; do',
    '  LINK_DIR="$(cd -P "$(dirname "$SELF")" && pwd)"',
    '  TARGET="$(readlink "$SELF")"',
    '  case "$TARGET" in',
    '    /*) SELF="$TARGET" ;;',
    '    *) SELF="$LINK_DIR/$TARGET" ;;',
    "  esac",
    "done",
    'SCRIPT_DIR="$(cd -P "$(dirname "$SELF")" && pwd)"',
    `APP_BIN="$(cd -P "$SCRIPT_DIR/../.." && pwd)/${relativeAppBin}"`,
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
    "  printf 'Inkshine v%s\\n' \"$APP_VERSION\"",
    "  printf 'Platform: %s (Installed)\\n' \"$PLATFORM_LABEL\"",
    '  if [ -x "$APP_BIN" ]; then',
    '    RUNTIME_INFO="$(ELECTRON_RUN_AS_NODE=1 "$APP_BIN" -e \'const v=process.versions;if(v&&v.electron){const p=["Electron "+v.electron];if(v.chrome)p.push("Chromium "+v.chrome);if(v.node)p.push("Node "+v.node);console.log(p.join(" \\u00b7 "));}\' 2>/dev/null || true)"',
    '    case "$RUNTIME_INFO" in',
    '      "Electron "*)',
    "        printf 'Runtime: %s\\n' \"$RUNTIME_INFO\"",
    "        ;;",
    "    esac",
    "  fi",
    "  printf 'License: MIT\\n'",
    "  printf 'Copyright: Copyright © 2026 Matthew S. Moore\\n'",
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
  ].join("\n");
}

function renderWindowsCliWrapper(appVersion) {
  const safeVersion = appVersion.replace(/%/g, "%%");
  return `${[
    "@echo off",
    ":: inkshine-managed-cli-shim",
    "setlocal",
    `set "APP_VERSION=${safeVersion}"`,
    'set "APP_BIN=%~dp0..\\Inkshine.exe"',
    'if "%~1"=="-h" goto show_help',
    'if "%~1"=="--help" goto show_help',
    'if "%~1"=="-v" goto show_version',
    'if "%~1"=="--version" goto show_version',
    'if not exist "%APP_BIN%" (',
    '  echo inkshine: executable not found at "%APP_BIN%". 1>&2',
    "  exit /b 127",
    ")",
    'set "ELECTRON_RUN_AS_NODE="',
    'if "%~1"=="" (',
    '  start "" "%APP_BIN%"',
    ") else (",
    '  start "" "%APP_BIN%" -- %*',
    ")",
    "exit /b 0",
    "",
    ":show_help",
    "echo Usage: inkshine [options] [--] [file^|dir ...]",
    "echo        is [options] [--] [file^|dir ...]",
    "echo.",
    "echo Open files or folders in Inkshine (reuses a running instance if any).",
    "echo.",
    "echo Options:",
    "echo   -h, --help     Show this help and exit",
    "echo   -v, --version  Print version and exit",
    "echo   --             Treat all following arguments as paths",
    "exit /b 0",
    "",
    ":show_version",
    "echo Inkshine v%APP_VERSION%",
    "echo Platform: Windows (Installed)",
    'if exist "%APP_BIN%" (',
    '  set "ELECTRON_RUN_AS_NODE=1"',
    "  for /f \"usebackq delims=\" %%R in (`\"\"%APP_BIN%\" -e \"const v=process.versions;if(v&&v.electron){const p=['Electron '+v.electron];if(v.chrome)p.push('Chromium '+v.chrome);if(v.node)p.push('Node '+v.node);console.log(p.join(' - '));}\"\" 2^>nul`) do (",
    '    echo %%R | findstr /b "Electron " >nul && echo Runtime: %%R',
    "  )",
    '  set "ELECTRON_RUN_AS_NODE="',
    ")",
    "echo License: MIT",
    "echo Copyright: Copyright (c) 2026 Matthew S. Moore",
    "exit /b 0",
  ].join("\r\n")}\r\n`;
}

const requiredFiles = [
  path.join(shellDistDir, "main.cjs"),
  path.join(shellDistDir, "preload.cjs"),
  path.join(uiDistDir, "index.html"),
  hostServerBundle,
];

for (const file of requiredFiles) {
  if (!fs.existsSync(file)) {
    console.error(
      `Missing build artifact: ${path.relative(repoRoot, file)}. Run "pnpm build" first.`,
    );
    process.exit(1);
  }
}

const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
const resolvedVersion = resolveVersion({ repoRoot });
const appVersion = resolvedVersion.version;

fs.rmSync(stageDir, { recursive: true, force: true });
fs.rmSync(cliStageDir, { recursive: true, force: true });
fs.mkdirSync(path.join(stageDir, "shell", "dist"), { recursive: true });
fs.mkdirSync(path.join(stageDir, "shell", "assets"), { recursive: true });
fs.mkdirSync(path.join(stageDir, "ui"), { recursive: true });
fs.mkdirSync(path.join(stageDir, "host"), { recursive: true });
fs.mkdirSync(path.join(cliStageDir, "linux"), { recursive: true });
fs.mkdirSync(path.join(cliStageDir, "mac"), { recursive: true });
fs.mkdirSync(path.join(cliStageDir, "win"), { recursive: true });

for (const file of ["main.cjs", "preload.cjs"]) {
  fs.copyFileSync(path.join(shellDistDir, file), path.join(stageDir, "shell", "dist", file));
}

const stagedHostBundle = path.join(stageDir, "host", "inkshine-host.cjs");
fs.copyFileSync(hostServerBundle, stagedHostBundle);
fs.chmodSync(stagedHostBundle, 0o755);

for (const asset of ["inkshine.png", "inkshine.svg", "inkshine.desktop"]) {
  const src = path.join(shellAssetsDir, asset);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(stageDir, "shell", "assets", asset));
  }
}

fs.cpSync(uiDistDir, path.join(stageDir, "ui", "dist"), { recursive: true });

const linuxCliWrapper = path.join(cliStageDir, "linux", "inkshine-cli.sh");
fs.writeFileSync(
  linuxCliWrapper,
  renderRelocatablePosixCliWrapper({
    appVersion,
    relativeAppBin: "inkshine",
    platformLabel: "Linux",
  }),
  { encoding: "utf8", mode: 0o755 },
);
fs.chmodSync(linuxCliWrapper, 0o755);

const macCliWrapper = path.join(cliStageDir, "mac", "inkshine-cli.sh");
fs.writeFileSync(
  macCliWrapper,
  renderRelocatablePosixCliWrapper({
    appVersion,
    relativeAppBin: "MacOS/Inkshine",
    platformLabel: "macOS",
  }),
  { encoding: "utf8", mode: 0o755 },
);
fs.chmodSync(macCliWrapper, 0o755);

const winCliContent = renderWindowsCliWrapper(appVersion);
fs.writeFileSync(path.join(cliStageDir, "win", "inkshine.cmd"), winCliContent, "utf8");
fs.writeFileSync(path.join(cliStageDir, "win", "is.cmd"), winCliContent, "utf8");

const stagedPkg = {
  name: rootPkg.name,
  version: appVersion,
  description: rootPkg.description,
  license: rootPkg.license,
  author: {
    name: "Matthew S. Moore",
    email: "majjhima@makaioshine.com",
  },
  homepage: "https://github.com/majjhima/inkshine",
  main: "shell/dist/main.cjs",
};

fs.writeFileSync(
  path.join(stageDir, "package.json"),
  `${JSON.stringify(stagedPkg, null, 2)}\n`,
  "utf8",
);

console.log(
  `Staged desktop app in ${path.relative(repoRoot, stageDir)} and CLI wrappers in ${path.relative(repoRoot, cliStageDir)} (v${appVersion})`,
);
