package dev.inkshine.app

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.jcraft.jsch.JSch
import com.jcraft.jsch.KeyPair
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Security
import java.util.Base64
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

object SshCryptoProvider {
  private val lock = Any()

  fun ensureRegistered() {
    synchronized(lock) {
      val current = Security.getProvider(BouncyCastleProvider.PROVIDER_NAME)
      if (current != null && current.javaClass == BouncyCastleProvider::class.java) {
        return
      }
      if (current != null) {
        Security.removeProvider(BouncyCastleProvider.PROVIDER_NAME)
      }
      Security.addProvider(BouncyCastleProvider())
    }
  }
}

interface KeyByteCipher {
  fun encrypt(plain: ByteArray): ByteArray
  fun decrypt(ciphertext: ByteArray): ByteArray
}

class AndroidKeyStoreCipher(
  private val alias: String = "inkshine_ssh_key_wrap_v1",
) : KeyByteCipher {
  override fun encrypt(plain: ByteArray): ByteArray {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, getOrCreateSecretKey())
    val iv = cipher.iv
    val sealed = cipher.doFinal(plain)
    val out = ByteArray(1 + iv.size + sealed.size)
    out[0] = iv.size.toByte()
    System.arraycopy(iv, 0, out, 1, iv.size)
    System.arraycopy(sealed, 0, out, 1 + iv.size, sealed.size)
    return out
  }

  override fun decrypt(ciphertext: ByteArray): ByteArray {
    if (ciphertext.size < 2) throw IllegalArgumentException("Corrupt encrypted key blob")
    val ivLen = ciphertext[0].toInt() and 0xff
    if (ivLen < 8 || ciphertext.size <= 1 + ivLen) {
      throw IllegalArgumentException("Invalid AES-GCM header")
    }
    val iv = ciphertext.copyOfRange(1, 1 + ivLen)
    val payload = ciphertext.copyOfRange(1 + ivLen, ciphertext.size)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, getOrCreateSecretKey(), GCMParameterSpec(128, iv))
    return cipher.doFinal(payload)
  }

  private fun getOrCreateSecretKey(): SecretKey {
    val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    val existing = ks.getKey(alias, null) as? SecretKey
    if (existing != null) return existing
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    val spec = KeyGenParameterSpec.Builder(
      alias,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build()
    generator.init(spec)
    return generator.generateKey()
  }
}

data class SshKeyMetadata(
  val id: String,
  val name: String,
  val keyType: String,
  val encrypted: Boolean,
  val fingerprint: String?,
  val createdAt: Long,
  val biometricEnabled: Boolean = false,
  val publicKey: String? = null,
  val origin: String? = null,
) {
  fun authorizedKeysEntry(): String? =
    publicKey
      ?.trim()
      ?.takeIf { it.isNotEmpty() }
      ?.let { runCatching { SshRemoteCommandBuilder.buildAuthorizedKeysEntry(it) }.getOrNull() }

  fun toJson(): JSONObject = JSONObject().apply {
    put("id", id)
    put("name", name)
    put("keyType", keyType)
    put("encrypted", encrypted)
    if (fingerprint != null) put("fingerprint", fingerprint)
    put("createdAt", createdAt)
    put("biometricEnabled", biometricEnabled)
    if (!publicKey.isNullOrBlank()) put("publicKey", publicKey)
    if (!origin.isNullOrBlank()) put("origin", origin)
    authorizedKeysEntry()?.let { put("authorizedKeysEntry", it) }
  }

  companion object {
    fun fromJson(obj: JSONObject): SshKeyMetadata? {
      val id = obj.optString("id").trim()
      val name = obj.optString("name").trim()
      if (id.isEmpty() || name.isEmpty()) return null
      return SshKeyMetadata(
        id = id,
        name = name,
        keyType = obj.optString("keyType", "unknown"),
        encrypted = obj.optBoolean("encrypted", false),
        fingerprint = obj.optString("fingerprint").takeIf { it.isNotEmpty() },
        createdAt = obj.optLong("createdAt", 0L),
        biometricEnabled = obj.optBoolean("biometricEnabled", false),
        publicKey = obj.optString("publicKey").takeIf { it.isNotBlank() },
        origin = obj.optString("origin").takeIf { it.isNotBlank() },
      )
    }
  }
}

