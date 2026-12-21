package dev.inkshine.app

import com.jcraft.jsch.Identity
import com.jcraft.jsch.IdentityRepository
import com.jcraft.jsch.JSch
import com.jcraft.jsch.KeyPair
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets

class SshKeyAgentTest {
  @Before
  fun setUp() {
    SshCryptoProvider.ensureRegistered()
  }

  private fun generateOpenSshKey(type: Int, passphrase: String? = null, size: Int? = null): Pair<ByteArray, ByteArray> {
    val jsch = JSch()
    val pair = if (size != null) KeyPair.genKeyPair(jsch, type, size) else KeyPair.genKeyPair(jsch, type)
    try {
      val pubBlob = pair.publicKeyBlob.copyOf()
      val out = ByteArrayOutputStream()
      val passBytes = passphrase?.toByteArray(StandardCharsets.UTF_8)
      try {
        pair.writeOpenSSHv1PrivateKey(out, passBytes)
      } finally {
        passBytes?.fill(0)
      }
      return out.toByteArray() to pubBlob
    } finally {
      pair.dispose()
    }
  }

  @Test
  fun `unlocks encrypted ed25519 and rsa keys and rejects missing or wrong passphrase`() {
    val agent = SshKeyAgent(clockMs = { 1_000L })
    val (edKey, edPub) = generateOpenSshKey(KeyPair.ED25519, "ed-secret")
    val (rsaKey, rsaPub) = generateOpenSshKey(KeyPair.RSA, "rsa-secret", size = 2048)
    val payload = "inkshine-ssh-agent-sign-test".toByteArray(StandardCharsets.UTF_8)

    try {
      assertFalse(agent.unlock("ed-1", "id_ed25519", edKey, null))
      assertFalse(agent.unlock("ed-1", "id_ed25519", edKey, ByteArray(0)))
      assertFalse(agent.unlock("ed-1", "id_ed25519", edKey, "wrong".toByteArray(StandardCharsets.UTF_8)))
      assertFalse(agent.isUnlocked("ed-1"))

      assertTrue(agent.unlock("ed-1", "id_ed25519", edKey, "ed-secret".toByteArray(StandardCharsets.UTF_8)))
      assertTrue(agent.isUnlocked("ed-1"))
      val edId = agent.getIdentity("ed-1")
      assertNotNull(edId)
      assertFalse(edId!!.isEncrypted)
      assertTrue(edId.decrypt())
      assertArrayEquals(edPub, edId.publicKeyBlob)
      assertEquals("ssh-ed25519", edId.algName)
      assertNotNull(edId.getSignature(payload))
      assertNotNull(edId.getSignature(payload, "ssh-ed25519"))

      assertFalse(agent.unlock("rsa-1", "id_rsa", rsaKey, "wrong".toByteArray(StandardCharsets.UTF_8)))
      assertTrue(agent.unlock("rsa-1", "id_rsa", rsaKey, "rsa-secret".toByteArray(StandardCharsets.UTF_8)))
      val rsaId = agent.getIdentity("rsa-1")
      assertNotNull(rsaId)
      assertArrayEquals(rsaPub, rsaId!!.publicKeyBlob)
      assertEquals("ssh-rsa", rsaId.algName)
      assertNotNull(rsaId.getSignature(payload))
      assertNotNull(rsaId.getSignature(payload, "rsa-sha2-256"))
    } finally {
      edKey.fill(0)
      rsaKey.fill(0)
    }
  }

  @Test
  fun `identity clear is a no-op so cached key keeps signing across sessions`() {
    val agent = SshKeyAgent(clockMs = { 5_000L })
    val (edKey, _) = generateOpenSshKey(KeyPair.ED25519, "pass123")
    val payload = "session-payload".toByteArray(StandardCharsets.UTF_8)

    try {
      assertTrue(agent.unlock("ed-1", "id_ed25519", edKey, "pass123".toByteArray(StandardCharsets.UTF_8)))
      val id = agent.getIdentity("ed-1")!!
      val sig1 = id.getSignature(payload, "ssh-ed25519")
      assertNotNull(sig1)

      id.clear()
      assertTrue(agent.isUnlocked("ed-1"))
      val sig2 = id.getSignature(payload, "ssh-ed25519")
      assertNotNull(sig2)
      assertArrayEquals(sig1, sig2)

      val idAgain = agent.getIdentity("ed-1")!!
      assertNotNull(idAgain.getSignature(payload))
    } finally {
      edKey.fill(0)
    }
  }

