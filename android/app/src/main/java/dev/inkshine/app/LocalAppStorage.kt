package dev.inkshine.app

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.util.Base64
import java.util.UUID

data class SafRootRecord(
  val treeId: String,
  val treeUri: String,
  val displayName: String,
  val virtualRoot: String,
)

data class StoredConnectionConfig(
  val mode: String,
  val remoteUrl: String,
  val remoteToken: String,
  val termuxPort: Int,
  val sshProfileId: String = "",
  val sshTarget: String = "",
  val sshLastWorkspace: String = "",
  val sshAgentTtlMinutes: Int = SshKeyAgent.DEFAULT_TTL_MINUTES,
  val sshAgentLockOnScreenOff: Boolean = false,
)

class LocalAppStorage(
  private val baseDir: File,
  private val tokenCipher: KeyByteCipher? = null,
) {
  private val settingsFile = File(baseDir, "settings.json")
  private val hotExitFile = File(baseDir, "hot-exit.json")
  private val knownWorkspacesFile = File(baseDir, "known-workspaces.json")
  private val safRootsFile = File(baseDir, "saf-roots.json")
  private val connectionFile = File(baseDir, "connection.json")
  private val reviewsRoot = File(baseDir, "reviews")
  val trashDir = File(baseDir, "trash")

  private val knownLock = Any()
  private val hotExitLock = Any()
  private val reviewLock = Any()

  init {
    baseDir.mkdirs()
    trashDir.mkdirs()
  }

  fun defaultSettingsJson(): JSONObject = JSONObject().apply {
    put("schemaVersion", 1)
    put("defaultMode", "wysiwyg")
    put("vimEnabled", false)
    put("autosave", true)
    put("autosaveDelayMs", 1200)
    put("theme", "system")
    put("fontSizePx", 15)
    put("sidebarVisible", false)
    put("sidebarWidthPx", 250)
    put("wordWrap", true)
    put("backlinksEnabled", false)
    put("remoteHostEnabled", false)
    put("remoteAllowedRoots", JSONArray())
    put("remoteAllowAnyFolder", false)
  }

  fun loadSettings(): JSONObject {
    val defaults = defaultSettingsJson()
    if (!settingsFile.isFile) return defaults
    return try {
      val parsed = JSONObject(settingsFile.readText(Charsets.UTF_8))
      val merged = defaultSettingsJson()
      val keys = parsed.keys()
      while (keys.hasNext()) {
        val k = keys.next()
        merged.put(k, parsed.get(k))
      }
      merged.put("schemaVersion", 1)
      merged
    } catch (_: Exception) {
      defaults
    }
  }

  fun saveSettings(settings: JSONObject): JSONObject {
    val clean = defaultSettingsJson()
    val keys = settings.keys()
    while (keys.hasNext()) {
      val k = keys.next()
      clean.put(k, settings.get(k))
    }
    clean.put("schemaVersion", 1)
    writeAtomic(settingsFile, clean.toString(2) + "\n")
    return clean
  }

  fun loadWindowSession(windowKey: String): JSONObject? {
    synchronized(hotExitLock) {
      val root = loadHotExitRoot()
      val windows = root.optJSONArray("windows") ?: return null
      for (i in 0 until windows.length()) {
        val entry = windows.optJSONObject(i) ?: continue
        if (entry.optString("windowKey") == windowKey) {
          return entry
        }
      }
      return null
    }
  }

  fun saveWindowSession(session: JSONObject) {
    synchronized(hotExitLock) {
      val windowKey = session.optString("windowKey")
      val root = loadHotExitRoot()
      val existing = root.optJSONArray("windows") ?: JSONArray()
      val next = JSONArray()
      for (i in 0 until existing.length()) {
        val entry = existing.optJSONObject(i) ?: continue
        if (entry.optString("windowKey") != windowKey) {
          next.put(entry)
        }
      }
      next.put(session)
      root.put("schemaVersion", 1)
      root.put("windows", next)
      writeAtomic(hotExitFile, root.toString(2) + "\n")
    }
  }

  fun loadKnownWorkspaces(): List<JSONObject> {
    synchronized(knownLock) {
      if (!knownWorkspacesFile.isFile) return emptyList()
      return try {
        val parsed = JSONObject(knownWorkspacesFile.readText(Charsets.UTF_8))
        val arr = parsed.optJSONArray("workspaces") ?: return emptyList()
        val list = ArrayList<JSONObject>(arr.length())
        for (i in 0 until arr.length()) {
          arr.optJSONObject(i)?.let { list.add(it) }
        }
        list
      } catch (_: Exception) {
        emptyList()
      }
    }
  }

  fun rememberWorkspace(folderPath: String, nowMs: Long = System.currentTimeMillis()) {
    synchronized(knownLock) {
      val current = loadKnownWorkspaces()
      val next = JSONArray()
      next.put(JSONObject().apply {
        put("path", folderPath)
        put("lastOpenedAt", nowMs)
      })
      for (item in current) {
        if (item.optString("path") != folderPath) {
          next.put(item)
        }
      }
      val doc = JSONObject().apply {
        put("schemaVersion", 1)
        put("workspaces", next)
      }
      writeAtomic(knownWorkspacesFile, doc.toString(2) + "\n")
    }
  }

  fun forgetWorkspace(folderPath: String) {
    synchronized(knownLock) {
      val current = loadKnownWorkspaces()
      val next = JSONArray()
      for (item in current) {
        if (item.optString("path") != folderPath) {
          next.put(item)
        }
      }
      val doc = JSONObject().apply {
        put("schemaVersion", 1)
        put("workspaces", next)
      }
      writeAtomic(knownWorkspacesFile, doc.toString(2) + "\n")
    }
  }

  fun loadSafRoots(): List<SafRootRecord> {
    if (!safRootsFile.isFile) return emptyList()
    return try {
      val arr = JSONArray(safRootsFile.readText(Charsets.UTF_8))
      val out = ArrayList<SafRootRecord>(arr.length())
      for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        out.add(
          SafRootRecord(
            treeId = obj.getString("treeId"),
            treeUri = obj.getString("treeUri"),
            displayName = obj.getString("displayName"),
            virtualRoot = obj.getString("virtualRoot"),
          ),
        )
      }
      out
    } catch (_: Exception) {
      emptyList()
    }
  }

  fun saveSafRoot(record: SafRootRecord) {
    val existing = loadSafRoots().filterNot { it.treeId == record.treeId }
    val arr = JSONArray()
    arr.put(JSONObject().apply {
      put("treeId", record.treeId)
      put("treeUri", record.treeUri)
      put("displayName", record.displayName)
      put("virtualRoot", record.virtualRoot)
    })
    for (item in existing) {
      arr.put(JSONObject().apply {
        put("treeId", item.treeId)
        put("treeUri", item.treeUri)
        put("displayName", item.displayName)
        put("virtualRoot", item.virtualRoot)
      })
    }
    writeAtomic(safRootsFile, arr.toString(2) + "\n")
  }

  fun loadConnectionConfig(): StoredConnectionConfig {
    if (!connectionFile.isFile) {
      return StoredConnectionConfig(
        mode = "local-saf",
        remoteUrl = "",
        remoteToken = "",
        termuxPort = 48731,
      )
    }
    return try {
      val obj = JSONObject(connectionFile.readText(Charsets.UTF_8))
      val encToken = obj.optString("remoteTokenEnc", "")
      val resolvedToken = if (encToken.isNotEmpty() && tokenCipher != null) {
        try {
          val sealed = Base64.getDecoder().decode(encToken)
          String(tokenCipher.decrypt(sealed), Charsets.UTF_8)
        } catch (_: Exception) {
          ""
        }
      } else {
        obj.optString("remoteToken", "")
      }
      StoredConnectionConfig(
        mode = obj.optString("mode", "local-saf"),
        remoteUrl = obj.optString("remoteUrl", ""),
        remoteToken = resolvedToken,
        termuxPort = obj.optInt("termuxPort", 48731),
        sshProfileId = obj.optString("sshProfileId", ""),
        sshTarget = obj.optString("sshTarget", ""),
        sshLastWorkspace = obj.optString("sshLastWorkspace", ""),
        sshAgentTtlMinutes = obj.optInt("sshAgentTtlMinutes", SshKeyAgent.DEFAULT_TTL_MINUTES)
          .coerceIn(SshKeyAgent.MIN_TTL_MINUTES, SshKeyAgent.MAX_TTL_MINUTES),
        sshAgentLockOnScreenOff = obj.optBoolean("sshAgentLockOnScreenOff", false),
      )
    } catch (_: Exception) {
      StoredConnectionConfig("local-saf", "", "", 48731)
    }
  }

  fun saveConnectionConfig(config: StoredConnectionConfig) {
    val obj = JSONObject().apply {
      put("mode", config.mode)
      put("remoteUrl", config.remoteUrl)
      if (tokenCipher != null) {
        if (config.remoteToken.isNotEmpty()) {
          val sealed = tokenCipher.encrypt(config.remoteToken.toByteArray(Charsets.UTF_8))
          put("remoteTokenEnc", Base64.getEncoder().encodeToString(sealed))
        }
      } else if (config.remoteToken.isNotEmpty()) {
        put("remoteToken", config.remoteToken)
      }
      put("termuxPort", config.termuxPort)
      put("sshProfileId", config.sshProfileId)
      put("sshTarget", config.sshTarget)
      put("sshLastWorkspace", config.sshLastWorkspace)
      put(
        "sshAgentTtlMinutes",
        config.sshAgentTtlMinutes.coerceIn(SshKeyAgent.MIN_TTL_MINUTES, SshKeyAgent.MAX_TTL_MINUTES),
      )
      put("sshAgentLockOnScreenOff", config.sshAgentLockOnScreenOff)
    }
    writeAtomic(connectionFile, obj.toString(2) + "\n")
  }

  fun copyToTrashBackup(fileName: String, bytes: ByteArray) {
    trashDir.mkdirs()
    val safeName = fileName.replace('/', '_').replace('\\', '_')
    val dest = File(trashDir, "${System.currentTimeMillis()}-$safeName")
    dest.writeBytes(bytes)
  }

  fun listReviewComments(projectRoot: String): JSONArray {
    synchronized(reviewLock) {
      return loadReviewFile(projectRoot).optJSONArray("comments") ?: JSONArray()
    }
  }

  fun addReviewComment(projectRoot: String, input: JSONObject): JSONObject {
    synchronized(reviewLock) {
      val fileObj = loadReviewFile(projectRoot)
      val comments = fileObj.optJSONArray("comments") ?: JSONArray()
      val now = Instant.now().toString()
      val excerpt = input.optString("excerpt", "")
      val created = JSONObject().apply {
        put("id", UUID.randomUUID().toString())
        put("schemaVersion", 1)
        put("projectRoot", projectRoot)
        put("filePath", input.optString("filePath"))
        put("context", input.optString("context", "file"))
        if (input.has("side") && !input.isNull("side")) {
          put("side", input.optString("side"))
        }
        put("startLine", input.optInt("startLine", 1))
        put("endLine", input.optInt("endLine", 1))
        put("excerpt", excerpt)
        put("excerptHash", PathConfinement.sha256Hex(excerpt).take(12))
        put("body", input.optString("body"))
        put("status", "open")
        put("createdAt", now)
        put("updatedAt", now)
      }
      comments.put(created)
      fileObj.put("schemaVersion", 1)
      fileObj.put("comments", comments)
      writeAtomic(reviewJsonFile(projectRoot), fileObj.toString(2) + "\n")
      return created
    }
  }

  fun setReviewStatus(projectRoot: String, commentId: String, status: String): JSONObject? {
    synchronized(reviewLock) {
      val fileObj = loadReviewFile(projectRoot)
      val comments = fileObj.optJSONArray("comments") ?: JSONArray()
      var updated: JSONObject? = null
      for (i in 0 until comments.length()) {
        val c = comments.optJSONObject(i) ?: continue
        if (c.optString("id") == commentId) {
          c.put("status", if (status == "resolved") "resolved" else "open")
          c.put("updatedAt", Instant.now().toString())
          updated = c
          break
        }
      }
      if (updated != null) {
        writeAtomic(reviewJsonFile(projectRoot), fileObj.toString(2) + "\n")
      }
      return updated
    }
  }

  fun deleteReviewComment(projectRoot: String, commentId: String) {
    synchronized(reviewLock) {
      val fileObj = loadReviewFile(projectRoot)
      val comments = fileObj.optJSONArray("comments") ?: JSONArray()
      val next = JSONArray()
      for (i in 0 until comments.length()) {
        val c = comments.optJSONObject(i) ?: continue
        if (c.optString("id") != commentId) next.put(c)
      }
      fileObj.put("comments", next)
      writeAtomic(reviewJsonFile(projectRoot), fileObj.toString(2) + "\n")
    }
  }

  fun exportReviewPrompt(projectRoot: String, filterFilePath: String? = null): String {
    val comments = listReviewComments(projectRoot)
    val blocks = ArrayList<String>()
    for (i in 0 until comments.length()) {
      val c = comments.optJSONObject(i) ?: continue
      if (c.optString("status") != "open") continue
      val fp = c.optString("filePath")
      if (filterFilePath != null && fp != filterFilePath) continue
      val startLine = c.optInt("startLine", 1)
      val endLine = c.optInt("endLine", startLine)
      val lineLabel = if (startLine == endLine) "line $startLine" else "lines $startLine–$endLine"
      val quoted = c.optString("excerpt", "")
        .split(Regex("""\r?\n"""))
        .joinToString("\n") { "> $it" }
      blocks.add("### `$fp` ($lineLabel)\n$quoted\n\n${c.optString("body")}")
    }
    if (blocks.isEmpty()) return "No open review comments."
    return "Please address the following review comments:\n\n${blocks.joinToString("\n\n")}\n"
  }

  fun exportReviewFile(projectRoot: String, filterFilePath: String? = null): Pair<String, String> {
    val markdown = exportReviewPrompt(projectRoot, filterFilePath)
    val outFile = File(reviewDir(projectRoot), "latest-review.md")
    writeAtomic(outFile, markdown.trimEnd() + "\n")
    return outFile.absolutePath to markdown
  }

  private fun reviewDir(projectRoot: String): File {
    val hash = PathConfinement.sha256Hex(projectRoot).take(16)
    return File(reviewsRoot, hash)
  }

  private fun reviewJsonFile(projectRoot: String): File = File(reviewDir(projectRoot), "review.json")

  private fun loadReviewFile(projectRoot: String): JSONObject {
    val file = reviewJsonFile(projectRoot)
    if (!file.isFile) {
      return JSONObject().apply {
        put("schemaVersion", 1)
        put("comments", JSONArray())
      }
    }
    return try {
      JSONObject(file.readText(Charsets.UTF_8))
    } catch (_: Exception) {
      JSONObject().apply {
        put("schemaVersion", 1)
        put("comments", JSONArray())
      }
    }
  }

  private fun loadHotExitRoot(): JSONObject {
    if (!hotExitFile.isFile) {
      return JSONObject().apply {
        put("schemaVersion", 1)
        put("windows", JSONArray())
      }
    }
    return try {
      JSONObject(hotExitFile.readText(Charsets.UTF_8))
    } catch (_: Exception) {
      JSONObject().apply {
        put("schemaVersion", 1)
        put("windows", JSONArray())
      }
    }
  }

  private fun writeAtomic(target: File, text: String) {
    target.parentFile?.mkdirs()
    val tmp = File(target.parentFile, ".${target.name}.${UUID.randomUUID()}.tmp")
    tmp.writeText(text, Charsets.UTF_8)
    if (!tmp.renameTo(target)) {
      target.writeText(text, Charsets.UTF_8)
      tmp.delete()
    }
  }
}
