package dev.inkshine.app

data class SshReconnectMetadata(
  val available: Boolean,
  val keyId: String? = null,
  val keyName: String? = null,
  val authRequired: String? = null,
  val passphraseFallback: Boolean = false,
)

object SshReconnectPolicy {
  fun resolve(
    hasTarget: Boolean,
    keyId: String?,
    keyMeta: SshKeyMetadata?,
    isKeyUnlocked: Boolean,
    anyUnlockedAgentKeys: Boolean,
    hasStandardBlob: Boolean,
    hasBiometricBlob: Boolean,
    biometricAvailable: Boolean,
  ): SshReconnectMetadata {
    if (!hasTarget) {
      return SshReconnectMetadata(available = false)
    }

    val cleanKeyId = keyId?.trim()?.takeIf { it.isNotEmpty() }
    val cleanKeyName = keyMeta?.name?.trim()?.takeIf { it.isNotEmpty() }

    if (cleanKeyId == null) {
      return SshReconnectMetadata(
        available = true,
        authRequired = if (anyUnlockedAgentKeys) "none" else "password",
      )
    }

    if (isKeyUnlocked) {
      return SshReconnectMetadata(
        available = true,
        keyId = cleanKeyId,
        keyName = cleanKeyName,
        authRequired = "none",
      )
    }

    if (keyMeta != null && !keyMeta.encrypted) {
      return SshReconnectMetadata(
        available = true,
        keyId = cleanKeyId,
        keyName = cleanKeyName,
        authRequired = "none",
      )
    }

    if (keyMeta?.biometricEnabled == true && hasBiometricBlob && biometricAvailable) {
      return SshReconnectMetadata(
        available = true,
        keyId = cleanKeyId,
        keyName = cleanKeyName,
        authRequired = "biometric",
        passphraseFallback = hasStandardBlob,
      )
    }

    if (hasStandardBlob) {
      return SshReconnectMetadata(
        available = true,
        keyId = cleanKeyId,
        keyName = cleanKeyName,
        authRequired = "passphrase",
      )
    }

    return SshReconnectMetadata(
      available = true,
      keyId = cleanKeyId,
      keyName = cleanKeyName,
      authRequired = "password",
    )
  }
}
