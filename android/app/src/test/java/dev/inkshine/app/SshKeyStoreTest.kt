package dev.inkshine.app

import com.jcraft.jsch.JSch
import com.jcraft.jsch.KeyPair
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.file.Files

class SshKeyStoreTest {
  private lateinit var tempDir: File

  private class TestXorCipher : KeyByteCipher {
    override fun encrypt(plain: ByteArray): ByteArray =
      ByteArray(plain.size) { i -> (plain[i].toInt() xor 0x5A).toByte() }

    override fun decrypt(ciphertext: ByteArray): ByteArray =
      ByteArray(ciphertext.size) { i -> (ciphertext[i].toInt() xor 0x5A).toByte() }
  }

  private class TestBiometricCipher(
    var available: Boolean = true,
    var throwAuthRequiredOnEncrypt: Boolean = false,
    var throwAuthRequiredOnDecrypt: Boolean = false,
    var throwInvalidatedOnDecrypt: Boolean = false,
  ) : BiometricKeyCipher {
    override fun isAvailable(): Boolean = available

    override fun encrypt(plain: ByteArray): ByteArray {
      if (throwAuthRequiredOnEncrypt) {
        throw BiometricAuthRequiredException("auth required for encrypt")
      }
      return ByteArray(plain.size) { i -> (plain[i].toInt() xor 0xA5).toByte() }
    }

    override fun decrypt(ciphertext: ByteArray): ByteArray {
      if (throwAuthRequiredOnDecrypt) {
        throw BiometricAuthRequiredException("auth required for decrypt")
      }
      if (throwInvalidatedOnDecrypt) {
        throw BiometricKeyInvalidatedException("key invalidated")
      }
      return ByteArray(ciphertext.size) { i -> (ciphertext[i].toInt() xor 0xA5).toByte() }
    }
  }

  @Before
  fun setUp() {
    SshCryptoProvider.ensureRegistered()
    tempDir = Files.createTempDirectory("inkshine-ssh-store-test-").toFile()
  }

  @After
  fun tearDown() {
    tempDir.deleteRecursively()
  }

