package dev.inkshine.app

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.UserNotAuthenticatedException
import androidx.biometric.BiometricManager
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class BiometricAuthRequiredException(
  message: String,
  cause: Throwable? = null,
) : RuntimeException(message, cause)

class BiometricKeyInvalidatedException(
  message: String,
  cause: Throwable? = null,
) : RuntimeException(message, cause)

interface BiometricKeyCipher {
  fun isAvailable(): Boolean
  fun encrypt(plain: ByteArray): ByteArray
  fun decrypt(ciphertext: ByteArray): ByteArray
}

class AndroidBiometricKeyCipher(
  private val context: Context,
  private val alias: String = "inkshine_ssh_bio_wrap_v1",
  private val validitySeconds: Int = 15,
) : BiometricKeyCipher {
  private val lock = Any()

  companion object {
    fun allowedAuthenticators(): Int {
      return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        BiometricManager.Authenticators.BIOMETRIC_STRONG or
          BiometricManager.Authenticators.DEVICE_CREDENTIAL
      } else {
        BiometricManager.Authenticators.BIOMETRIC_WEAK or
          BiometricManager.Authenticators.DEVICE_CREDENTIAL
      }
    }
  }

  override fun isAvailable(): Boolean {
    return runCatching {
      BiometricManager.from(context).canAuthenticate(allowedAuthenticators()) ==
        BiometricManager.BIOMETRIC_SUCCESS
    }.getOrDefault(false)
  }

  override fun encrypt(plain: ByteArray): ByteArray {
    return try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, getOrCreateBiometricSecretKey())
      val iv = cipher.iv
      val sealed = cipher.doFinal(plain)
      val out = ByteArray(1 + iv.size + sealed.size)
      out[0] = iv.size.toByte()
      System.arraycopy(iv, 0, out, 1, iv.size)
      System.arraycopy(sealed, 0, out, 1 + iv.size, sealed.size)
      out
    } catch (ex: UserNotAuthenticatedException) {
      throw BiometricAuthRequiredException(
        "Biometric or device credential authentication is required.",
        ex,
      )
    } catch (ex: KeyPermanentlyInvalidatedException) {
      deleteInvalidatedKey()
      throw BiometricKeyInvalidatedException(
        "Biometric credentials changed and invalidated the wrapped SSH key.",
        ex,
      )
    }
  }

  override fun decrypt(ciphertext: ByteArray): ByteArray {
    if (ciphertext.size < 2) throw IllegalArgumentException("Corrupt biometric key blob")
    val ivLen = ciphertext[0].toInt() and 0xff
    if (ivLen < 8 || ciphertext.size <= 1 + ivLen) {
      throw IllegalArgumentException("Invalid AES-GCM header")
    }
    val iv = ciphertext.copyOfRange(1, 1 + ivLen)
    val payload = ciphertext.copyOfRange(1 + ivLen, ciphertext.size)
    return try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, getOrCreateBiometricSecretKey(), GCMParameterSpec(128, iv))
      cipher.doFinal(payload)
    } catch (ex: UserNotAuthenticatedException) {
      throw BiometricAuthRequiredException(
        "Biometric or device credential authentication is required.",
        ex,
      )
    } catch (ex: KeyPermanentlyInvalidatedException) {
      deleteInvalidatedKey()
      throw BiometricKeyInvalidatedException(
        "Biometric credentials changed and invalidated the wrapped SSH key.",
        ex,
      )
    }
  }

  private fun getOrCreateBiometricSecretKey(): SecretKey {
    synchronized(lock) {
      val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      val existing = ks.getKey(alias, null) as? SecretKey
      if (existing != null) return existing
      val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
      val builder = KeyGenParameterSpec.Builder(
        alias,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
      )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .setUserAuthenticationRequired(true)
        .setInvalidatedByBiometricEnrollment(false)

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        builder.setUserAuthenticationParameters(
          validitySeconds,
          KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL,
        )
      } else {
        @Suppress("DEPRECATION")
        builder.setUserAuthenticationValidityDurationSeconds(validitySeconds)
      }

      generator.init(builder.build())
      return generator.generateKey()
    }
  }

  private fun deleteInvalidatedKey() {
    synchronized(lock) {
      runCatching {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (ks.containsAlias(alias)) {
          ks.deleteEntry(alias)
        }
      }
    }
  }
}