data class SshHostProfileRecord(
  val id: String,
  val name: String,
  val host: String,
  val port: Int,
  val username: String,
  val keyId: String? = null,
  val identityFileHint: String? = null,
  val proxyJump: String? = null,
  val workspace: String? = null,
  val lastWorkspace: String? = null,
  val remotePlatform: String = "auto",
  val lastConnectedAt: Long? = null,
) {
  fun toJson(): JSONObject = JSONObject().apply {
    put("id", id)
    put("name", name)
    put("host", host)
    put("port", port)
    put("username", username)
    if (!keyId.isNullOrBlank()) put("keyId", keyId)
    if (!identityFileHint.isNullOrBlank()) put("identityFileHint", identityFileHint)
    if (!proxyJump.isNullOrBlank()) put("proxyJump", proxyJump)
    if (!workspace.isNullOrBlank()) put("workspace", workspace)
    if (!lastWorkspace.isNullOrBlank()) put("lastWorkspace", lastWorkspace)
    put("remotePlatform", remotePlatform.ifBlank { "auto" })
    if (lastConnectedAt != null && lastConnectedAt > 0L) put("lastConnectedAt", lastConnectedAt)
  }

  companion object {
    fun fromJson(obj: JSONObject): SshHostProfileRecord? {
      val id = obj.optString("id").trim()
      val name = obj.optString("name").trim()
      val host = obj.optString("host").trim()
      if (id.isEmpty() || name.isEmpty() || host.isEmpty()) return null
      val port = obj.optInt("port", 22).coerceIn(1, 65535)
      return SshHostProfileRecord(
        id = id,
        name = name,
        host = host,
        port = port,
        username = obj.optString("username", ""),
        keyId = obj.optString("keyId").takeIf { it.isNotBlank() },
        identityFileHint = obj.optString("identityFileHint").takeIf { it.isNotBlank() },
        proxyJump = obj.optString("proxyJump").takeIf { it.isNotBlank() },
        workspace = obj.optString("workspace").takeIf { it.isNotBlank() },
        lastWorkspace = obj.optString("lastWorkspace").trim().takeIf { it.isNotEmpty() },
        remotePlatform = obj.optString("remotePlatform", "auto").ifBlank { "auto" },
        lastConnectedAt = obj.optLong("lastConnectedAt", 0L).takeIf { it > 0L },
      )
    }
  }
}