  @Test
  fun `imports encrypts inspects ed25519 and passphrase-protected rsa keys without exposing raw bytes in metadata`() {
    val store = SshKeyStore(tempDir, TestXorCipher())
    val jsch = JSch()

    val edPair = KeyPair.genKeyPair(jsch, KeyPair.ED25519)
    val edOut = ByteArrayOutputStream()
    edPair.writeOpenSSHv1PrivateKey(edOut, null)
    val edBytes = edOut.toByteArray()
    edPair.dispose()

    val edMeta = store.importPrivateKey("id_ed25519", edBytes)
    assertEquals("ed25519", edMeta.keyType)
    assertEquals("imported", edMeta.origin)
    assertEquals("imported", edMeta.toJson().optString("origin"))
    assertEquals("imported", store.findKey(edMeta.id)?.origin)
    assertFalse(edMeta.encrypted)
    assertFalse(edMeta.biometricEnabled)
    assertTrue(edMeta.fingerprint?.startsWith("SHA256:") == true)
    assertTrue(edMeta.publicKey?.startsWith("ssh-ed25519 ") == true)
    assertTrue(edMeta.publicKey?.endsWith("id_ed25519") == true)
    val edExpectedEntry = SshRemoteCommandBuilder.buildAuthorizedKeysEntry(edMeta.publicKey!!)
    assertEquals(edExpectedEntry, edMeta.authorizedKeysEntry())
    assertEquals(edExpectedEntry, edMeta.toJson().optString("authorizedKeysEntry"))
    assertTrue(
      edExpectedEntry.startsWith("restrict,port-forwarding,permitopen=\"127.0.0.1:*\",command=\""),
    )
    assertTrue(edExpectedEntry.endsWith("\" ${edMeta.publicKey}"))

    // Stored key file is encrypted via cipher and metadata file contains zero private key material
    val encFile = File(tempDir, "ssh/keys/${edMeta.id}.enc")
    assertTrue(encFile.isFile)
    assertFalse(encFile.readText(Charsets.UTF_8).contains("PRIVATE KEY"))
    assertArrayEquals(edBytes, store.loadPrivateKeyBytes(edMeta.id))

    val metaJsonText = File(tempDir, "ssh/keys.json").readText(Charsets.UTF_8)
    assertFalse(metaJsonText.contains("OPENSSH PRIVATE KEY"))

    // Passphrase-protected key sets encrypted=true
    val rsaPair = KeyPair.genKeyPair(jsch, KeyPair.RSA, 2048)
    val rsaOut = ByteArrayOutputStream()
    rsaPair.writeOpenSSHv1PrivateKey(rsaOut, "hunter2".toByteArray(Charsets.UTF_8))
    val rsaBytes = rsaOut.toByteArray()
    rsaPair.dispose()

    val rsaMeta = store.importPrivateKey("id_rsa_work", rsaBytes)
    assertEquals("rsa", rsaMeta.keyType)
    assertEquals("imported", rsaMeta.origin)
    assertTrue(rsaMeta.encrypted)

    // Import ~/.ssh/config auto-matches IdentityFile basename to imported key id
    val profiles = store.importSshConfig(
      """
      Host work-mac
        HostName 100.64.0.10
        User alice
        IdentityFile ~/.ssh/id_ed25519
      """.trimIndent(),
    )
    assertEquals(1, profiles.size)
    assertEquals(edMeta.id, profiles[0].keyId)
    assertEquals("100.64.0.10", profiles[0].host)

    // Deleting a key removes its encrypted blob and unlinks matching profiles
    store.deleteKey(edMeta.id)
    assertFalse(encFile.exists())
    assertEquals(null, store.findProfile(profiles[0].id)?.keyId)
  }

  @Test
  fun `forgetKnownHost removes only the matching host and port`() {
    val store = SshKeyStore(tempDir, TestXorCipher())
    val jsch = JSch()
    val pair1 = KeyPair.genKeyPair(jsch, KeyPair.ED25519)
    val pair2 = KeyPair.genKeyPair(jsch, KeyPair.ED25519)
    val b64One = java.util.Base64.getEncoder().encodeToString(pair1.publicKeyBlob)
    val b64Two = java.util.Base64.getEncoder().encodeToString(pair2.publicKeyBlob)
    pair1.dispose()
    pair2.dispose()

    val kh = store.ensureKnownHostsFile()
    kh.writeText(
      """
      example.com,alias.local ssh-ed25519 $b64One
      [example.com]:2222 ssh-ed25519 $b64Two
      other.internal ssh-ed25519 $b64One
      """.trimIndent() + "\n",
      Charsets.UTF_8,
    )

    val removedCustomPort = store.forgetKnownHost("example.com", 2222)
    assertTrue(removedCustomPort)
    val afterFirst = kh.readText(Charsets.UTF_8)
    assertFalse(afterFirst.contains("[example.com]:2222"))
    assertTrue(afterFirst.contains("example.com,alias.local"))
    assertTrue(afterFirst.contains("other.internal"))

    val removedDefaultPort = store.forgetKnownHost("example.com", 22)
    assertTrue(removedDefaultPort)
    val afterSecond = kh.readText(Charsets.UTF_8)
    assertTrue(afterSecond.contains("alias.local ssh-ed25519"))
    assertFalse(afterSecond.contains("example.com,"))
    assertTrue(afterSecond.contains("other.internal"))
    assertNotNull(SshKeyStore.sha256Fingerprint(byteArrayOf(1, 2, 3, 4)))
  }

