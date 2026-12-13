package dev.inkshine.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SshRemoteCommandBuilderTest {
  @Test
  fun `builds shell-safe posix launch command with workspace escaping`() {
    val cmd = SshRemoteCommandBuilder.buildPosixLaunchCommand("/home/alice/my 'notes' \$dir")
    assertTrue(cmd.startsWith("sh -c '"))
    assertTrue(cmd.contains("--token-stdin --exit-on-stdin-eof --require-opt-in --print-ready"))
    assertTrue(cmd.contains("--workspace '/home/alice/my '\\''notes'\\'' \$dir'"))

    // Outer probe body before workspace arg must not contain embedded single quotes (safe in fish/sh/zsh/bash)
    val probeQuoteStart = cmd.indexOf("sh -c '") + "sh -c '".length
    val probeQuoteEnd = cmd.indexOf("' inkshine-host", probeQuoteStart)
    val probeBody = cmd.substring(probeQuoteStart, probeQuoteEnd)
    assertFalse(probeBody.contains('\''))
  }

  @Test
  fun `builds windows cmd and powershell launch commands`() {
    val cmd = SshRemoteCommandBuilder.buildWindowsCmdLaunchCommand("C:\\Users\\Alice\\My Notes")
    assertTrue(cmd.contains("\"%USERPROFILE%\\.local\\bin\\inkshine-host.cmd\""))
    assertTrue(cmd.contains("--require-opt-in"))
    assertTrue(cmd.contains("--workspace \"C:\\Users\\Alice\\My Notes\""))

    val ps = SshRemoteCommandBuilder.buildWindowsPowerShellLaunchCommand("C:\\Users\\O'Brien\\Notes")
    assertTrue(ps.contains("Join-Path \$env:USERPROFILE '.local\\bin\\inkshine-host.cmd'"))
    assertTrue(ps.contains("--workspace 'C:\\Users\\O''Brien\\Notes'"))
  }

  @Test(expected = IllegalArgumentException::class)
  fun `rejects control characters in workspace argument`() {
    SshRemoteCommandBuilder.buildPosixLaunchCommand("/tmp/bad\nrm -rf /")
  }

  @Test
  fun `parses ready port JSON and classifies exit failures`() {
    assertEquals(48731, SshRemoteCommandBuilder.parseReadyPort("""{"url":"http://127.0.0.1:48731","port":48731,"pid":123}"""))
    assertNull(SshRemoteCommandBuilder.parseReadyPort("not json"))
    assertNull(SshRemoteCommandBuilder.parseReadyPort("""{"port":0}"""))

    assertEquals(
      SshRemoteCommandBuilder.LaunchFailureKind.OPT_IN_DISABLED,
      SshRemoteCommandBuilder.classifyLaunchFailure(78, ""),
    )
    assertEquals(
      SshRemoteCommandBuilder.LaunchFailureKind.OPT_IN_DISABLED,
      SshRemoteCommandBuilder.classifyLaunchFailure(1, "INKSHINE_REMOTE_HOST_DISABLED: off"),
    )
    assertEquals(
      SshRemoteCommandBuilder.LaunchFailureKind.NOT_FOUND_OR_WRONG_SHELL,
      SshRemoteCommandBuilder.classifyLaunchFailure(127, "INKSHINE_HOST_NOT_FOUND"),
    )
    assertEquals(
      SshRemoteCommandBuilder.LaunchFailureKind.OTHER,
      SshRemoteCommandBuilder.classifyLaunchFailure(2, "Permission denied"),
    )
  }
}
