package dev.inkshine.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SshReconnectPolicyTest {
  private fun keyMeta(
    id: String = "k-1",
    name: String = "id_ed25519",
    encrypted: Boolean = true,
    biometricEnabled: Boolean = false,
  ): SshKeyMetadata = SshKeyMetadata(
    id = id,
    name = name,
    keyType = "ed25519",
    encrypted = encrypted,
    fingerprint = "SHA256:test",
    createdAt = 1000L,
    biometricEnabled = biometricEnabled,
  )

  @Test
  fun `returns unavailable when target is missing`() {
    val res = SshReconnectPolicy.resolve(
      hasTarget = false,
      keyId = "k-1",
      keyMeta = keyMeta(),
      isKeyUnlocked = true,
      anyUnlockedAgentKeys = true,
      hasStandardBlob = true,
      hasBiometricBlob = true,
      biometricAvailable = true,
    )
    assertFalse(res.available)
    assertNull(res.keyId)
    assertNull(res.keyName)
    assertNull(res.authRequired)
    assertFalse(res.passphraseFallback)
  }

  @Test
  fun `returns none without keyId when agent has unlocked keys and password otherwise`() {
    val withAgent = SshReconnectPolicy.resolve(
      hasTarget = true,
      keyId = "  ",
      keyMeta = null,
      isKeyUnlocked = false,
      anyUnlockedAgentKeys = true,
      hasStandardBlob = false,
      hasBiometricBlob = false,
      biometricAvailable = false,
    )
    assertTrue(withAgent.available)
    assertNull(withAgent.keyId)
    assertEquals("none", withAgent.authRequired)

    val withoutAgent = SshReconnectPolicy.resolve(
      hasTarget = true,
      keyId = null,
      keyMeta = null,
      isKeyUnlocked = false,
      anyUnlockedAgentKeys = false,
      hasStandardBlob = false,
      hasBiometricBlob = false,
      biometricAvailable = false,
    )
    assertTrue(withoutAgent.available)
    assertNull(withoutAgent.keyId)
    assertEquals("password", withoutAgent.authRequired)
  }

  @Test
  fun `returns none when selected key is already unlocked`() {
    val res = SshReconnectPolicy.resolve(
      hasTarget = true,
      keyId = "k-1",
      keyMeta = keyMeta(encrypted = true, biometricEnabled = true),
      isKeyUnlocked = true,
      anyUnlockedAgentKeys = true,
      hasStandardBlob = true,
      hasBiometricBlob = true,
      biometricAvailable = true,
    )
    assertTrue(res.available)
    assertEquals("k-1", res.keyId)
    assertEquals("id_ed25519", res.keyName)
    assertEquals("none", res.authRequired)
    assertFalse(res.passphraseFallback)
  }

  @Test
  fun `returns none when selected key is unencrypted`() {
    val res = SshReconnectPolicy.resolve(
      hasTarget = true,
      keyId = "k-plain",
      keyMeta = keyMeta(id = "k-plain", name = "plain_key", encrypted = false),
      isKeyUnlocked = false,
      anyUnlockedAgentKeys = false,
      hasStandardBlob = true,
      hasBiometricBlob = false,
      biometricAvailable = false,
    )
    assertTrue(res.available)
    assertEquals("k-plain", res.keyId)
    assertEquals("plain_key", res.keyName)
    assertEquals("none", res.authRequired)
  }

  @Test
  fun `returns biometric with passphraseFallback reflecting standard blob`() {
    val withFallback = SshReconnectPolicy.resolve(
      hasTarget = true,
      keyId = "k-bio",
      keyMeta = keyMeta(id = "k-bio", name = "bio_key", encrypted = true, biometricEnabled = true),
      isKeyUnlocked = false,
      anyUnlockedAgentKeys = false,
      hasStandardBlob = true,
      hasBiometricBlob = true,
      biometricAvailable = true,
    )
    assertTrue(withFallback.available)
    assertEquals("k-bio", withFallback.keyId)
    assertEquals("bio_key", withFallback.keyName)
    assertEquals("biometric", withFallback.authRequired)
    assertTrue(withFallback.passphraseFallback)

    val bioOnly = SshReconnectPolicy.resolve(
      hasTarget = true,
      keyId = "k-bio",
      keyMeta = keyMeta(id = "k-bio", name = "bio_only", encrypted = true, biometricEnabled = true),
      isKeyUnlocked = false,
      anyUnlockedAgentKeys = false,
      hasStandardBlob = false,
      hasBiometricBlob = true,
      biometricAvailable = true,
    )
    assertTrue(bioOnly.available)
    assertEquals("biometric", bioOnly.authRequired)
    assertFalse(bioOnly.passphraseFallback)
  }

  @Test
  fun `falls back to passphrase when biometric is unavailable or missing blob`() {
    val bioUnavailable = SshReconnectPolicy.resolve(
      hasTarget = true,
      keyId = "k-1",
      keyMeta = keyMeta(encrypted = true, biometricEnabled = true),
      isKeyUnlocked = false,
      anyUnlockedAgentKeys = false,
      hasStandardBlob = true,
      hasBiometricBlob = true,
      biometricAvailable = false,
    )
    assertEquals("passphrase", bioUnavailable.authRequired)
    assertFalse(bioUnavailable.passphraseFallback)

    val missingBioBlob = SshReconnectPolicy.resolve(
      hasTarget = true,
      keyId = "k-1",
      keyMeta = keyMeta(encrypted = true, biometricEnabled = true),
      isKeyUnlocked = false,
      anyUnlockedAgentKeys = false,
      hasStandardBlob = true,
      hasBiometricBlob = false,
      biometricAvailable = true,
    )
    assertEquals("passphrase", missingBioBlob.authRequired)
    assertFalse(missingBioBlob.passphraseFallback)

    val standardEncrypted = SshReconnectPolicy.resolve(
      hasTarget = true,
      keyId = "k-1",
      keyMeta = keyMeta(encrypted = true, biometricEnabled = false),
      isKeyUnlocked = false,
      anyUnlockedAgentKeys = false,
      hasStandardBlob = true,
      hasBiometricBlob = false,
      biometricAvailable = true,
    )
    assertEquals("passphrase", standardEncrypted.authRequired)
    assertFalse(standardEncrypted.passphraseFallback)
  }

  @Test
  fun `falls back to password when selected key metadata or blobs are missing`() {
    val missingMetaAndBlobs = SshReconnectPolicy.resolve(
      hasTarget = true,
      keyId = "k-gone",
      keyMeta = null,
      isKeyUnlocked = false,
      anyUnlockedAgentKeys = false,
      hasStandardBlob = false,
      hasBiometricBlob = false,
      biometricAvailable = true,
    )
    assertTrue(missingMetaAndBlobs.available)
    assertEquals("k-gone", missingMetaAndBlobs.keyId)
    assertNull(missingMetaAndBlobs.keyName)
    assertEquals("password", missingMetaAndBlobs.authRequired)
    assertFalse(missingMetaAndBlobs.passphraseFallback)
  }
}