  @Test
  fun `rejects traversal keyIds in loadPrivateKeyBytes and deleteKey`() {
    val store = SshKeyStore(tempDir, TestXorCipher())
    val sshDir = File(tempDir, "ssh")
    sshDir.mkdirs()
    val sentinel = File(sshDir, "sentinel.enc")
    sentinel.writeBytes(TestXorCipher().encrypt("top-secret".toByteArray(Charsets.UTF_8)))

    for (badId in listOf("../sentinel", "../../etc/passwd", "a/b", "")) {
      assertNull("Expected null for invalid keyId '$badId'", store.loadPrivateKeyBytes(badId))
      store.deleteKey(badId)
      assertTrue("Sentinel outside keysDir must remain untouched for '$badId'", sentinel.isFile)
    }
  }

  @Test
  fun `generateEd25519Key supports biometric-only passphrase-plus-biometric plain-passphrase and plain modes`() {
    val bioCipher = TestBiometricCipher(available = true)
    val store = SshKeyStore(tempDir, TestXorCipher(), biometricCipher = bioCipher)
    assertTrue(store.isBiometricAvailable())

    // 1. Biometric-only: ONLY .bio written, NO .enc!
    val bioOnly = store.generateEd25519Key("bio-only", passphraseBytes = null, enableBiometric = true)
    assertEquals("ed25519", bioOnly.keyType)
    assertEquals("generated", bioOnly.origin)
    assertEquals("generated", bioOnly.toJson().optString("origin"))
    assertEquals("generated", store.findKey(bioOnly.id)?.origin)
    assertTrue(bioOnly.encrypted)
    assertTrue(bioOnly.biometricEnabled)
    assertTrue(bioOnly.fingerprint?.startsWith("SHA256:") == true)
    assertTrue(bioOnly.publicKey?.startsWith("ssh-ed25519 ") == true)
    assertTrue(bioOnly.publicKey?.endsWith("bio-only") == true)
    assertFalse(store.hasStandardKeyBlob(bioOnly.id))
    assertTrue(store.hasBiometricKeyBlob(bioOnly.id))
    assertNull(store.loadPrivateKeyBytes(bioOnly.id))

    val bioOnlyEncFile = File(tempDir, "ssh/keys/${bioOnly.id}.enc")
    val bioOnlyBioFile = File(tempDir, "ssh/keys/${bioOnly.id}.bio")
    assertFalse(bioOnlyEncFile.exists())
    assertTrue(bioOnlyBioFile.isFile)
    assertFalse(bioOnlyBioFile.readText(Charsets.UTF_8).contains("PRIVATE KEY"))

    val bioOnlyDecrypted = store.loadBiometricPrivateKeyBytes(bioOnly.id)!!
    try {
      val reloaded = KeyPair.load(JSch(), bioOnlyDecrypted, null)
      try {
        assertFalse(reloaded.isEncrypted)
        assertEquals(bioOnly.fingerprint, SshKeyStore.sha256Fingerprint(reloaded.publicKeyBlob))
      } finally {
        reloaded.dispose()
      }
    } finally {
      bioOnlyDecrypted.fill(0)
    }

    // 2. Passphrase + biometric: BOTH .enc (passphrase-encrypted) and .bio (unlocked)
    val bothPass = "both-secret".toByteArray(Charsets.UTF_8)
    val both = store.generateEd25519Key("both-key", passphraseBytes = bothPass, enableBiometric = true)
    assertEquals("generated", both.origin)
    assertTrue(both.encrypted)
    assertTrue(both.biometricEnabled)
    assertTrue(store.hasStandardKeyBlob(both.id))
    assertTrue(store.hasBiometricKeyBlob(both.id))

    val bothEncBytes = store.loadPrivateKeyBytes(both.id)!!
    val bothBioBytes = store.loadBiometricPrivateKeyBytes(both.id)!!
    try {
      val encPair = KeyPair.load(JSch(), bothEncBytes, null)
      val bioPair = KeyPair.load(JSch(), bothBioBytes, null)
      try {
        assertTrue(encPair.isEncrypted)
        assertFalse(bioPair.isEncrypted)
        assertTrue(encPair.decrypt(bothPass))
        assertArrayEquals(encPair.publicKeyBlob, bioPair.publicKeyBlob)
      } finally {
        encPair.dispose()
        bioPair.dispose()
      }
    } finally {
      bothPass.fill(0)
      bothEncBytes.fill(0)
      bothBioBytes.fill(0)
    }

    // 3. Plain passphrase: ONLY .enc, encrypted=true, biometricEnabled=false
    val plainPass = "pass-only".toByteArray(Charsets.UTF_8)
    val passOnly = store.generateEd25519Key("pass-key", passphraseBytes = plainPass, enableBiometric = false)
    assertEquals("generated", passOnly.origin)
    assertTrue(passOnly.encrypted)
    assertFalse(passOnly.biometricEnabled)
    assertTrue(store.hasStandardKeyBlob(passOnly.id))
    assertFalse(store.hasBiometricKeyBlob(passOnly.id))
    val passOnlyBytes = store.loadPrivateKeyBytes(passOnly.id)!!
    try {
      val pair = KeyPair.load(JSch(), passOnlyBytes, null)
      try {
        assertTrue(pair.isEncrypted)
        assertTrue(pair.decrypt(plainPass))
      } finally {
        pair.dispose()
      }
    } finally {
      plainPass.fill(0)
      passOnlyBytes.fill(0)
    }

    // 4. Plain unencrypted: ONLY .enc, encrypted=false, biometricEnabled=false
    val plain = store.generateEd25519Key("plain-key", passphraseBytes = null, enableBiometric = false)
    assertEquals("generated", plain.origin)
    assertFalse(plain.encrypted)
    assertFalse(plain.biometricEnabled)
    assertTrue(store.hasStandardKeyBlob(plain.id))
    assertFalse(store.hasBiometricKeyBlob(plain.id))
    assertTrue(plain.publicKey?.startsWith("ssh-ed25519 ") == true)
  }

