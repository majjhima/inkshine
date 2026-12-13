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
    assertFalse(edMeta.encrypted)
    assertTrue(edMeta.fingerprint?.startsWith("SHA256:") == true)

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
}
