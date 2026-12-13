package dev.inkshine.app

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.ConcurrentHashMap

class SafWorkspaceBackend(
  private val context: Context,
  private val storage: LocalAppStorage,
) : HostBackend {

  private data class SafEntry(
    val docId: String,
    val parentDocId: String,
    val name: String,
    val isDirectory: Boolean,
    val size: Long,
    val lastModified: Long,
    val mimeType: String,
  )

  private data class TreeNodeBuild(
    val name: String,
    val path: String,
    val relativePath: String,
    val isDirectory: Boolean,
    val children: MutableList<TreeNodeBuild> = ArrayList(),
  )

  companion object {
    private const val MAX_TREE_ENTRIES = 5000
    private const val MAX_TREE_DEPTH = 10
    private const val MAX_SEARCH_BYTES = 2 * 1024 * 1024L
    private val DEFAULT_IGNORED_DIRS = setOf(
      ".git", "node_modules", "dist", "target", "build", ".vite", ".next",
      "__pycache__", ".venv", "venv", ".mypy_cache", ".pytest_cache", ".ruff_cache",
      ".cache", ".local", ".cargo", ".rustup", ".npm", ".pnpm-store", ".Trash", ".Trash-1000",
    )
    private val DOC_PROJECTION = arrayOf(
      Document.COLUMN_DOCUMENT_ID,
      Document.COLUMN_DISPLAY_NAME,
      Document.COLUMN_MIME_TYPE,
      Document.COLUMN_SIZE,
      Document.COLUMN_LAST_MODIFIED,
    )
  }

  private val resolver: ContentResolver = context.contentResolver
  private val rootsByVirtual = ConcurrentHashMap<String, SafRootRecord>()
  private val entryCacheByTree = ConcurrentHashMap<String, ConcurrentHashMap<String, SafEntry>>()
  private val singleFileUris = ConcurrentHashMap<String, Uri>()
  @Volatile private var activeRoot: String? = null

  init {
    for (rec in storage.loadSafRoots()) {
      rootsByVirtual[rec.virtualRoot] = rec
    }
  }

  override fun getWorkspaceRoot(): String? = activeRoot

  fun setActiveWorkspaceRoot(virtualRoot: String?) {
    activeRoot = virtualRoot
  }

  fun registerTreeUri(treeUri: Uri): SafRootRecord {
    val treeDocId = DocumentsContract.getTreeDocumentId(treeUri)
    val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId)
    val displayName = queryDisplayName(docUri)?.takeIf { it.isNotBlank() }
      ?: treeDocId.substringAfterLast(':').substringAfterLast('/').ifBlank { "Folder" }
    val treeId = PathConfinement.sha256Hex(treeUri.toString()).take(10)
    val safeName = displayName.replace('/', '_')
    val virtualRoot = "/saf/$treeId/$safeName"
    val record = SafRootRecord(
      treeId = treeId,
      treeUri = treeUri.toString(),
      displayName = safeName,
      virtualRoot = virtualRoot,
    )
    rootsByVirtual[virtualRoot] = record
    storage.saveSafRoot(record)
    return record
  }

  fun registerSingleFileUri(fileUri: Uri): String {
    val displayName = (queryDisplayName(fileUri) ?: "untitled.md").replace('/', '_')
    val key = PathConfinement.sha256Hex(fileUri.toString()).take(10)
    val virtualPath = "/saf-file/$key/$displayName"
    singleFileUris[virtualPath] = fileUri
    return virtualPath
  }

  fun isTreeAccessible(virtualRoot: String): Boolean {
    val record = rootsByVirtual[virtualRoot] ?: return false
    return try {
      val treeUri = Uri.parse(record.treeUri)
      val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
      val rootDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootDocId)
      resolver.query(rootDocUri, arrayOf(Document.COLUMN_DOCUMENT_ID), null, null, null)?.use { c ->
        c.moveToFirst()
      } ?: false
    } catch (_: Exception) {
      false
    }
  }

  override fun invokeRpc(method: String, params: JSONObject): Any? {
    return when (method) {
      "workspace.getRoot" -> activeRoot
      "workspace.listTree" -> listTree(params.optString("rootPath").ifEmpty { activeRoot ?: "" })
      "workspace.listAllFiles" -> listAllFiles(params.optString("rootPath").ifEmpty { activeRoot ?: "" })
      "workspace.readFile" -> readFile(params.optString("filePath"))
      "workspace.statFile" -> statFile(params.optString("filePath"))
      "workspace.writeFile" -> writeFile(
        params.optString("filePath"),
        params.optString("content"),
        if (params.isNull("expectedHash")) null else params.optString("expectedHash"),
      )
      "workspace.createFile" -> createFile(
        params.optString("filePath"),
        params.optString("initialContent", ""),
      )
      "workspace.renamePath" -> renamePath(params.optString("oldPath"), params.optString("newPath"))
      "workspace.trashPath" -> trashPath(params.optString("targetPath"))
      "workspace.search" -> search(
        params.optString("rootPath").ifEmpty { activeRoot ?: "" },
        params.optString("query"),
        params.optJSONObject("options"),
      )
      "workspace.listBacklinks" -> listBacklinks(
        params.optString("rootPath").ifEmpty { activeRoot ?: "" },
        params.optString("filePath"),
      )
      "workspaces.open" -> {
        val folderPath = params.optString("folderPath")
        val record = rootsByVirtual[folderPath]
        if (record == null || !isTreeAccessible(folderPath)) {
          RpcResults.notFound(folderPath)
        } else {
          activeRoot = record.virtualRoot
          storage.rememberWorkspace(record.virtualRoot)
          val windowKey = "ws-${PathConfinement.sha256Hex(record.virtualRoot).take(12)}"
          RpcResults.ok(JSONObject().apply {
            put("windowKey", windowKey)
            put("workspaceRoot", record.virtualRoot)
          })
        }
      }
      "git.isRepo" -> false
      "git.workingTreeStats" -> RpcResults.ok(JSONArray())
      "git.fileDiffPair" -> RpcResults.unsupported("Git diff requires Termux Host or Remote Host")
      "review.list" -> RpcResults.ok(storage.listReviewComments(params.optString("projectRoot")))
      "review.add" -> {
        val input = params.optJSONObject("input") ?: JSONObject()
        RpcResults.ok(storage.addReviewComment(params.optString("projectRoot"), input))
      }
      "review.setStatus" -> {
        val updated = storage.setReviewStatus(
          params.optString("projectRoot"),
          params.optString("commentId"),
          params.optString("status"),
        )
        if (updated == null) RpcResults.notFound(params.optString("commentId")) else RpcResults.ok(updated)
      }
      "review.delete" -> {
        storage.deleteReviewComment(params.optString("projectRoot"), params.optString("commentId"))
        RpcResults.ok(null)
      }
      "review.exportPrompt" -> {
        val fp = if (params.isNull("filePath")) null else params.optString("filePath").ifEmpty { null }
        RpcResults.ok(storage.exportReviewPrompt(params.optString("projectRoot"), fp))
      }
      "review.exportFile" -> {
        val fp = if (params.isNull("filePath")) null else params.optString("filePath").ifEmpty { null }
        val (outPath, md) = storage.exportReviewFile(params.optString("projectRoot"), fp)
        RpcResults.ok(JSONObject().apply {
          put("filePath", outPath)
          put("markdown", md)
        })
      }
      else -> RpcResults.unsupported("Unsupported SAF method: $method")
    }
  }

  override fun openAssetStream(docPath: String, relativeAsset: String): HostAssetResponse? {
    val root = findRootForPath(docPath) ?: return null
    val resolvedAssetPath = PathConfinement.resolveAssetInsideDocDir(root.virtualRoot, docPath, relativeAsset)
      ?: return null
    val rel = PathConfinement.relativeInsideRoot(root.virtualRoot, resolvedAssetPath) ?: return null
    if (rel.isEmpty()) return null
    val entry = resolveEntry(root, rel) ?: return null
    if (entry.isDirectory) return null
    val treeUri = Uri.parse(root.treeUri)
    val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, entry.docId)
    val stream = resolver.openInputStream(docUri) ?: return null
    val mime = entry.mimeType.takeIf { it.isNotBlank() && it != "application/octet-stream" }
      ?: PathConfinement.mimeTypeForFileName(entry.name)
    return HostAssetResponse(mime, stream)
  }

  private fun findRootForPath(targetPath: String): SafRootRecord? {
    val active = activeRoot?.let { rootsByVirtual[it] }
    if (active != null && PathConfinement.relativeInsideRoot(active.virtualRoot, targetPath) != null) {
      return active
    }
    for (rec in rootsByVirtual.values) {
      if (PathConfinement.relativeInsideRoot(rec.virtualRoot, targetPath) != null) {
        return rec
      }
    }
    return null
  }

  private fun listTree(rootPath: String): JSONObject {
    val record = rootsByVirtual[rootPath] ?: return RpcResults.notFound(rootPath)
    val treeUri = Uri.parse(record.treeUri)
    val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
    val cache = ConcurrentHashMap<String, SafEntry>()
    val rootChildren = ArrayList<TreeNodeBuild>()
    val queue = ArrayDeque<Triple<String, Int, MutableList<TreeNodeBuild>>>()
    val pathByTarget = HashMap<MutableList<TreeNodeBuild>, String>()
    queue.add(Triple(rootDocId, 0, rootChildren))
    pathByTarget[rootChildren] = ""
    var totalEntries = 0

    try {
      while (queue.isNotEmpty()) {
        val (dirDocId, depth, target) = queue.removeFirst()
        val parentRel = pathByTarget[target] ?: ""
        val children = try {
          queryChildren(treeUri, dirDocId)
        } catch (ex: Exception) {
          if (depth > 0) continue else return RpcResults.ioError(rootPath, ex.message ?: ex.toString())
        }

        for (child in children) {
          if (child.name.endsWith(".inktmp")) continue
          if (child.isDirectory && DEFAULT_IGNORED_DIRS.contains(child.name)) continue

          val rel = if (parentRel.isEmpty()) child.name else "$parentRel/${child.name}"
          val abs = "${record.virtualRoot}/$rel"
          cache[rel] = child

          if (child.isDirectory) {
            val subChildren = ArrayList<TreeNodeBuild>()
            target.add(TreeNodeBuild(child.name, abs, rel, true, subChildren))
            totalEntries += 1
            if (depth < MAX_TREE_DEPTH && totalEntries < MAX_TREE_ENTRIES) {
              pathByTarget[subChildren] = rel
              queue.add(Triple(child.docId, depth + 1, subChildren))
            }
          } else {
            target.add(TreeNodeBuild(child.name, abs, rel, false))
            totalEntries += 1
          }

          if (depth > 0 && totalEntries >= MAX_TREE_ENTRIES) break
        }
        sortNodes(target)
        if (depth > 0 && totalEntries >= MAX_TREE_ENTRIES) break
      }
    } catch (ex: Exception) {
      return RpcResults.ioError(rootPath, ex.message ?: ex.toString())
    }

    entryCacheByTree[record.treeId] = cache
    return RpcResults.ok(nodesToJson(rootChildren))
  }

  private fun listAllFiles(rootPath: String): JSONObject {
    val treeRes = listTree(rootPath)
    if (!treeRes.optBoolean("ok")) return treeRes
    val arr = treeRes.getJSONArray("value")
    val out = JSONArray()
    fun walk(nodes: JSONArray) {
      for (i in 0 until nodes.length()) {
        val n = nodes.getJSONObject(i)
        if (n.getString("kind") == "file") {
          out.put(n.getString("path"))
        } else if (n.has("children")) {
          walk(n.getJSONArray("children"))
        }
      }
    }
    walk(arr)
    return RpcResults.ok(out)
  }

  private fun readFile(filePath: String): JSONObject {
    singleFileUris[filePath]?.let { singleUri ->
      return try {
        val bytes = readAllBytes(singleUri)
        val text = String(bytes, Charsets.UTF_8)
        RpcResults.ok(JSONObject().apply {
          put("filePath", filePath)
          put("content", text)
          put("hash", PathConfinement.sha256Hex(bytes))
          put("mtimeMs", queryLastModified(singleUri))
        })
      } catch (ex: Exception) {
        RpcResults.ioError(filePath, ex.message ?: ex.toString())
      }
    }

    val active = activeRoot
    val root = findRootForPath(filePath)
      ?: return if (active != null) RpcResults.pathEscape(filePath, active) else RpcResults.notFound(filePath)
    val rel = PathConfinement.relativeInsideRoot(root.virtualRoot, filePath)
      ?: return RpcResults.pathEscape(filePath, root.virtualRoot)
    if (rel.isEmpty()) return RpcResults.notFound(filePath)

    val entry = resolveEntry(root, rel) ?: return RpcResults.notFound(filePath)
    if (entry.isDirectory) return RpcResults.notFound(filePath)

    return try {
      val docUri = DocumentsContract.buildDocumentUriUsingTree(Uri.parse(root.treeUri), entry.docId)
      val bytes = readAllBytes(docUri)
      val content = String(bytes, Charsets.UTF_8)
      RpcResults.ok(JSONObject().apply {
        put("filePath", "${root.virtualRoot}/$rel")
        put("content", content)
        put("hash", PathConfinement.sha256Hex(bytes))
        put("mtimeMs", entry.lastModified)
      })
    } catch (ex: Exception) {
      RpcResults.ioError(filePath, ex.message ?: ex.toString())
    }
  }

  private fun statFile(filePath: String): JSONObject {
    singleFileUris[filePath]?.let { singleUri ->
      return try {
        val mtime = queryLastModified(singleUri)
        val size = readAllBytes(singleUri).size.toLong()
        RpcResults.ok(JSONObject().apply {
          put("filePath", filePath)
          put("size", size)
          put("mtimeMs", mtime)
        })
      } catch (ex: Exception) {
        RpcResults.ioError(filePath, ex.message ?: ex.toString())
      }
    }

    val active = activeRoot
    val root = findRootForPath(filePath)
      ?: return if (active != null) RpcResults.pathEscape(filePath, active) else RpcResults.notFound(filePath)
    val rel = PathConfinement.relativeInsideRoot(root.virtualRoot, filePath)
      ?: return RpcResults.pathEscape(filePath, root.virtualRoot)
    val entry = resolveEntry(root, rel, useCache = false) ?: return RpcResults.notFound(filePath)
    if (entry.isDirectory) return RpcResults.notFound(filePath)
    return RpcResults.ok(JSONObject().apply {
      put("filePath", "${root.virtualRoot}/$rel")
      put("size", entry.size)
      put("mtimeMs", entry.lastModified)
    })
  }

  private fun writeFile(filePath: String, content: String, expectedHash: String?): JSONObject {
    singleFileUris[filePath]?.let { singleUri ->
      return try {
        if (expectedHash != null) {
          val currentBytes = readAllBytes(singleUri)
          val currentHash = PathConfinement.sha256Hex(currentBytes)
          if (currentHash != expectedHash) {
            return RpcResults.conflict(
              filePath,
              expectedHash,
              currentHash,
              String(currentBytes, Charsets.UTF_8),
            )
          }
        }
        val bytes = content.toByteArray(Charsets.UTF_8)
        writeBytes(singleUri, bytes)
        RpcResults.ok(JSONObject().apply {
          put("hash", PathConfinement.sha256Hex(bytes))
          put("mtimeMs", queryLastModified(singleUri))
        })
      } catch (ex: Exception) {
        RpcResults.ioError(filePath, ex.message ?: ex.toString())
      }
    }

    val active = activeRoot
    val root = findRootForPath(filePath)
      ?: return if (active != null) RpcResults.pathEscape(filePath, active) else RpcResults.notFound(filePath)
    val rel = PathConfinement.relativeInsideRoot(root.virtualRoot, filePath)
      ?: return RpcResults.pathEscape(filePath, root.virtualRoot)
    if (rel.isEmpty()) return RpcResults.ioError(filePath, "Cannot write workspace root")

    val treeUri = Uri.parse(root.treeUri)
    val existing = resolveEntry(root, rel, useCache = false)
    val docUri = if (existing != null) {
      val uri = DocumentsContract.buildDocumentUriUsingTree(treeUri, existing.docId)
      if (expectedHash != null) {
        val diskBytes = readAllBytes(uri)
        val actualHash = PathConfinement.sha256Hex(diskBytes)
        if (actualHash != expectedHash) {
          return RpcResults.conflict(
            "${root.virtualRoot}/$rel",
            expectedHash,
            actualHash,
            String(diskBytes, Charsets.UTF_8),
          )
        }
      }
      uri
    } else {
      val created = ensureAndCreateFile(root, rel)
        ?: return RpcResults.ioError(filePath, "Could not create SAF document")
      DocumentsContract.buildDocumentUriUsingTree(treeUri, created.docId)
    }

    return try {
      val bytes = content.toByteArray(Charsets.UTF_8)
      writeBytes(docUri, bytes)
      invalidateCache(root.treeId)
      RpcResults.ok(JSONObject().apply {
        put("hash", PathConfinement.sha256Hex(bytes))
        put("mtimeMs", queryLastModified(docUri))
      })
    } catch (ex: Exception) {
      RpcResults.ioError(filePath, ex.message ?: ex.toString())
    }
  }

  private fun createFile(filePath: String, initialContent: String): JSONObject {
    val active = activeRoot
    val root = findRootForPath(filePath)
      ?: return if (active != null) RpcResults.pathEscape(filePath, active) else RpcResults.notFound(filePath)
    val rel = PathConfinement.relativeInsideRoot(root.virtualRoot, filePath)
      ?: return RpcResults.pathEscape(filePath, root.virtualRoot)
    if (rel.isEmpty()) return RpcResults.ioError(filePath, "Invalid file path")

    val existing = resolveEntry(root, rel, useCache = false)
    if (existing != null) {
      return RpcResults.conflict("${root.virtualRoot}/$rel", "<create-only>", "<exists>")
    }

    return try {
      val created = ensureAndCreateFile(root, rel)
        ?: return RpcResults.ioError(filePath, "Failed to create file")
      val docUri = DocumentsContract.buildDocumentUriUsingTree(Uri.parse(root.treeUri), created.docId)
      val bytes = initialContent.toByteArray(Charsets.UTF_8)
      if (bytes.isNotEmpty()) {
        writeBytes(docUri, bytes)
      }
      invalidateCache(root.treeId)
      RpcResults.ok(JSONObject().apply {
        put("filePath", "${root.virtualRoot}/$rel")
        put("content", initialContent)
        put("hash", PathConfinement.sha256Hex(bytes))
        put("mtimeMs", queryLastModified(docUri))
      })
    } catch (ex: Exception) {
      RpcResults.ioError(filePath, ex.message ?: ex.toString())
    }
  }

  private fun renamePath(oldPath: String, newPath: String): JSONObject {
    val active = activeRoot
    val root = findRootForPath(oldPath)
      ?: return if (active != null) RpcResults.pathEscape(oldPath, active) else RpcResults.notFound(oldPath)
    val oldRel = PathConfinement.relativeInsideRoot(root.virtualRoot, oldPath)
      ?: return RpcResults.pathEscape(oldPath, root.virtualRoot)
    val newRel = PathConfinement.relativeInsideRoot(root.virtualRoot, newPath)
      ?: return RpcResults.pathEscape(newPath, root.virtualRoot)
    if (oldRel.isEmpty() || newRel.isEmpty()) return RpcResults.ioError(oldPath, "Invalid path")

    val entry = resolveEntry(root, oldRel, useCache = false) ?: return RpcResults.notFound(oldPath)
    val treeUri = Uri.parse(root.treeUri)
    val oldParentRel = oldRel.substringBeforeLast('/', "")
    val newParentRel = newRel.substringBeforeLast('/', "")
    val newName = newRel.substringAfterLast('/')

    return try {
      val oldUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, entry.docId)
      if (oldParentRel == newParentRel) {
        val renamedUri = DocumentsContract.renameDocument(resolver, oldUri, newName)
          ?: return RpcResults.ioError(oldPath, "SAF rename returned null")
        invalidateCache(root.treeId)
        val finalPath = "${root.virtualRoot}/$newRel"
        // Touch uri query so provider settles
        queryDisplayName(renamedUri)
        RpcResults.ok(JSONObject().put("path", finalPath))
      } else {
        val srcParentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, entry.parentDocId)
        val dstParentDocId = ensureDirectoryPath(root, newParentRel)
          ?: return RpcResults.ioError(newPath, "Could not create destination folder")
        val dstParentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, dstParentDocId)
        var movedUri = DocumentsContract.moveDocument(resolver, oldUri, srcParentUri, dstParentUri)
          ?: return RpcResults.ioError(oldPath, "SAF move returned null")
        if (entry.name != newName) {
          movedUri = DocumentsContract.renameDocument(resolver, movedUri, newName) ?: movedUri
        }
        invalidateCache(root.treeId)
        queryDisplayName(movedUri)
        RpcResults.ok(JSONObject().put("path", "${root.virtualRoot}/$newRel"))
      }
    } catch (ex: Exception) {
      RpcResults.ioError(oldPath, ex.message ?: ex.toString())
    }
  }

  private fun trashPath(targetPath: String): JSONObject {
    val active = activeRoot
    val root = findRootForPath(targetPath)
      ?: return if (active != null) RpcResults.pathEscape(targetPath, active) else RpcResults.notFound(targetPath)
    val rel = PathConfinement.relativeInsideRoot(root.virtualRoot, targetPath)
      ?: return RpcResults.pathEscape(targetPath, root.virtualRoot)
    if (rel.isEmpty()) return RpcResults.ioError(targetPath, "Cannot trash workspace root")

    val entry = resolveEntry(root, rel, useCache = false) ?: return RpcResults.notFound(targetPath)
    val docUri = DocumentsContract.buildDocumentUriUsingTree(Uri.parse(root.treeUri), entry.docId)
    return try {
      if (!entry.isDirectory) {
        val bytes = readAllBytes(docUri)
        storage.copyToTrashBackup(entry.name, bytes)
      }
      val deleted = DocumentsContract.deleteDocument(resolver, docUri)
      invalidateCache(root.treeId)
      if (deleted) RpcResults.ok(null) else RpcResults.ioError(targetPath, "Delete returned false")
    } catch (ex: Exception) {
      RpcResults.ioError(targetPath, ex.message ?: ex.toString())
    }
  }

  private fun search(rootPath: String, query: String, options: JSONObject?): JSONObject {
    val trimmed = query.trim()
    if (trimmed.isEmpty()) return RpcResults.ok(JSONArray())
    val record = rootsByVirtual[rootPath] ?: return RpcResults.notFound(rootPath)

    val caseSensitive = options?.optBoolean("caseSensitive", false) ?: false
    val maxResults = options?.optInt("maxResults", 200) ?: 200
    val needle = if (caseSensitive) trimmed else trimmed.lowercase()

    // Ensure cache is populated
    if (!entryCacheByTree.containsKey(record.treeId)) {
      listTree(rootPath)
    }
    val cache = entryCacheByTree[record.treeId] ?: return RpcResults.ok(JSONArray())
    val treeUri = Uri.parse(record.treeUri)
    val matches = JSONArray()

    for ((rel, entry) in cache.entries.sortedBy { it.key }) {
      if (matches.length() >= maxResults) break
      if (entry.isDirectory || entry.size > MAX_SEARCH_BYTES) continue
      try {
        val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, entry.docId)
        val content = String(readAllBytes(docUri), Charsets.UTF_8)
        if (content.contains('\u0000')) continue
        val lines = content.split(Regex("""\r?\n"""))
        for (i in lines.indices) {
          if (matches.length() >= maxResults) break
          val lineText = lines[i]
          val hay = if (caseSensitive) lineText else lineText.lowercase()
          val col = hay.indexOf(needle)
          if (col >= 0) {
            matches.put(JSONObject().apply {
              put("filePath", "${record.virtualRoot}/$rel")
              put("relativePath", rel)
              put("line", i + 1)
              put("column", col + 1)
              put("preview", lineText.trimEnd().take(220))
            })
          }
        }
      } catch (_: Exception) {
        // Skip unreadable file
      }
    }
    return RpcResults.ok(matches)
  }

  private fun listBacklinks(rootPath: String, filePath: String): JSONObject {
    val record = rootsByVirtual[rootPath] ?: return RpcResults.notFound(rootPath)
    val targetRel = PathConfinement.relativeInsideRoot(record.virtualRoot, filePath)
      ?: return RpcResults.pathEscape(filePath, record.virtualRoot)
    val targetNoExt = targetRel.replace(Regex("""\.(md|markdown)$""", RegexOption.IGNORE_CASE), "")
    val targetBaseNoExt = targetNoExt.substringAfterLast('/')

    if (!entryCacheByTree.containsKey(record.treeId)) {
      listTree(rootPath)
    }
    val cache = entryCacheByTree[record.treeId] ?: return RpcResults.ok(JSONArray())
    val treeUri = Uri.parse(record.treeUri)
    val out = JSONArray()

    for ((rel, entry) in cache.entries.sortedBy { it.key }) {
      if (entry.isDirectory || rel == targetRel) continue
      if (!rel.endsWith(".md", ignoreCase = true) && !rel.endsWith(".markdown", ignoreCase = true)) {
        continue
      }
      if (entry.size > MAX_SEARCH_BYTES) continue
      try {
        val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, entry.docId)
        val content = String(readAllBytes(docUri), Charsets.UTF_8)
        for ((target, lineNo, preview) in PathConfinement.extractWikilinks(content)) {
          val normTarget = target.trim()
            .replace('\\', '/')
            .trimStart('/')
            .replace(Regex("""\.(md|markdown)$""", RegexOption.IGNORE_CASE), "")
          val matches = normTarget.equals(targetNoExt, ignoreCase = true) ||
            (!normTarget.contains('/') && normTarget.equals(targetBaseNoExt, ignoreCase = true))
          if (matches) {
            out.put(JSONObject().apply {
              put("filePath", "${record.virtualRoot}/$rel")
              put("line", lineNo)
              put("text", preview)
            })
          }
        }
      } catch (_: Exception) {
        // Skip unreadable file
      }
    }
    return RpcResults.ok(out)
  }

  private fun resolveEntry(
    record: SafRootRecord,
    relPath: String,
    useCache: Boolean = true,
  ): SafEntry? {
    val cleanRel = PathConfinement.normalizePosixPath(relPath).trimStart('/')
    if (cleanRel.isEmpty() || cleanRel == ".") return null
    val cache = entryCacheByTree.getOrPut(record.treeId) { ConcurrentHashMap() }
    if (useCache) {
      cache[cleanRel]?.let { return it }
    }

    val treeUri = Uri.parse(record.treeUri)
    var currentDocId = DocumentsContract.getTreeDocumentId(treeUri)
    val segments = cleanRel.split('/')
    var builtRel = ""
    var found: SafEntry? = null

    for (idx in segments.indices) {
      val seg = segments[idx]
      builtRel = if (builtRel.isEmpty()) seg else "$builtRel/$seg"
      val children = try {
        queryChildren(treeUri, currentDocId)
      } catch (_: Exception) {
        return null
      }
      var matched: SafEntry? = null
      for (child in children) {
        val childRel = if (idx == 0) child.name else "${builtRel.substringBeforeLast('/')}/${child.name}"
        cache[childRel] = child
        if (child.name == seg) {
          matched = child
        }
      }
      if (matched == null) return null
      if (idx == segments.lastIndex) {
        found = matched
      } else {
        if (!matched.isDirectory) return null
        currentDocId = matched.docId
      }
    }
    return found
  }

  private fun ensureDirectoryPath(record: SafRootRecord, relDir: String): String? {
    val treeUri = Uri.parse(record.treeUri)
    var currentDocId = DocumentsContract.getTreeDocumentId(treeUri)
    if (relDir.isBlank()) return currentDocId

    for (seg in relDir.split('/').filter { it.isNotEmpty() && it != "." }) {
      val existing = queryChildren(treeUri, currentDocId).firstOrNull { it.name == seg }
      currentDocId = if (existing != null) {
        if (!existing.isDirectory) return null
        existing.docId
      } else {
        val parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, currentDocId)
        val createdUri = DocumentsContract.createDocument(
          resolver,
          parentUri,
          Document.MIME_TYPE_DIR,
          seg,
        ) ?: return null
        DocumentsContract.getDocumentId(createdUri)
      }
    }
    return currentDocId
  }

  private fun ensureAndCreateFile(record: SafRootRecord, relPath: String): SafEntry? {
    val cleanRel = PathConfinement.normalizePosixPath(relPath).trimStart('/')
    val parentRel = cleanRel.substringBeforeLast('/', "")
    val fileName = cleanRel.substringAfterLast('/')
    val parentDocId = ensureDirectoryPath(record, parentRel) ?: return null
    val treeUri = Uri.parse(record.treeUri)
    val parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId)
    val mime = PathConfinement.mimeTypeForFileName(fileName)
    val createdUri = DocumentsContract.createDocument(resolver, parentUri, mime, fileName)
      ?: return null
    val createdDocId = DocumentsContract.getDocumentId(createdUri)
    return SafEntry(
      docId = createdDocId,
      parentDocId = parentDocId,
      name = fileName,
      isDirectory = false,
      size = 0L,
      lastModified = System.currentTimeMillis(),
      mimeType = mime,
    )
  }

  private fun queryChildren(treeUri: Uri, parentDocId: String): List<SafEntry> {
    val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
    val out = ArrayList<SafEntry>()
    resolver.query(childrenUri, DOC_PROJECTION, null, null, null)?.use { cursor ->
      val idxId = cursor.getColumnIndexOrThrow(Document.COLUMN_DOCUMENT_ID)
      val idxName = cursor.getColumnIndexOrThrow(Document.COLUMN_DISPLAY_NAME)
      val idxMime = cursor.getColumnIndexOrThrow(Document.COLUMN_MIME_TYPE)
      val idxSize = cursor.getColumnIndex(Document.COLUMN_SIZE)
      val idxMod = cursor.getColumnIndex(Document.COLUMN_LAST_MODIFIED)

      while (cursor.moveToNext()) {
        val docId = cursor.getString(idxId) ?: continue
        val name = cursor.getString(idxName) ?: continue
        val mime = cursor.getString(idxMime) ?: "application/octet-stream"
        val size = if (idxSize >= 0 && !cursor.isNull(idxSize)) cursor.getLong(idxSize) else 0L
        val mod = if (idxMod >= 0 && !cursor.isNull(idxMod)) cursor.getLong(idxMod) else 0L
        out.add(
          SafEntry(
            docId = docId,
            parentDocId = parentDocId,
            name = name,
            isDirectory = mime == Document.MIME_TYPE_DIR,
            size = size,
            lastModified = mod,
            mimeType = mime,
          ),
        )
      }
    }
    return out
  }

  private fun queryDisplayName(uri: Uri): String? {
    return try {
      resolver.query(uri, arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { c ->
        if (c.moveToFirst()) c.getString(0) else null
      }
    } catch (_: Exception) {
      null
    }
  }

  private fun queryLastModified(uri: Uri): Long {
    return try {
      resolver.query(uri, arrayOf(Document.COLUMN_LAST_MODIFIED), null, null, null)?.use { c ->
        if (c.moveToFirst() && !c.isNull(0)) c.getLong(0) else System.currentTimeMillis()
      } ?: System.currentTimeMillis()
    } catch (_: Exception) {
      System.currentTimeMillis()
    }
  }

  private fun readAllBytes(uri: Uri): ByteArray {
    val stream = resolver.openInputStream(uri)
      ?: throw IllegalStateException("Cannot open input stream for $uri")
    return stream.use { input ->
      val buffer = ByteArrayOutputStream()
      input.copyTo(buffer)
      buffer.toByteArray()
    }
  }

  private fun writeBytes(uri: Uri, bytes: ByteArray) {
    val stream = try {
      resolver.openOutputStream(uri, "rwt")
    } catch (_: Exception) {
      resolver.openOutputStream(uri, "wt")
    } ?: throw IllegalStateException("Cannot open output stream for $uri")
    stream.use { out ->
      out.write(bytes)
      out.flush()
    }
  }

  private fun invalidateCache(treeId: String) {
    entryCacheByTree.remove(treeId)
  }

  private fun sortNodes(nodes: MutableList<TreeNodeBuild>) {
    nodes.sortWith(
      Comparator { a, b ->
        if (a.isDirectory != b.isDirectory) {
          if (a.isDirectory) -1 else 1
        } else {
          a.name.lowercase().compareTo(b.name.lowercase())
        }
      },
    )
  }

  private fun nodesToJson(nodes: List<TreeNodeBuild>): JSONArray {
    val arr = JSONArray()
    for (node in nodes) {
      val obj = JSONObject().apply {
        put("name", node.name)
        put("path", node.path)
        put("relativePath", node.relativePath)
        put("kind", if (node.isDirectory) "directory" else "file")
        if (node.isDirectory) {
          put("children", nodesToJson(node.children))
        }
      }
      arr.put(obj)
    }
    return arr
  }
}
