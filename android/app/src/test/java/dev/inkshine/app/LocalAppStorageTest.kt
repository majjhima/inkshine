package dev.inkshine.app

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

class LocalAppStorageTest {
  @Test
  fun persistsSettingsKnownWorkspacesHotExitAndReviewsWithoutRepoPollution() {
    val tmp = Files.createTempDirectory("inkshine-android-storage-test").toFile()
    try {
      val storage = LocalAppStorage(tmp)

      val defaults = storage.loadSettings()
      assertEquals("system", defaults.getString("theme"))
      assertEquals(false, defaults.getBoolean("sidebarVisible"))

      val updated = JSONObject(defaults.toString()).apply {
        put("vimEnabled", true)
        put("fontSizePx", 17)
      }
      storage.saveSettings(updated)
      val reloaded = storage.loadSettings()
      assertEquals(true, reloaded.getBoolean("vimEnabled"))
      assertEquals(17, reloaded.getInt("fontSizePx"))

      storage.rememberWorkspace("/saf/111/Notes", 1000L)
      storage.rememberWorkspace("/saf/222/Docs", 2000L)
      val known = storage.loadKnownWorkspaces()
      assertEquals(2, known.size)
      assertEquals("/saf/222/Docs", known[0].getString("path"))
      storage.forgetWorkspace("/saf/111/Notes")
      assertEquals(1, storage.loadKnownWorkspaces().size)

      storage.saveWindowSession(JSONObject().apply {
        put("windowKey", "ws-abc")
        put("workspaceRoot", "/saf/222/Docs")
        put("activeFilePath", "/saf/222/Docs/a.md")
        put("tabs", JSONArray())
      })
      assertNotNull(storage.loadWindowSession("ws-abc"))
      assertNull(storage.loadWindowSession("ws-missing"))

      val comment = storage.addReviewComment(
        "/saf/222/Docs",
        JSONObject().apply {
          put("filePath", "README.md")
          put("context", "file")
          put("startLine", 3)
          put("endLine", 4)
          put("excerpt", "line 3\nline 4")
          put("body", "Clarify heading")
        },
      )
      val id = comment.getString("id")
      val prompt = storage.exportReviewPrompt("/saf/222/Docs")
      assertTrue(prompt.contains("### `README.md` (lines 3–4)"))
      assertTrue(prompt.contains("Clarify heading"))

      storage.setReviewStatus("/saf/222/Docs", id, "resolved")
      assertEquals("No open review comments.", storage.exportReviewPrompt("/saf/222/Docs"))
      storage.deleteReviewComment("/saf/222/Docs", id)
      assertEquals(0, storage.listReviewComments("/saf/222/Docs").length())
    } finally {
      tmp.deleteRecursively()
    }
  }

  @Test
  fun encryptsRemoteTokenWithCipherAndPreservesLegacyPlaintextFallback() {
    val tmp = Files.createTempDirectory("inkshine-android-token-test").toFile()
    val xorCipher = object : KeyByteCipher {
      override fun encrypt(plain: ByteArray): ByteArray =
        ByteArray(plain.size) { i -> (plain[i].toInt() xor 0x3C).toByte() }

      override fun decrypt(ciphertext: ByteArray): ByteArray =
        ByteArray(ciphertext.size) { i -> (ciphertext[i].toInt() xor 0x3C).toByte() }
    }
    try {
      val storage = LocalAppStorage(tmp, xorCipher)
      storage.saveConnectionConfig(
        StoredConnectionConfig(
          mode = "remote",
          remoteUrl = "https://box.ts.net",
          remoteToken = "super-secret-bearer-token",
          termuxPort = 48731,
        ),
      )

      val rawJson = File(tmp, "connection.json").readText(Charsets.UTF_8)
      assertTrue(rawJson.contains("remoteTokenEnc"))
      assertFalse(rawJson.contains("super-secret-bearer-token"))
      assertFalse(rawJson.contains("\"remoteToken\""))
      assertEquals("super-secret-bearer-token", storage.loadConnectionConfig().remoteToken)

      // Legacy plaintext token fallback still loads when remoteTokenEnc is absent
      File(tmp, "connection.json").writeText(
        """
        {
          "mode": "remote",
          "remoteUrl": "https://box.ts.net",
          "remoteToken": "legacy-plain-token",
          "termuxPort": 48731
        }
        """.trimIndent(),
        Charsets.UTF_8,
      )
      assertEquals("legacy-plain-token", storage.loadConnectionConfig().remoteToken)

      // Empty token clears both plaintext and encrypted fields
      storage.saveConnectionConfig(
        StoredConnectionConfig(
          mode = "local-saf",
          remoteUrl = "",
          remoteToken = "",
          termuxPort = 48731,
        ),
      )
      val clearedJson = File(tmp, "connection.json").readText(Charsets.UTF_8)
      assertFalse(clearedJson.contains("remoteTokenEnc"))
      assertFalse(clearedJson.contains("\"remoteToken\""))
    } finally {
      tmp.deleteRecursively()
    }
  }
}