  @Test
  fun `generateEd25519Key fails cleanly without orphan files when biometric unavailable or auth required`() {
    val bioCipher = TestBiometricCipher(available = false)
    val store = SshKeyStore(tempDir, TestXorCipher(), biometricCipher = bioCipher)
    val keysDir = File(tempDir, "ssh/keys")

    var unavailableThrew = false
    try {
      store.generateEd25519Key("nope", enableBiometric = true)
    } catch (_: IllegalStateException) {
      unavailableThrew = true
    }
    assertTrue(unavailableThrew)
    assertEquals(0, keysDir.listFiles()?.size ?: 0)
    assertTrue(store.listKeys().isEmpty())

    bioCipher.available = true
    bioCipher.throwAuthRequiredOnEncrypt = true
    var authThrew = false
    try {
      store.generateEd25519Key("needs-auth", passphraseBytes = "pw".toByteArray(Charsets.UTF_8), enableBiometric = true)
    } catch (_: BiometricAuthRequiredException) {
      authThrew = true
    }
    assertTrue(authThrew)
    assertEquals(0, keysDir.listFiles()?.size ?: 0)
    assertTrue(store.listKeys().isEmpty())
  }

  @Test
  fun `enable disable and delete manage biometric blobs and propagate biometric exceptions`() {
    val bioCipher = TestBiometricCipher(available = true)
    val store = SshKeyStore(tempDir, TestXorCipher(), biometricCipher = bioCipher)
    val jsch = JSch()

    val pair = KeyPair.genKeyPair(jsch, KeyPair.ED25519)
    val unlockedOut = ByteArrayOutputStream()
    val encOut = ByteArrayOutputStream()
    val pass = "secret-pass".toByteArray(Charsets.UTF_8)
    pair.writeOpenSSHv1PrivateKey(unlockedOut, null)
    pair.writeOpenSSHv1PrivateKey(encOut, pass)
    pair.dispose()
    val unlockedBytes = unlockedOut.toByteArray()
    val encBytes = encOut.toByteArray()

    try {
      val meta = store.importPrivateKey("id_work", encBytes)
      assertTrue(meta.encrypted)
      assertFalse(meta.biometricEnabled)

      // Auth failure on enable leaves disk and metadata untouched
      bioCipher.throwAuthRequiredOnEncrypt = true
      var enableAuthThrew = false
      try {
        store.enableBiometricUnlock(meta.id, unlockedBytes)
      } catch (_: BiometricAuthRequiredException) {
        enableAuthThrew = true
      }
      assertTrue(enableAuthThrew)
      assertFalse(store.hasBiometricKeyBlob(meta.id))
      assertFalse(store.findKey(meta.id)!!.biometricEnabled)

      // Successful enable writes .bio and keeps .enc intact
      bioCipher.throwAuthRequiredOnEncrypt = false
      val enabled = store.enableBiometricUnlock(meta.id, unlockedBytes)
      assertTrue(enabled.biometricEnabled)
      assertTrue(store.hasStandardKeyBlob(meta.id))
      assertTrue(store.hasBiometricKeyBlob(meta.id))
      assertArrayEquals(unlockedBytes, store.loadBiometricPrivateKeyBytes(meta.id))
      assertArrayEquals(encBytes, store.loadPrivateKeyBytes(meta.id))

      // Decrypt propagates BiometricAuthRequiredException
      bioCipher.throwAuthRequiredOnDecrypt = true
      var decryptAuthThrew = false
      try {
        store.loadBiometricPrivateKeyBytes(meta.id)
      } catch (_: BiometricAuthRequiredException) {
        decryptAuthThrew = true
      }
      assertTrue(decryptAuthThrew)
      bioCipher.throwAuthRequiredOnDecrypt = false

      // Decrypt propagates BiometricKeyInvalidatedException
      bioCipher.throwInvalidatedOnDecrypt = true
      var invalidatedThrew = false
      try {
        store.loadBiometricPrivateKeyBytes(meta.id)
      } catch (_: BiometricKeyInvalidatedException) {
        invalidatedThrew = true
      }
      assertTrue(invalidatedThrew)
      bioCipher.throwInvalidatedOnDecrypt = false

      // Disable deletes .bio while keeping .enc intact
      val disabled = store.disableBiometricUnlock(meta.id)
      assertNotNull(disabled)
      assertFalse(disabled!!.biometricEnabled)
      assertFalse(store.hasBiometricKeyBlob(meta.id))
      assertTrue(store.hasStandardKeyBlob(meta.id))
      assertArrayEquals(encBytes, store.loadPrivateKeyBytes(meta.id))

      // Re-enable then deleteKey removes BOTH .enc and .bio and unlinks profiles
      store.enableBiometricUnlock(meta.id, unlockedBytes)
      val profile = store.saveProfile(
        SshHostProfileRecord(
          id = "",
          name = "work",
          host = "work.local",
          port = 22,
          username = "alice",
          keyId = meta.id,
        ),
      )
      store.deleteKey(meta.id)
      assertFalse(store.hasStandardKeyBlob(meta.id))
      assertFalse(store.hasBiometricKeyBlob(meta.id))
      assertNull(store.findProfile(profile.id)?.keyId)
    } finally {
      pass.fill(0)
      unlockedBytes.fill(0)
      encBytes.fill(0)
    }
  }

