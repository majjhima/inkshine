package dev.inkshine.app

import com.jcraft.jsch.Identity
import com.jcraft.jsch.IdentityRepository
import com.jcraft.jsch.JSch
import com.jcraft.jsch.KeyPair
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.Vector

/**
 * Pure-Kotlin, thread-safe, RAM-only in-memory SSH key agent.
 *
 * Holds decrypted JSch [KeyPair] instances solely in memory with optional TTL expiry
 * and screen-off locking. Has zero Android framework dependencies so it runs directly
 * in JVM unit tests.
 */
class SshKeyAgent(
  private val clockMs: () -> Long = { System.currentTimeMillis() },
  initialTtlMinutes: Int = DEFAULT_TTL_MINUTES,
  initialLockOnScreenOff: Boolean = false,
) {
  companion object {
    const val DEFAULT_TTL_MINUTES = 15
    const val MIN_TTL_MINUTES = 0
    const val MAX_TTL_MINUTES = 1440
    const val AGENT_NAME = "inkshine-memory-agent"
  }

  private data class UnlockedEntry(
    val keyId: String,
    val name: String,
    val keyPair: KeyPair,
    val unlockedAtMs: Long,
    var expiresAtMs: Long,
    var disposed: Boolean = false,
  )

  private inner class KeyPairIdentityView(
    private val entry: UnlockedEntry,
  ) : Identity {
    override fun setPassphrase(passphrase: ByteArray?): Boolean = synchronized(lock) {
      activeEntryLocked(entry) != null
    }

    override fun decrypt(): Boolean = synchronized(lock) {
      activeEntryLocked(entry) != null
    }

    override fun getPublicKeyBlob(): ByteArray? = synchronized(lock) {
      activeEntryLocked(entry)?.keyPair?.publicKeyBlob?.copyOf()
    }

    override fun getSignature(data: ByteArray?): ByteArray? {
      if (data == null) return null
      return synchronized(lock) {
        activeEntryLocked(entry)?.keyPair?.getSignature(data)
      }
    }

    override fun getSignature(data: ByteArray?, alg: String?): ByteArray? {
      if (data == null) return null
      return synchronized(lock) {
        val kp = activeEntryLocked(entry)?.keyPair ?: return null
        if (alg == null) kp.getSignature(data) else kp.getSignature(data, alg)
      }
    }

    override fun getAlgName(): String = synchronized(lock) {
      activeEntryLocked(entry)?.keyPair?.keyTypeString ?: ""
    }

    override fun getName(): String = entry.name

    override fun isEncrypted(): Boolean = false

    // No-op so JSch session teardown never disposes the cached agent KeyPair.
    override fun clear() {}
  }

  private val lock = Any()
  private var ttlMinutes: Int = initialTtlMinutes.coerceIn(MIN_TTL_MINUTES, MAX_TTL_MINUTES)
  private var lockOnScreenOff: Boolean = initialLockOnScreenOff
  private val entries = LinkedHashMap<String, UnlockedEntry>()

  fun getTtlMinutes(): Int = synchronized(lock) { ttlMinutes }

  fun isLockOnScreenOff(): Boolean = synchronized(lock) { lockOnScreenOff }

  fun unlock(
    keyId: String,
    name: String,
    privateKeyBytes: ByteArray,
    passphraseBytes: ByteArray?,
  ): Boolean {
    if (keyId.isBlank()) return false
    SshCryptoProvider.ensureRegistered()
    val keyCopy = privateKeyBytes.copyOf()
    val passCopy = passphraseBytes?.copyOf()
    var pair: KeyPair? = null
    try {
      pair = try {
        KeyPair.load(JSch(), keyCopy, null)
      } catch (_: Exception) {
        return false
      }
      if (pair.isEncrypted) {
        if (passCopy == null || passCopy.isEmpty()) {
          runCatching { pair.dispose() }
          pair = null
          return false
        }
        val decrypted = runCatching { pair.decrypt(passCopy) }.getOrDefault(false)
        if (!decrypted || pair.isEncrypted) {
          runCatching { pair.dispose() }
          pair = null
          return false
        }
      }
      val unlockedPair = pair
      pair = null
      synchronized(lock) {
        val now = clockMs()
        purgeExpiredLocked(now)
        val expiresAt = computeExpiresAtMs(now, ttlMinutes)
        val previous = entries.put(
          keyId,
          UnlockedEntry(
            keyId = keyId,
            name = name.trim().ifEmpty { keyId },
            keyPair = unlockedPair,
            unlockedAtMs = now,
            expiresAtMs = expiresAt,
          ),
        )
        if (previous != null) {
          disposeEntry(previous)
        }
      }
      return true
    } finally {
      keyCopy.fill(0)
      passCopy?.fill(0)
      if (pair != null) {
        runCatching { pair.dispose() }
      }
    }
  }

  fun asIdentityRepository(
    preferredKeyId: String? = null,
    extraIdentities: List<Identity> = emptyList(),
  ): IdentityRepository {
    return object : IdentityRepository {
      override fun getName(): String = AGENT_NAME

      override fun getStatus(): Int = IdentityRepository.RUNNING

      override fun getIdentities(): Vector<Identity> {
        val result = Vector<Identity>()
        result.addAll(extraIdentities)
        synchronized(lock) {
          purgeExpiredLocked()
          val preferred = preferredKeyId?.let { entries[it] }
          if (preferred != null && !preferred.disposed) {
            result.add(KeyPairIdentityView(preferred))
          }
          for (entry in entries.values) {
            if (entry !== preferred && !entry.disposed) {
              result.add(KeyPairIdentityView(entry))
            }
          }
        }
        return result
      }

      override fun add(identity: ByteArray?): Boolean = false

      override fun remove(blob: ByteArray?): Boolean = false

      override fun removeAll() {}
    }
  }

  fun getIdentity(keyId: String): Identity? = synchronized(lock) {
    purgeExpiredLocked()
    val entry = entries[keyId] ?: return null
    if (entry.disposed) null else KeyPairIdentityView(entry)
  }

  fun isUnlocked(keyId: String): Boolean = synchronized(lock) {
    purgeExpiredLocked()
    val entry = entries[keyId]
    entry != null && !entry.disposed
  }

  fun unlockedUntil(keyId: String): Long? = synchronized(lock) {
    purgeExpiredLocked()
    val entry = entries[keyId] ?: return null
    if (entry.disposed) null else entry.expiresAtMs
  }

  fun unlockedKeyIds(): List<String> = synchronized(lock) {
    purgeExpiredLocked()
    entries.keys.toList()
  }

  fun purgeExpired(): Int = synchronized(lock) {
    purgeExpiredLocked()
  }

  fun lockKey(keyId: String): Boolean = synchronized(lock) {
    val removed = entries.remove(keyId) ?: return false
    disposeEntry(removed)
    true
  }

  fun lockAll(): Int = synchronized(lock) {
    val count = entries.size
    for (entry in entries.values) {
      disposeEntry(entry)
    }
    entries.clear()
    count
  }

  fun onScreenOff(): Int = synchronized(lock) {
    if (!lockOnScreenOff) {
      purgeExpiredLocked()
      return 0
    }
    val count = entries.size
    for (entry in entries.values) {
      disposeEntry(entry)
    }
    entries.clear()
    count
  }

  fun setConfig(ttlMinutes: Int? = null, lockOnScreenOff: Boolean? = null) {
    synchronized(lock) {
      val now = clockMs()
      purgeExpiredLocked(now)
      if (ttlMinutes != null) {
        val clamped = ttlMinutes.coerceIn(MIN_TTL_MINUTES, MAX_TTL_MINUTES)
        this.ttlMinutes = clamped
        if (clamped > 0) {
          val maxExpires = computeExpiresAtMs(now, clamped)
          for (entry in entries.values) {
            if (entry.expiresAtMs > maxExpires) {
              entry.expiresAtMs = maxExpires
            }
          }
        }
      }
      if (lockOnScreenOff != null) {
        this.lockOnScreenOff = lockOnScreenOff
      }
    }
  }

  fun statusJson(biometricAvailable: Boolean = false): JSONObject = synchronized(lock) {
    purgeExpiredLocked()
    val arr = JSONArray()
    for (keyId in entries.keys) {
      arr.put(keyId)
    }
    JSONObject().apply {
      put("unlockedKeyIds", arr)
      put("ttlMinutes", ttlMinutes)
      put("lockOnScreenOff", lockOnScreenOff)
      put("biometricAvailable", biometricAvailable)
    }
  }

  fun exportUnlockedOpenSshPrivateKey(keyId: String): ByteArray? = synchronized(lock) {
    purgeExpiredLocked()
    val entry = entries[keyId] ?: return null
    if (entry.disposed) return null
    val out = ByteArrayOutputStream()
    return try {
      entry.keyPair.writeOpenSSHv1PrivateKey(out, null)
      out.toByteArray()
    } catch (_: Exception) {
      null
    }
  }

  private fun computeExpiresAtMs(nowMs: Long, ttlMin: Int): Long {
    if (ttlMin <= 0) return Long.MAX_VALUE
    val delta = ttlMin.toLong() * 60_000L
    return if (Long.MAX_VALUE - nowMs <= delta) Long.MAX_VALUE else nowMs + delta
  }

  private fun disposeEntry(entry: UnlockedEntry) {
    if (!entry.disposed) {
      entry.disposed = true
      runCatching { entry.keyPair.dispose() }
    }
  }

  private fun purgeExpiredLocked(now: Long = clockMs()): Int {
    var removed = 0
    val it = entries.entries.iterator()
    while (it.hasNext()) {
      val entry = it.next().value
      if (entry.expiresAtMs != Long.MAX_VALUE && now >= entry.expiresAtMs) {
        disposeEntry(entry)
        it.remove()
        removed += 1
      }
    }
    return removed
  }

  private fun activeEntryLocked(entry: UnlockedEntry): UnlockedEntry? {
    purgeExpiredLocked()
    return if (entries[entry.keyId] === entry && !entry.disposed) entry else null
  }
}