  @Test
  fun `enforces deterministic ttl expiry unlimited ttl shortening clamp and range clamp`() {
    var now = 10_000L
    val agent = SshKeyAgent(clockMs = { now }, initialTtlMinutes = 15)
    val (edKey, _) = generateOpenSshKey(KeyPair.ED25519, "pw")
    val payload = "ttl-test".toByteArray(StandardCharsets.UTF_8)

    try {
      assertTrue(agent.unlock("ed-1", "id_ed25519", edKey, "pw".toByteArray(StandardCharsets.UTF_8)))
      val expectedExpiry = now + 15L * 60_000L
      assertEquals(expectedExpiry, agent.unlockedUntil("ed-1"))
      val view = agent.getIdentity("ed-1")!!

      now = expectedExpiry - 1L
      assertTrue(agent.isUnlocked("ed-1"))
      assertNotNull(view.getSignature(payload))

      now = expectedExpiry
      assertFalse(agent.isUnlocked("ed-1"))
      assertNull(agent.unlockedUntil("ed-1"))
      assertNull(view.getSignature(payload))
      assertEquals("", view.algName)
      assertEquals(emptyList<String>(), agent.unlockedKeyIds())

      // Out-of-range TTL clamping
      agent.setConfig(ttlMinutes = -10)
      assertEquals(0, agent.getTtlMinutes())
      agent.setConfig(ttlMinutes = 5000)
      assertEquals(1440, agent.getTtlMinutes())

      // Unlimited TTL (0) never expires until shortened
      agent.setConfig(ttlMinutes = 0)
      assertTrue(agent.unlock("ed-inf", "inf", edKey, "pw".toByteArray(StandardCharsets.UTF_8)))
      assertEquals(Long.MAX_VALUE, agent.unlockedUntil("ed-inf"))
      now += 365L * 24L * 60L * 60_000L
      assertTrue(agent.isUnlocked("ed-inf"))

      // Shortening TTL clamps existing Long.MAX_VALUE and longer entries
      assertTrue(agent.unlock("ed-long", "long", edKey, "pw".toByteArray(StandardCharsets.UTF_8)))
      agent.setConfig(ttlMinutes = 60)
      assertTrue(agent.unlock("ed-60", "sixty", edKey, "pw".toByteArray(StandardCharsets.UTF_8)))
      val sixtyExpiry = now + 60L * 60_000L
      assertEquals(sixtyExpiry, agent.unlockedUntil("ed-60"))

      now += 1_000L
      agent.setConfig(ttlMinutes = 5)
      val clampedExpiry = now + 5L * 60_000L
      assertEquals(clampedExpiry, agent.unlockedUntil("ed-inf"))
      assertEquals(clampedExpiry, agent.unlockedUntil("ed-long"))
      assertEquals(clampedExpiry, agent.unlockedUntil("ed-60"))

      now = clampedExpiry
      assertEquals(3, agent.purgeExpired())
      assertTrue(agent.unlockedKeyIds().isEmpty())
    } finally {
      edKey.fill(0)
    }
  }

  @Test
  fun `lockKey lockAll onScreenOff and statusJson enforce expected lifecycle`() {
    val agent = SshKeyAgent(clockMs = { 100_000L }, initialTtlMinutes = 30, initialLockOnScreenOff = false)
    val (k1, _) = generateOpenSshKey(KeyPair.ED25519, "pw1")
    val (k2, _) = generateOpenSshKey(KeyPair.ED25519, "pw2")
    val payload = "lock-test".toByteArray(StandardCharsets.UTF_8)

    try {
      assertTrue(agent.unlock("k1", "key-one", k1, "pw1".toByteArray(StandardCharsets.UTF_8)))
      assertTrue(agent.unlock("k2", "key-two", k2, "pw2".toByteArray(StandardCharsets.UTF_8)))
      val id1 = agent.getIdentity("k1")!!
      val id2 = agent.getIdentity("k2")!!

      assertTrue(agent.lockKey("k1"))
      assertFalse(agent.lockKey("k1"))
      assertFalse(agent.isUnlocked("k1"))
      assertNull(id1.getSignature(payload))
      assertTrue(agent.isUnlocked("k2"))
      assertNotNull(id2.getSignature(payload))

      // Screen off is a no-op when lockOnScreenOff == false
      assertEquals(0, agent.onScreenOff())
      assertTrue(agent.isUnlocked("k2"))

      val status = agent.statusJson(biometricAvailable = true)
      assertEquals(1, status.getJSONArray("unlockedKeyIds").length())
      assertEquals("k2", status.getJSONArray("unlockedKeyIds").getString(0))
      assertEquals(30, status.getInt("ttlMinutes"))
      assertFalse(status.getBoolean("lockOnScreenOff"))
      assertTrue(status.getBoolean("biometricAvailable"))

      // Screen off clears all keys when enabled
      agent.setConfig(lockOnScreenOff = true)
      assertEquals(1, agent.onScreenOff())
      assertFalse(agent.isUnlocked("k2"))
      assertNull(id2.getSignature(payload))

      // lockAll invalidates multiple unlocked keys
      assertTrue(agent.unlock("k1", "key-one", k1, "pw1".toByteArray(StandardCharsets.UTF_8)))
      assertTrue(agent.unlock("k2", "key-two", k2, "pw2".toByteArray(StandardCharsets.UTF_8)))
      assertEquals(2, agent.lockAll())
      assertTrue(agent.unlockedKeyIds().isEmpty())
    } finally {
      k1.fill(0)
      k2.fill(0)
    }
  }

