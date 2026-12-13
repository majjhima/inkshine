import type { CliOpenMessage } from "./ipc-socket.ts";

/**
 * Parses argv received by Electron's main process (initial launch or `second-instance`).
 * Explicit `--inkshine-targets=` from the CLI launcher always takes precedence.
 * Packaged desktop binaries also accept plain OS file/folder arguments (e.g. Finder / Explorer / .desktop).
 */
export function parseElectronLaunchArgs(
  argv: readonly string[],
  isPackaged: boolean,
  defaultCwd: string,
): CliOpenMessage {
  const cwdArg = argv.find((a) => a.startsWith("--inkshine-cwd="))?.slice(15);
  const targetsArg = argv.find((a) => a.startsWith("--inkshine-targets="))?.slice(19);
  const cwd = cwdArg || defaultCwd;

  if (targetsArg !== undefined) {
    let targets: string[] = [];
    try {
      const parsed = JSON.parse(targetsArg) as unknown;
      if (Array.isArray(parsed)) targets = parsed.map(String);
    } catch {
      targets = [];
    }
    return { type: "open", cwd, targets };
  }

  if (!isPackaged) {
    return { type: "open", cwd, targets: [] };
  }

  const targets: string[] = [];
  let afterDoubleDash = false;
  for (const arg of argv.slice(1)) {
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    // Skip Chromium switches and macOS process serial number args unless escaped with `--`.
    if (!afterDoubleDash && arg.startsWith("-") && arg !== "-") {
      continue;
    }
    if (arg.length > 0) {
      targets.push(arg);
    }
  }
  return { type: "open", cwd, targets };
}