class SshKeyStore(
  baseDir: File,
  private val cipher: KeyByteCipher = AndroidKeyStoreCipher(),
  private val biometricCipher: BiometricKeyCipher? = null,
) {
  private class ZeroableByteArrayOutputStream : ByteArrayOutputStream() {
    fun zero() {
      buf.fill(0)
      reset()
    }
  }

  private val sshDir = File(baseDir, "ssh")
  private val keysDir = File(sshDir, "keys")
  private val keysMetaFile = File(sshDir, "keys.json")
  private val profilesFile = File(sshDir, "profiles.json")
  val knownHostsFile = File(sshDir, "known_hosts")

  private val lock = Any()

  init {
    sshDir.mkdirs()
    keysDir.mkdirs()
  }

  fun ensureKnownHostsFile(): File {
    synchronized(lock) {
      if (!knownHostsFile.exists()) {
        sshDir.mkdirs()
        knownHostsFile.writeText("", Charsets.UTF_8)
      }
      return knownHostsFile
    }
  }

  fun listKeys(): List<SshKeyMetadata> {
    synchronized(lock) {
      return loadKeysLocked()
    }
  }

  fun findKey(keyId: String): SshKeyMetadata? {
    synchronized(lock) {
      return loadKeysLocked().firstOrNull { it.id == keyId }
    }
  }

  fun importPrivateKey(name: String, rawBytes: ByteArray): SshKeyMetadata {
    SshCryptoProvider.ensureRegistered()
    val cleanName = name.trim().ifEmpty { "id_ssh" }
    val inspectCopy = rawBytes.copyOf()
    val jsch = JSch()
    val pair = try {
      KeyPair.load(jsch, inspectCopy, null)
    } finally {
      inspectCopy.fill(0)
    }
    try {
      val encrypted = pair.isEncrypted
      val keyType = when (pair.keyType) {
        KeyPair.ED25519 -> "ed25519"
        KeyPair.ED448 -> "ed448"
        KeyPair.RSA -> "rsa"
        KeyPair.ECDSA -> "ecdsa"
        KeyPair.DSA -> "dsa"
        else -> pair.keyTypeString?.lowercase() ?: "ssh"
      }
      val fingerprint = runCatching {
        val blob = pair.publicKeyBlob
        if (blob != null && blob.isNotEmpty()) {
          sha256Fingerprint(blob)
        } else {
          pair.fingerPrint
        }
      }.getOrNull()
      val publicKey = extractPublicKeyLine(pair, cleanName)

      val id = UUID.randomUUID().toString()
      val encryptedBlob = cipher.encrypt(rawBytes)
      synchronized(lock) {
        keysDir.mkdirs()
        writeAtomicBytes(File(keysDir, "$id.enc"), encryptedBlob)
        val created = SshKeyMetadata(
          id = id,
          name = cleanName,
          keyType = keyType,
          encrypted = encrypted,
          fingerprint = fingerprint,
          createdAt = System.currentTimeMillis(),
          publicKey = publicKey,
          origin = "imported",
        )
        val next = listOf(created) + loadKeysLocked()
        saveKeysLocked(next)
        return created
      }
    } finally {
      pair.dispose()
    }
  }

  fun isBiometricAvailable(): Boolean = biometricCipher?.isAvailable() == true

  fun hasStandardKeyBlob(keyId: String): Boolean = synchronized(lock) {
    resolveKeyFile(keyId)?.isFile == true
  }

  fun hasBiometricKeyBlob(keyId: String): Boolean = synchronized(lock) {
    resolveBiometricKeyFile(keyId)?.isFile == true
  }

  fun enableBiometricUnlock(keyId: String, unlockedOpenSshBytes: ByteArray): SshKeyMetadata {
    val bioCipher = biometricCipher
    if (bioCipher == null || !bioCipher.isAvailable()) {
      throw IllegalStateException("Biometric or device credential unlock is not available.")
    }
    if (unlockedOpenSshBytes.isEmpty()) {
      throw IllegalArgumentException("Unlocked SSH private key bytes are required.")
    }
    val bioFile = resolveBiometricKeyFile(keyId)
      ?: throw IllegalArgumentException("Invalid SSH key ID.")
    synchronized(lock) {
      if (loadKeysLocked().none { it.id == keyId }) {
        throw IllegalArgumentException("SSH key not found.")
      }
    }
    // Encrypt before mutating disk or metadata so auth-required errors leave state untouched.
    val sealedBio = bioCipher.encrypt(unlockedOpenSshBytes)
    synchronized(lock) {
      val current = loadKeysLocked()
      val idx = current.indexOfFirst { it.id == keyId }
      if (idx < 0) {
        throw IllegalArgumentException("SSH key not found.")
      }
      keysDir.mkdirs()
      writeAtomicBytes(bioFile, sealedBio)
      val updated = current[idx].copy(biometricEnabled = true)
      val next = current.toMutableList()
      next[idx] = updated
      saveKeysLocked(next)
      return updated
    }
  }

  fun loadBiometricPrivateKeyBytes(keyId: String): ByteArray? {
    val bioCipher = biometricCipher ?: return null
    val sealed = synchronized(lock) {
      val bioFile = resolveBiometricKeyFile(keyId) ?: return null
      if (!bioFile.isFile) return null
      bioFile.readBytes()
    }
    return bioCipher.decrypt(sealed)
  }

  fun disableBiometricUnlock(keyId: String): SshKeyMetadata? {
    synchronized(lock) {
      val bioFile = resolveBiometricKeyFile(keyId) ?: return null
      if (bioFile.exists()) {
        bioFile.delete()
      }
      val current = loadKeysLocked()
      val idx = current.indexOfFirst { it.id == keyId }
      if (idx < 0) return null
      val updated = current[idx].copy(biometricEnabled = false)
      val next = current.toMutableList()
      next[idx] = updated
      saveKeysLocked(next)
      return updated
    }
  }

  fun generateEd25519Key(
    name: String,
    passphraseBytes: ByteArray? = null,
    enableBiometric: Boolean = false,
  ): SshKeyMetadata {
    val cleanName = name.trim().ifEmpty { "inkshine-android" }
    val hasPassphrase = passphraseBytes != null && passphraseBytes.isNotEmpty()
    val bioCipher = biometricCipher
    if (enableBiometric && (bioCipher == null || !bioCipher.isAvailable())) {
      throw IllegalStateException("Biometric or device credential unlock is not available.")
    }

    SshCryptoProvider.ensureRegistered()
    val pair = KeyPair.genKeyPair(JSch(), KeyPair.ED25519)
    val unlockedOut = ZeroableByteArrayOutputStream()
    val encOut = ZeroableByteArrayOutputStream()
    var unlockedBytes: ByteArray? = null
    var encBytes: ByteArray? = null
    var passCopy: ByteArray? = null

    try {
      val publicKey = extractPublicKeyLine(pair, cleanName)
      val fingerprint = runCatching {
        val blob = pair.publicKeyBlob
        if (blob != null && blob.isNotEmpty()) {
          sha256Fingerprint(blob)
        } else {
          pair.fingerPrint
        }
      }.getOrNull()

      var sealedBio: ByteArray? = null
      var sealedEnc: ByteArray? = null

      if (enableBiometric) {
        // Export unencrypted OpenSSH bytes before passphrase encryption and wrap via biometric cipher
        // prior to writing any files so auth-required failures leave zero orphan blobs on disk.
        pair.writeOpenSSHv1PrivateKey(unlockedOut, null)
        unlockedBytes = unlockedOut.toByteArray()
        sealedBio = bioCipher!!.encrypt(unlockedBytes)
      }

      if (hasPassphrase) {
        passCopy = passphraseBytes!!.copyOf()
        pair.writeOpenSSHv1PrivateKey(encOut, passCopy)
        encBytes = encOut.toByteArray()
        sealedEnc = cipher.encrypt(encBytes)
      } else if (!enableBiometric) {
        pair.writeOpenSSHv1PrivateKey(unlockedOut, null)
        unlockedBytes = unlockedOut.toByteArray()
        sealedEnc = cipher.encrypt(unlockedBytes)
      }

      val id = UUID.randomUUID().toString()
      val encrypted = hasPassphrase || enableBiometric
      synchronized(lock) {
        keysDir.mkdirs()
        if (sealedEnc != null) {
          writeAtomicBytes(File(keysDir, "$id.enc"), sealedEnc)
        }
        if (sealedBio != null) {
          writeAtomicBytes(File(keysDir, "$id.bio"), sealedBio)
        }
        val created = SshKeyMetadata(
          id = id,
          name = cleanName,
          keyType = "ed25519",
          encrypted = encrypted,
          fingerprint = fingerprint,
          createdAt = System.currentTimeMillis(),
          biometricEnabled = enableBiometric,
          publicKey = publicKey,
          origin = "generated",
        )
        val next = listOf(created) + loadKeysLocked()
        saveKeysLocked(next)
        return created
      }
    } finally {
      unlockedBytes?.fill(0)
      encBytes?.fill(0)
      passCopy?.fill(0)
      unlockedOut.zero()
      encOut.zero()
      pair.dispose()
    }
  }

  private fun extractPublicKeyLine(pair: KeyPair, comment: String): String? {
    return runCatching {
      val blob = pair.publicKeyBlob
      if (blob == null || blob.isEmpty()) return null
      val pubOut = ByteArrayOutputStream()
      pair.writePublicKey(pubOut, comment)
      String(pubOut.toByteArray(), Charsets.UTF_8).trim().takeIf { it.isNotEmpty() }
    }.getOrNull()
  }

  private fun resolveKeyFile(keyId: String): File? {
    if (!KEY_ID_REGEX.matches(keyId)) return null
    val canonicalDir = keysDir.canonicalFile
    val target = File(keysDir, "$keyId.enc").canonicalFile
    if (target.parentFile != canonicalDir) return null
    return target
  }

  private fun resolveBiometricKeyFile(keyId: String): File? {
    if (!KEY_ID_REGEX.matches(keyId)) return null
    val canonicalDir = keysDir.canonicalFile
    val target = File(keysDir, "$keyId.bio").canonicalFile
    if (target.parentFile != canonicalDir) return null
    return target
  }

  fun loadPrivateKeyBytes(keyId: String): ByteArray? {
    synchronized(lock) {
      val blobFile = resolveKeyFile(keyId) ?: return null
      if (!blobFile.isFile) return null
      val sealed = blobFile.readBytes()
      return cipher.decrypt(sealed)
    }
  }

  fun deleteKey(keyId: String) {
    synchronized(lock) {
      val blobFile = resolveKeyFile(keyId) ?: return
      val bioFile = resolveBiometricKeyFile(keyId)
      blobFile.delete()
      bioFile?.delete()
      val next = loadKeysLocked().filterNot { it.id == keyId }
      saveKeysLocked(next)
      // Clear key references on profiles using the deleted key
      val updatedProfiles = loadProfilesLocked().map { p ->
        if (p.keyId == keyId) p.copy(keyId = null) else p
      }
      saveProfilesLocked(updatedProfiles)
    }
  }

  fun listProfiles(): List<SshHostProfileRecord> {
    synchronized(lock) {
      return loadProfilesLocked()
    }
  }

  fun findProfile(profileId: String): SshHostProfileRecord? {
    synchronized(lock) {
      return loadProfilesLocked().firstOrNull { it.id == profileId }
    }
  }

  fun saveProfile(record: SshHostProfileRecord): SshHostProfileRecord {
    synchronized(lock) {
      val current = loadProfilesLocked()
      val id = record.id.trim().ifEmpty { UUID.randomUUID().toString() }
      val existing = current.firstOrNull { it.id == id }
      val resolvedLastWorkspace = record.lastWorkspace?.trim()?.takeIf { it.isNotEmpty() }
        ?: existing?.lastWorkspace
      val clean = record.copy(
        id = id,
        name = record.name.trim().ifEmpty { record.host.trim() },
        host = record.host.trim(),
        port = record.port.coerceIn(1, 65535),
        username = record.username.trim(),
        keyId = record.keyId?.trim()?.takeIf { it.isNotEmpty() },
        identityFileHint = record.identityFileHint?.trim()?.takeIf { it.isNotEmpty() },
        proxyJump = record.proxyJump?.trim()?.takeIf { it.isNotEmpty() },
        workspace = record.workspace?.trim()?.takeIf { it.isNotEmpty() },
        lastWorkspace = resolvedLastWorkspace,
        remotePlatform = record.remotePlatform.ifBlank { "auto" },
      )
      val next = listOf(clean) + current.filterNot { it.id == id }
      saveProfilesLocked(next)
      return clean
    }
  }

  fun updateProfileLastWorkspace(profileId: String, workspace: String?): SshHostProfileRecord? {
    val cleanId = profileId.trim()
    if (cleanId.isEmpty()) return null
    val cleanWorkspace = workspace?.trim()?.takeIf { it.isNotEmpty() }
    synchronized(lock) {
      val current = loadProfilesLocked()
      val idx = current.indexOfFirst { it.id == cleanId }
      if (idx < 0) return null
      val existing = current[idx]
      if (existing.lastWorkspace == cleanWorkspace) return existing
      val updated = existing.copy(lastWorkspace = cleanWorkspace)
      val next = current.toMutableList()
      next[idx] = updated
      saveProfilesLocked(next)
      return updated
    }
  }

  fun deleteProfile(profileId: String) {
    synchronized(lock) {
      val next = loadProfilesLocked().filterNot { it.id == profileId }
      saveProfilesLocked(next)
    }
  }

  fun importSshConfig(configText: String): List<SshHostProfileRecord> {
    val parsed = SshConfigParser.parseConfig(configText)
    synchronized(lock) {
      val keys = loadKeysLocked()
      val existing = loadProfilesLocked().toMutableList()
      for (entry in parsed) {
        val hintBase = entry.identityFile
          ?.substringAfterLast('/')
          ?.substringAfterLast('\\')
          ?.trim()
        val matchedKeyId = hintBase?.let { base ->
          keys.firstOrNull { it.name.equals(base, ignoreCase = true) }?.id
        }
        val matchIdx = existing.indexOfFirst {
          it.name.equals(entry.name, ignoreCase = true) ||
            (it.host == entry.hostName && it.port == entry.port && it.username == entry.user)
        }
        if (matchIdx >= 0) {
          val prev = existing[matchIdx]
          existing[matchIdx] = prev.copy(
            name = entry.name,
            host = entry.hostName,
            port = entry.port,
            username = entry.user.ifEmpty { prev.username },
            keyId = prev.keyId ?: matchedKeyId,
            identityFileHint = entry.identityFile ?: prev.identityFileHint,
            proxyJump = entry.proxyJump ?: prev.proxyJump,
          )
        } else {
          existing.add(
            0,
            SshHostProfileRecord(
              id = UUID.randomUUID().toString(),
              name = entry.name,
              host = entry.hostName,
              port = entry.port,
              username = entry.user,
              keyId = matchedKeyId,
              identityFileHint = entry.identityFile,
              proxyJump = entry.proxyJump,
            ),
          )
        }
      }
      saveProfilesLocked(existing)
      return existing
    }
  }

  fun forgetKnownHost(host: String, port: Int): Boolean {
    synchronized(lock) {
      val file = ensureKnownHostsFile()
      val cleanHost = host.trim()
      val canonical = canonicalKnownHostName(cleanHost, port)
      val matchTargets = if (port == 22) {
        setOf(cleanHost, "[$cleanHost]:22")
      } else {
        setOf(canonical)
      }

      val beforeLines = file.readLines(Charsets.UTF_8)
      val repoChanged = runCatching {
        val jsch = JSch()
        jsch.setKnownHosts(file.absolutePath)
        val repo = jsch.hostKeyRepository
        val beforeRepoCount = repo.getHostKey()?.size ?: 0
        for (target in matchTargets) {
          repo.remove(target, null)
        }
        val afterRepoCount = repo.getHostKey()?.size ?: 0
        beforeRepoCount != afterRepoCount
      }.getOrDefault(false)

      var modified = false
      val retained = ArrayList<String>(beforeLines.size)
      for (line in beforeLines) {
        val trimmed = line.trim()
        if (trimmed.isEmpty() || trimmed.startsWith("#")) {
          retained.add(line)
          continue
        }
        val splitIdx = trimmed.indexOfFirst { it == ' ' || it == '\t' }
        if (splitIdx <= 0) {
          retained.add(line)
          continue
        }
        val hostField = trimmed.substring(0, splitIdx)
        val rest = trimmed.substring(splitIdx)
        val tokens = hostField.split(',')
        val filteredTokens = tokens.filterNot { it in matchTargets }
        if (filteredTokens.size != tokens.size) {
          modified = true
          if (filteredTokens.isNotEmpty()) {
            retained.add(filteredTokens.joinToString(",") + rest)
          }
        } else {
          retained.add(line)
        }
      }

      if (modified) {
        val text = if (retained.isEmpty()) "" else retained.joinToString("\n") + "\n"
        writeAtomicBytes(file, text.toByteArray(Charsets.UTF_8))
      }
      return modified || repoChanged
    }
  }

  private fun loadKeysLocked(): List<SshKeyMetadata> {
    if (!keysMetaFile.isFile) return emptyList()
    return try {
      val arr = JSONArray(keysMetaFile.readText(Charsets.UTF_8))
      (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let { obj -> SshKeyMetadata.fromJson(obj) } }
    } catch (_: Exception) {
      emptyList()
    }
  }

  private fun saveKeysLocked(keys: List<SshKeyMetadata>) {
    val arr = JSONArray()
    keys.forEach { arr.put(it.toJson()) }
    writeAtomicBytes(keysMetaFile, (arr.toString(2) + "\n").toByteArray(Charsets.UTF_8))
  }

  private fun loadProfilesLocked(): List<SshHostProfileRecord> {
    if (!profilesFile.isFile) return emptyList()
    return try {
      val arr = JSONArray(profilesFile.readText(Charsets.UTF_8))
      (0 until arr.length()).mapNotNull {
        arr.optJSONObject(it)?.let { obj -> SshHostProfileRecord.fromJson(obj) }
      }
    } catch (_: Exception) {
      emptyList()
    }
  }

  private fun saveProfilesLocked(profiles: List<SshHostProfileRecord>) {
    val arr = JSONArray()
    profiles.forEach { arr.put(it.toJson()) }
    writeAtomicBytes(profilesFile, (arr.toString(2) + "\n").toByteArray(Charsets.UTF_8))
  }

  private fun writeAtomicBytes(target: File, data: ByteArray) {
    target.parentFile?.mkdirs()
    val tmp = File(target.parentFile, ".${target.name}.${UUID.randomUUID()}.tmp")
    tmp.writeBytes(data)
    if (!tmp.renameTo(target)) {
      target.writeBytes(data)
      tmp.delete()
    }
  }

  companion object {
    private val KEY_ID_REGEX = Regex("^[A-Za-z0-9_-]{1,128}$")

    fun canonicalKnownHostName(host: String, port: Int): String {
      val clean = host.trim()
      return if (port == 22) clean else "[$clean]:$port"
    }

    fun sha256Fingerprint(publicKeyBlob: ByteArray): String {
      val digest = MessageDigest.getInstance("SHA-256").digest(publicKeyBlob)
      val b64 = Base64.getEncoder().withoutPadding().encodeToString(digest)
      return "SHA256:$b64"
    }

    fun generateSessionTokenHex(numBytes: Int = 32): String {
      val bytes = ByteArray(numBytes)
      SecureRandom().nextBytes(bytes)
      return bytes.joinToString("") { "%02x".format(it) }
    }
  }
}
