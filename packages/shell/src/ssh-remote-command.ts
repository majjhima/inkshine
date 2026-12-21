import type { SshRemotePlatform } from "@inkshine/contracts";

export const REMOTE_HOST_DISABLED_MARKER = "INKSHINE_REMOTE_HOST_DISABLED";
export const HOST_NOT_FOUND_MARKER = "INKSHINE_HOST_NOT_FOUND";
export const REMOTE_HOST_DISABLED_EXIT_CODE = 78;

export type LaunchFailureKind = "opt-in-disabled" | "not-found-or-wrong-shell" | "other";

export function sanitizeWorkspaceArg(workspace?: string | null): string | null {
  const trimmed = workspace?.trim() ?? "";
  if (!trimmed) return null;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new Error("Workspace path contains invalid control characters");
    }
  }
  return trimmed;
}

export function posixSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function escapeAuthorizedKeysCommand(command: string): string {
  if (command.includes("\r") || command.includes("\n") || command.includes("\0")) {
    throw new Error("authorized_keys command cannot contain CR, LF, or NUL characters");
  }
  return command.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function buildAuthorizedKeysEntry(
  publicKey: string,
  remotePlatform: "posix" | "windows" = "posix",
): string {
  const cleanKey = publicKey.trim();
  if (!cleanKey || cleanKey.includes("\r") || cleanKey.includes("\n") || cleanKey.includes("\0")) {
    throw new Error("SSH public key must be a single non-empty line");
  }
  const cmd =
    remotePlatform === "windows"
      ? buildWindowsCmdLaunchCommand(null)
      : buildPosixLaunchCommand(null);
  return `restrict,port-forwarding,permitopen="127.0.0.1:*",command="${escapeAuthorizedKeysCommand(cmd)}" ${cleanKey}`;
}

function cmdDoubleQuote(value: string): string {
  if (value.includes('"') || value.includes("%") || value.includes("!")) {
    throw new Error("Workspace path cannot contain quotes or %/! characters on cmd.exe");
  }
  const safe = value.endsWith("\\") ? `${value}\\` : value;
  return `"${safe}"`;
}

function powerShellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function buildPosixLaunchCommand(workspace?: string | null): string {
  const ws = sanitizeWorkspaceArg(workspace);
  const probeScript = `for c in "$HOME/.local/bin/inkshine-host" /usr/local/bin/inkshine-host /usr/bin/inkshine-host /opt/homebrew/bin/inkshine-host "$(command -v inkshine-host 2>/dev/null || true)"; do if [ -n "$c" ] && [ -x "$c" ]; then exec "$c" "$@"; fi; done; echo ${HOST_NOT_FOUND_MARKER} >&2; exit 127`;

  const args = [
    "sh",
    "-c",
    `'${probeScript}'`,
    "inkshine-host",
    "--host",
    "127.0.0.1",
    "--port",
    "0",
    "--token-stdin",
    "--exit-on-stdin-eof",
    "--require-opt-in",
    "--print-ready",
  ];
  if (ws) {
    args.push("--workspace", posixSingleQuote(ws));
  }
  return args.join(" ");
}

export function buildWindowsCmdLaunchCommand(workspace?: string | null): string {
  const ws = sanitizeWorkspaceArg(workspace);
  const baseFlags =
    "--host 127.0.0.1 --port 0 --token-stdin --exit-on-stdin-eof --require-opt-in --print-ready";
  const wsArg = ws ? ` --workspace ${cmdDoubleQuote(ws)}` : "";
  return `if exist "%USERPROFILE%\\.local\\bin\\inkshine-host.cmd" (call "%USERPROFILE%\\.local\\bin\\inkshine-host.cmd" ${baseFlags}${wsArg}) else (echo ${HOST_NOT_FOUND_MARKER} 1>&2 & exit /b 127)`;
}

export function buildWindowsPowerShellLaunchCommand(workspace?: string | null): string {
  const ws = sanitizeWorkspaceArg(workspace);
  const baseFlags =
    "--host 127.0.0.1 --port 0 --token-stdin --exit-on-stdin-eof --require-opt-in --print-ready";
  const wsArg = ws ? ` --workspace ${powerShellSingleQuote(ws)}` : "";
  return `$h = Join-Path $env:USERPROFILE '.local\\bin\\inkshine-host.cmd'; if (Test-Path -LiteralPath $h) { & $h ${baseFlags}${wsArg} } else { [Console]::Error.WriteLine('${HOST_NOT_FOUND_MARKER}'); exit 127 }`;
}

export function buildLaunchCommandCandidates(
  remotePlatform: SshRemotePlatform = "auto",
  workspace?: string | null,
): string[] {
  if (remotePlatform === "posix") {
    return [buildPosixLaunchCommand(workspace)];
  }
  if (remotePlatform === "windows") {
    return [
      buildWindowsCmdLaunchCommand(workspace),
      buildWindowsPowerShellLaunchCommand(workspace),
    ];
  }
  return [
    buildPosixLaunchCommand(workspace),
    buildWindowsCmdLaunchCommand(workspace),
    buildWindowsPowerShellLaunchCommand(workspace),
  ];
}

export function parseReadyPort(line: string): number | null {
  const trimmed = line.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as { port?: unknown };
    if (
      typeof parsed.port === "number" &&
      Number.isInteger(parsed.port) &&
      parsed.port >= 1 &&
      parsed.port <= 65535
    ) {
      return parsed.port;
    }
    return null;
  } catch {
    return null;
  }
}

export function classifyLaunchFailure(exitCode: number, stderr: string): LaunchFailureKind {
  if (exitCode === REMOTE_HOST_DISABLED_EXIT_CODE || stderr.includes(REMOTE_HOST_DISABLED_MARKER)) {
    return "opt-in-disabled";
  }
  if (stderr.includes(HOST_NOT_FOUND_MARKER) || exitCode === 127 || exitCode === 9009) {
    return "not-found-or-wrong-shell";
  }
  return "other";
}
