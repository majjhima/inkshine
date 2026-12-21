package dev.inkshine.app

import org.json.JSONObject

object SshRemoteCommandBuilder {
  const val REMOTE_HOST_DISABLED_MARKER = "INKSHINE_REMOTE_HOST_DISABLED"
  const val HOST_NOT_FOUND_MARKER = "INKSHINE_HOST_NOT_FOUND"
  const val REMOTE_HOST_DISABLED_EXIT_CODE = 78

  enum class LaunchFailureKind {
    OPT_IN_DISABLED,
    NOT_FOUND_OR_WRONG_SHELL,
    OTHER,
  }

  fun sanitizeWorkspaceArg(workspace: String?): String? {
    val trimmed = workspace?.trim().orEmpty()
    if (trimmed.isEmpty()) return null
    for (ch in trimmed) {
      if (ch.code < 0x20 || ch.code == 0x7f) {
        throw IllegalArgumentException("Workspace path contains invalid control characters")
      }
    }
    return trimmed
  }

  fun posixSingleQuote(value: String): String {
    return "'" + value.replace("'", "'\\''") + "'"
  }

  fun escapeAuthorizedKeysCommand(command: String): String {
    if (command.contains('\r') || command.contains('\n') || command.contains('\u0000')) {
      throw IllegalArgumentException("authorized_keys command cannot contain CR, LF, or NUL characters")
    }
    return command.replace("\\", "\\\\").replace("\"", "\\\"")
  }

  fun buildAuthorizedKeysEntry(publicKey: String, remotePlatform: String = "posix"): String {
    val cleanKey = publicKey.trim()
    if (
      cleanKey.isEmpty() ||
      cleanKey.contains('\r') ||
      cleanKey.contains('\n') ||
      cleanKey.contains('\u0000')
    ) {
      throw IllegalArgumentException("SSH public key must be a single non-empty line")
    }
    val cmd = when (remotePlatform.lowercase()) {
      "windows" -> buildWindowsCmdLaunchCommand(null)
      else -> buildPosixLaunchCommand(null)
    }
    return "restrict,port-forwarding,permitopen=\"127.0.0.1:*\",command=\"${escapeAuthorizedKeysCommand(cmd)}\" $cleanKey"
  }

  fun buildPosixLaunchCommand(workspace: String?): String {
    val ws = sanitizeWorkspaceArg(workspace)
    // Keep the sh -c probe body free of single quotes so it runs identically under sh, bash, zsh, dash, and fish.
    val probeScript =
      "for c in " +
        "\"\$HOME/.local/bin/inkshine-host\" " +
        "/usr/local/bin/inkshine-host " +
        "/usr/bin/inkshine-host " +
        "/opt/homebrew/bin/inkshine-host " +
        "\"\$(command -v inkshine-host 2>/dev/null || true)\"; " +
        "do if [ -n \"\$c\" ] && [ -x \"\$c\" ]; then exec \"\$c\" \"\$@\"; fi; done; " +
        "echo $HOST_NOT_FOUND_MARKER >&2; exit 127"

    val baseArgs = mutableListOf(
      "sh",
      "-c",
      "'$probeScript'",
      "inkshine-host",
      "--host",
      "127.0.0.1",
      "--port",
      "0",
      "--token-stdin",
      "--exit-on-stdin-eof",
      "--require-opt-in",
      "--print-ready",
    )
    if (ws != null) {
      baseArgs.add("--workspace")
      baseArgs.add(posixSingleQuote(ws))
    }
    return baseArgs.joinToString(" ")
  }

  fun buildWindowsCmdLaunchCommand(workspace: String?): String {
    val ws = sanitizeWorkspaceArg(workspace)
    val baseFlags = "--host 127.0.0.1 --port 0 --token-stdin --exit-on-stdin-eof --require-opt-in --print-ready"
    val wsArg = if (ws != null) " --workspace ${cmdDoubleQuote(ws)}" else ""
    return "if exist \"%USERPROFILE%\\.local\\bin\\inkshine-host.cmd\" (" +
      "call \"%USERPROFILE%\\.local\\bin\\inkshine-host.cmd\" $baseFlags$wsArg" +
      ") else (echo $HOST_NOT_FOUND_MARKER 1>&2 & exit /b 127)"
  }

  fun buildWindowsPowerShellLaunchCommand(workspace: String?): String {
    val ws = sanitizeWorkspaceArg(workspace)
    val baseFlags = "--host 127.0.0.1 --port 0 --token-stdin --exit-on-stdin-eof --require-opt-in --print-ready"
    val wsArg = if (ws != null) " --workspace ${powerShellSingleQuote(ws)}" else ""
    return "\$h = Join-Path \$env:USERPROFILE '.local\\bin\\inkshine-host.cmd'; " +
      "if (Test-Path -LiteralPath \$h) { & \$h $baseFlags$wsArg } " +
      "else { [Console]::Error.WriteLine('$HOST_NOT_FOUND_MARKER'); exit 127 }"
  }

  fun parseReadyPort(line: String): Int? {
    val trimmed = line.trim()
    val start = trimmed.indexOf('{')
    val end = trimmed.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    return try {
      val obj = JSONObject(trimmed.substring(start, end + 1))
      val port = obj.optInt("port", -1)
      if (port in 1..65535) port else null
    } catch (_: Exception) {
      null
    }
  }

  fun classifyLaunchFailure(exitCode: Int, stderr: String): LaunchFailureKind {
    if (exitCode == REMOTE_HOST_DISABLED_EXIT_CODE || stderr.contains(REMOTE_HOST_DISABLED_MARKER)) {
      return LaunchFailureKind.OPT_IN_DISABLED
    }
    if (stderr.contains(HOST_NOT_FOUND_MARKER) || exitCode == 127 || exitCode == 9009) {
      return LaunchFailureKind.NOT_FOUND_OR_WRONG_SHELL
    }
    return LaunchFailureKind.OTHER
  }

  private fun cmdDoubleQuote(value: String): String {
    if (value.contains('"') || value.contains('%') || value.contains('!')) {
      throw IllegalArgumentException("Workspace path cannot contain quotes or %/! characters on cmd.exe")
    }
    val safe = if (value.endsWith("\\")) "$value\\" else value
    return "\"$safe\""
  }

  private fun powerShellSingleQuote(value: String): String {
    return "'" + value.replace("'", "''") + "'"
  }
}