  @Test
  fun `rejects traversal keyIds for biometric key files`() {
    val bioCipher = TestBiometricCipher(available = true)
    val store = SshKeyStore(tempDir, TestXorCipher(), biometricCipher = bioCipher)
    val sshDir = File(tempDir, "ssh")
    sshDir.mkdirs()
    val sentinelBio = File(sshDir, "sentinel.bio")
    sentinelBio.writeBytes(bioCipher.encrypt("bio-secret".toByteArray(Charsets.UTF_8)))

    for (badId in listOf("../sentinel", "../../etc/passwd", "a/b", "")) {
      assertFalse(store.hasBiometricKeyBlob(badId))
      assertNull(store.loadBiometricPrivateKeyBytes(badId))
      assertNull(store.disableBiometricUnlock(badId))
      var enableThrew = false
      try {
        store.enableBiometricUnlock(badId, byteArrayOf(1, 2, 3))
      } catch (_: IllegalArgumentException) {
        enableThrew = true
      }
      assertTrue(enableThrew)
      store.deleteKey(badId)
      assertTrue("Sentinel .bio outside keysDir must remain untouched for '$badId'", sentinelBio.isFile)
    }
  }

  @Test
  fun `emits restricted authorizedKeysEntry for generated and legacy keys with publicKey`() {
    val store = SshKeyStore(tempDir, TestXorCipher())
    val generated = store.generateEd25519Key("inkshine-gen")
    val pubKey = generated.publicKey
    assertNotNull(pubKey)

    val genJson = generated.toJson()
    assertEquals("generated", generated.origin)
    assertEquals("generated", genJson.optString("origin"))
    val genEntry = genJson.optString("authorizedKeysEntry")
    assertTrue(genEntry.startsWith("restrict,port-forwarding,permitopen=\"127.0.0.1:*\",command=\""))
    assertTrue(genEntry.endsWith("\" $pubKey"))
    assertEquals(SshRemoteCommandBuilder.buildAuthorizedKeysEntry(pubKey!!), genEntry)

    // Legacy persisted JSON without authorizedKeysEntry or origin derives authorizedKeysEntry and keeps origin null
    val legacyJson = org.json.JSONObject().apply {
      put("id", "legacy-1")
      put("name", "legacy-key")
      put("keyType", "ed25519")
      put("encrypted", false)
      put("createdAt", 1700000000000L)
      put("publicKey", pubKey)
    }
    val legacyMeta = SshKeyMetadata.fromJson(legacyJson)
    assertNotNull(legacyMeta)
    assertEquals(genEntry, legacyMeta!!.toJson().optString("authorizedKeysEntry"))
    assertNull(legacyMeta.origin)
    assertFalse(legacyMeta.toJson().has("origin"))

    // Explicit origin values round-trip through JSON deserialization
    val importedRoundTrip = SshKeyMetadata.fromJson(
      org.json.JSONObject(legacyJson.toString()).apply { put("origin", "imported") },
    )
    assertEquals("imported", importedRoundTrip?.origin)
    val generatedRoundTrip = SshKeyMetadata.fromJson(
      org.json.JSONObject(legacyJson.toString()).apply { put("origin", "generated") },
    )
    assertEquals("generated", generatedRoundTrip?.origin)

    // Metadata without publicKey omits authorizedKeysEntry
    val noPubMeta = SshKeyMetadata(
      id = "no-pub-1",
      name = "no-pub",
      keyType = "ed25519",
      encrypted = false,
      fingerprint = null,
      createdAt = 1700000000000L,
      publicKey = null,
    )
    assertNull(noPubMeta.authorizedKeysEntry())
    assertFalse(noPubMeta.toJson().has("authorizedKeysEntry"))
  }