  @Test
  fun `asIdentityRepository orders extra then preferred then remaining and ignores mutations`() {
    val agent = SshKeyAgent(clockMs = { 200_000L })
    val (k1, _) = generateOpenSshKey(KeyPair.ED25519)
    val (k2, _) = generateOpenSshKey(KeyPair.ED25519)
    val (k3, _) = generateOpenSshKey(KeyPair.ED25519)

    try {
      assertTrue(agent.unlock("k1", "first", k1, null))
      assertTrue(agent.unlock("k2", "second", k2, null))
      assertTrue(agent.unlock("k3", "third", k3, null))

      val extra = object : Identity {
        override fun setPassphrase(passphrase: ByteArray?): Boolean = true
        override fun getPublicKeyBlob(): ByteArray = ByteArray(0)
        override fun getSignature(data: ByteArray?): ByteArray = ByteArray(0)
        override fun getAlgName(): String = "ssh-ed25519"
        override fun getName(): String = "extra-one"
        override fun isEncrypted(): Boolean = false
        override fun clear() {}
      }

      val repo = agent.asIdentityRepository(preferredKeyId = "k3", extraIdentities = listOf(extra))
      assertEquals(SshKeyAgent.AGENT_NAME, repo.name)
      assertEquals(IdentityRepository.RUNNING, repo.status)
      assertEquals(listOf("extra-one", "third", "first", "second"), repo.identities.map { it.name })

      assertFalse(repo.add(ByteArray(0)))
      assertFalse(repo.remove(ByteArray(0)))
      repo.removeAll()
      assertEquals(listOf("k1", "k2", "k3"), agent.unlockedKeyIds())
    } finally {
      k1.fill(0)
      k2.fill(0)
      k3.fill(0)
    }
  }

  @Test
  fun `exportUnlockedOpenSshPrivateKey exports usable unencrypted ed25519 and rsa keys`() {
    var now = 300_000L
    val agent = SshKeyAgent(clockMs = { now }, initialTtlMinutes = 5)
    val (edEnc, edPub) = generateOpenSshKey(KeyPair.ED25519, "ed-pw")
    val (rsaEnc, rsaPub) = generateOpenSshKey(KeyPair.RSA, "rsa-pw", size = 2048)
    val payload = "export-check".toByteArray(StandardCharsets.UTF_8)

    try {
      assertNull(agent.exportUnlockedOpenSshPrivateKey("missing"))
      assertTrue(agent.unlock("ed-1", "id_ed25519", edEnc, "ed-pw".toByteArray(StandardCharsets.UTF_8)))
      assertTrue(agent.unlock("rsa-1", "id_rsa", rsaEnc, "rsa-pw".toByteArray(StandardCharsets.UTF_8)))

      val edExported = agent.exportUnlockedOpenSshPrivateKey("ed-1")
      assertNotNull(edExported)
      try {
        val reloadedEd = KeyPair.load(JSch(), edExported, null)
        try {
          assertFalse(reloadedEd.isEncrypted)
          assertArrayEquals(edPub, reloadedEd.publicKeyBlob)
          assertNotNull(reloadedEd.getSignature(payload, "ssh-ed25519"))
        } finally {
          reloadedEd.dispose()
        }
      } finally {
        edExported?.fill(0)
      }

      val rsaExported = agent.exportUnlockedOpenSshPrivateKey("rsa-1")
      assertNotNull(rsaExported)
      try {
        val reloadedRsa = KeyPair.load(JSch(), rsaExported, null)
        try {
          assertFalse(reloadedRsa.isEncrypted)
          assertArrayEquals(rsaPub, reloadedRsa.publicKeyBlob)
          assertNotNull(reloadedRsa.getSignature(payload, "rsa-sha2-256"))
        } finally {
          reloadedRsa.dispose()
        }
      } finally {
        rsaExported?.fill(0)
      }

      assertTrue(agent.lockKey("ed-1"))
      assertNull(agent.exportUnlockedOpenSshPrivateKey("ed-1"))

      now += 5L * 60_000L
      assertNull(agent.exportUnlockedOpenSshPrivateKey("rsa-1"))
    } finally {
      edEnc.fill(0)
      rsaEnc.fill(0)
    }
  }
}
