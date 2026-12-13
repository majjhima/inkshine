package dev.inkshine.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SshConfigParserTest {
  @Test
  fun `parses ssh config with aliases wildcard defaults equals syntax comments and proxyjump`() {
    val config = """
      # Global defaults
      User defaultuser
      Port 2222

      Host devbox prodbox
        HostName 10.0.0.42 # inline comment
        User="alice"
        Port = 2200
        IdentityFile ~/.ssh/id_ed25519
        ProxyJump bastion.internal:2222

      Host win-desktop
        HostName windows.local
        User = bob
        ProxyJump none

      Host *.internal
        User ops

      Host *
        IdentityFile ~/.ssh/id_fallback
    """.trimIndent()

    val entries = SshConfigParser.parseConfig(config)
    assertEquals(3, entries.size)

    val devbox = entries[0]
    assertEquals("devbox", devbox.name)
    assertEquals("10.0.0.42", devbox.hostName)
    assertEquals("alice", devbox.user)
    assertEquals(2200, devbox.port)
    assertEquals("~/.ssh/id_ed25519", devbox.identityFile)
    assertEquals("bastion.internal:2222", devbox.proxyJump)

    val prodbox = entries[1]
    assertEquals("prodbox", prodbox.name)
    assertEquals("10.0.0.42", prodbox.hostName)

    val winDesktop = entries[2]
    assertEquals("win-desktop", winDesktop.name)
    assertEquals("windows.local", winDesktop.hostName)
    assertEquals("bob", winDesktop.user)
    assertEquals(2222, winDesktop.port)
    assertEquals("~/.ssh/id_fallback", winDesktop.identityFile)
    assertNull(winDesktop.proxyJump)
  }

  @Test
  fun `parses ssh targets with user port ipv6 and uri prefix`() {
    val basic = SshConfigParser.parseSshTarget("alice@example.com:2222")
    assertEquals("example.com", basic.host)
    assertEquals(2222, basic.port)
    assertEquals("alice", basic.username)

    val uri = SshConfigParser.parseSshTarget("ssh://bob@192.168.1.10/")
    assertEquals("192.168.1.10", uri.host)
    assertEquals(22, uri.port)
    assertEquals("bob", uri.username)

    val ipv6 = SshConfigParser.parseSshTarget("ops@[2001:db8::1]:2022")
    assertEquals("2001:db8::1", ipv6.host)
    assertEquals(2022, ipv6.port)
    assertEquals("ops", ipv6.username)

    val bare = SshConfigParser.parseSshTarget("my-macbook", defaultUser = "matt", defaultPort = 22)
    assertEquals("my-macbook", bare.host)
    assertEquals(22, bare.port)
    assertEquals("matt", bare.username)
  }
}