  @Test
  fun `persists preserves and updates profile lastWorkspace with legacy json compatibility`() {
    val store = SshKeyStore(tempDir, TestXorCipher())

    // Legacy JSON without lastWorkspace deserializes cleanly and omits lastWorkspace on toJson()
    val legacyJson = org.json.JSONObject().apply {
      put("id", "legacy-prof")
      put("name", "Legacy")
      put("host", "legacy.local")
      put("port", 22)
      put("username", "alice")
      put("workspace", "/srv/initial")
    }
    val legacyRecord = SshHostProfileRecord.fromJson(legacyJson)
    assertNotNull(legacyRecord)
    assertNull(legacyRecord!!.lastWorkspace)
    assertFalse(legacyRecord.toJson().has("lastWorkspace"))

    // Round-trip saveProfile trims whitespace and persists to disk
    val p1 = store.saveProfile(
      SshHostProfileRecord(
        id = "p-1",
        name = "One",
        host = "one.local",
        port = 22,
        username = "alice",
        workspace = "/srv/default",
        lastWorkspace = "  /srv/recent  ",
      ),
    )
    assertEquals("/srv/recent", p1.lastWorkspace)
    assertEquals("/srv/recent", store.findProfile("p-1")?.lastWorkspace)
    assertEquals("/srv/recent", p1.toJson().optString("lastWorkspace"))

    val p2 = store.saveProfile(
      SshHostProfileRecord(
        id = "p-2",
        name = "Two",
        host = "two.local",
        port = 2222,
        username = "bob",
      ),
    )
    assertEquals(listOf("p-2", "p-1"), store.listProfiles().map { it.id })
    assertNull(p2.lastWorkspace)

    // saveProfile preserves existing lastWorkspace when omitted or blank
    store.saveProfile(
      SshHostProfileRecord(
        id = "p-1",
        name = "One Updated",
        host = "one.local",
        port = 22,
        username = "alice",
        workspace = "/srv/default",
        lastWorkspace = null,
      ),
    )
    assertEquals("/srv/recent", store.findProfile("p-1")?.lastWorkspace)
    store.saveProfile(
      SshHostProfileRecord(
        id = "p-1",
        name = "One Updated 2",
        host = "one.local",
        port = 22,
        username = "alice",
        workspace = "/srv/default",
        lastWorkspace = "   ",
      ),
    )
    assertEquals("/srv/recent", store.findProfile("p-1")?.lastWorkspace)

    // Explicit non-blank lastWorkspace replaces existing value
    store.saveProfile(
      SshHostProfileRecord(
        id = "p-1",
        name = "One Updated 3",
        host = "one.local",
        port = 22,
        username = "alice",
        workspace = "/srv/default",
        lastWorkspace = "/srv/explicit",
      ),
    )
    assertEquals("/srv/explicit", store.findProfile("p-1")?.lastWorkspace)

    // Re-add order check before updateProfileLastWorkspace
    assertEquals(listOf("p-1", "p-2"), store.listProfiles().map { it.id })

    // updateProfileLastWorkspace updates in place, preserves order/fields, and trims
    val updatedP2 = store.updateProfileLastWorkspace("p-2", "  /srv/p2-last  ")
    assertNotNull(updatedP2)
    assertEquals("/srv/p2-last", updatedP2!!.lastWorkspace)
    assertEquals("Two", updatedP2.name)
    assertEquals(2222, updatedP2.port)
    assertEquals(listOf("p-1", "p-2"), store.listProfiles().map { it.id })
    assertEquals("/srv/p2-last", store.findProfile("p-2")?.lastWorkspace)

    // Clearing with null or blank removes lastWorkspace and omits from JSON
    val clearedNull = store.updateProfileLastWorkspace("p-2", null)
    assertNotNull(clearedNull)
    assertNull(clearedNull!!.lastWorkspace)
    assertFalse(clearedNull.toJson().has("lastWorkspace"))

    store.updateProfileLastWorkspace("p-2", "/srv/again")
    val clearedBlank = store.updateProfileLastWorkspace("p-2", "  ")
    assertNotNull(clearedBlank)
    assertNull(clearedBlank!!.lastWorkspace)
    assertFalse(clearedBlank.toJson().has("lastWorkspace"))

    // Unknown or blank profile IDs return null
    assertNull(store.updateProfileLastWorkspace("missing", "/srv/x"))
    assertNull(store.updateProfileLastWorkspace("  ", "/srv/x"))
  }
}
