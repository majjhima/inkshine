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

  @Test
  fun `escapes authorized_keys command and rejects control breaks`() {
    assertEquals(
      """a\\\"b\\c""",
      SshRemoteCommandBuilder.escapeAuthorizedKeysCommand("""a\"b\c"""),
    )

    for (bad in listOf("echo hi\n", "echo hi\r", "echo hi\u0000")) {
      var threw = false
      try {
        SshRemoteCommandBuilder.escapeAuthorizedKeysCommand(bad)
      } catch (_: IllegalArgumentException) {
        threw = true
      }
      assertTrue("Expected IllegalArgumentException for control char in command", threw)
    }
  }

  @Test
  fun `builds restricted authorized_keys entry for posix and windows`() {
    val pubKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAItest inkshine-android"
    val posixEntry = SshRemoteCommandBuilder.buildAuthorizedKeysEntry("  $pubKey\n")
    val expectedPosixCmd = SshRemoteCommandBuilder.escapeAuthorizedKeysCommand(
      SshRemoteCommandBuilder.buildPosixLaunchCommand(null),
    )
    assertEquals(
      "restrict,port-forwarding,permitopen=\"127.0.0.1:*\",command=\"$expectedPosixCmd\" $pubKey",
      posixEntry,
    )
    assertTrue(posixEntry.startsWith("restrict,port-forwarding,permitopen=\"127.0.0.1:*\",command=\""))
    assertTrue(posixEntry.endsWith("\" $pubKey"))
    assertFalse(posixEntry.contains('\n'))
    assertFalse(posixEntry.contains('\r'))
    assertFalse(posixEntry.contains('\u0000'))
    assertFalse(posixEntry.contains("SSH_ORIGINAL_COMMAND"))
    assertFalse(posixEntry.contains("--workspace"))
    assertTrue(posixEntry.contains("--host 127.0.0.1 --port 0 --token-stdin --exit-on-stdin-eof --require-opt-in --print-ready"))
    assertTrue(posixEntry.contains("\\\"\$HOME/.local/bin/inkshine-host\\\""))
    assertTrue(posixEntry.contains("\\\"\$(command -v inkshine-host 2>/dev/null || true)\\\""))

    val windowsEntry = SshRemoteCommandBuilder.buildAuthorizedKeysEntry(pubKey, remotePlatform = "windows")
    val expectedWinCmd = SshRemoteCommandBuilder.escapeAuthorizedKeysCommand(
      SshRemoteCommandBuilder.buildWindowsCmdLaunchCommand(null),
    )
    assertEquals(
      "restrict,port-forwarding,permitopen=\"127.0.0.1:*\",command=\"$expectedWinCmd\" $pubKey",
      windowsEntry,
    )
    assertTrue(windowsEntry.contains("\\\"%USERPROFILE%\\\\.local\\\\bin\\\\inkshine-host.cmd\\\""))
    assertFalse(windowsEntry.contains('\n'))
    assertFalse(windowsEntry.contains('\r'))
    assertFalse(windowsEntry.contains('\u0000'))
    assertFalse(windowsEntry.contains("SSH_ORIGINAL_COMMAND"))
    assertFalse(windowsEntry.contains("--workspace"))
    assertTrue(windowsEntry.endsWith("\" $pubKey"))
  }

  @Test
  fun `rejects blank multiline and nul public keys in authorized_keys entry`() {
    for (badKey in listOf(
      "   ",
      "ssh-ed25519 AAAA\nssh-ed25519 BBBB",
      "ssh-ed25519 AAAA\rfoo",
      "ssh-ed25519 AAAA\u0000",
    )) {
      var threw = false
      try {
        SshRemoteCommandBuilder.buildAuthorizedKeysEntry(badKey)
      } catch (_: IllegalArgumentException) {
        threw = true
      }
      assertTrue("Expected IllegalArgumentException for invalid public key '$badKey'", threw)
    }
  }
}
