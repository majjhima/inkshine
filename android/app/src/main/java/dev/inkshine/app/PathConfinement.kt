package dev.inkshine.app

import java.security.MessageDigest

object PathConfinement {
  private val IMAGE_MIME_MAP = mapOf(
    "png" to "image/png",
    "jpg" to "image/jpeg",
    "jpeg" to "image/jpeg",
    "gif" to "image/gif",
    "webp" to "image/webp",
    "svg" to "image/svg+xml",
    "avif" to "image/avif",
    "bmp" to "image/bmp",
    "ico" to "image/x-icon",
  )

  private val WIKILINK_REGEX = Regex("""!?\[\[([^\]\n]+)\]\]""")

  fun normalizePosixPath(raw: String): String {
    val slashed = raw.replace('\\', '/').trim()
    if (slashed.isEmpty()) return ""
    val isAbs = slashed.startsWith("/")
    val parts = ArrayList<String>()
    for (seg in slashed.split('/')) {
      if (seg.isEmpty() || seg == ".") continue
      if (seg == "..") {
        if (parts.isNotEmpty() && parts.last() != "..") {
          parts.removeAt(parts.size - 1)
        } else if (!isAbs) {
          parts.add("..")
        }
      } else {
        parts.add(seg)
      }
    }
    if (parts.isEmpty()) return if (isAbs) "/" else "."
    return if (isAbs) "/${parts.joinToString("/")}" else parts.joinToString("/")
  }

  /**
   * Resolves [targetPath] inside [rootPath] and returns the normalized relative POSIX path
   * (or "" when [targetPath] equals [rootPath]), or null if it escapes outside [rootPath].
   */
  fun relativeInsideRoot(rootPath: String, targetPath: String): String? {
    val normRoot = normalizePosixPath(rootPath).trimEnd('/').ifEmpty { "/" }
    val rawCandidate = if (targetPath.startsWith("/")) {
      targetPath
    } else {
      "$normRoot/$targetPath"
    }
    val normTarget = normalizePosixPath(rawCandidate)
    if (normTarget == normRoot) return ""
    val prefix = if (normRoot == "/") "/" else "$normRoot/"
    if (!normTarget.startsWith(prefix)) return null
    val rel = normTarget.removePrefix(prefix)
    if (rel == ".." || rel.startsWith("../")) return null
    return rel
  }

  /**
   * Confines a Markdown-relative [assetRel] path inside the directory containing [docPath]
   * (and inside [rootPath] when provided), matching desktop `confinePath(dirname(doc), asset)`.
   */
  fun resolveAssetInsideDocDir(
    rootPath: String?,
    docPath: String,
    assetRel: String,
  ): String? {
    if (assetRel.isBlank() || assetRel.startsWith("/")) return null
    val normDoc = normalizePosixPath(docPath)
    val lastSlash = normDoc.lastIndexOf('/')
    val docDir = if (lastSlash > 0) normDoc.substring(0, lastSlash) else "/"
    val relFromDocDir = relativeInsideRoot(docDir, assetRel) ?: return null
    val resolvedAsset = if (docDir == "/") "/$relFromDocDir" else "$docDir/$relFromDocDir"
    if (rootPath != null && relativeInsideRoot(rootPath, resolvedAsset) == null) {
      return null
    }
    return resolvedAsset
  }

  fun mimeTypeForFileName(fileName: String): String {
    val dot = fileName.lastIndexOf('.')
    val ext = if (dot >= 0) fileName.substring(dot + 1).lowercase() else ""
    return IMAGE_MIME_MAP[ext] ?: when (ext) {
      "md", "markdown" -> "text/markdown"
      "json" -> "application/json"
      "html", "htm" -> "text/html"
      "css" -> "text/css"
      "js", "mjs", "cjs" -> "text/javascript"
      "txt", "log", "ts", "tsx", "jsx", "svelte", "kt", "kts", "java", "py", "rs", "toml", "yaml", "yml" -> "text/plain"
      else -> "application/octet-stream"
    }
  }

  fun isImageExtension(fileName: String): Boolean {
    val dot = fileName.lastIndexOf('.')
    val ext = if (dot >= 0) fileName.substring(dot + 1).lowercase() else ""
    return IMAGE_MIME_MAP.containsKey(ext)
  }

  fun sha256Hex(bytes: ByteArray): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
    return digest.joinToString("") { "%02x".format(it) }
  }

  fun sha256Hex(text: String): String = sha256Hex(text.toByteArray(Charsets.UTF_8))

  /**
   * Extracts `[[target]]` / `[[target|alias]]` / `[[target#heading]]` references per line,
   * skipping inline backtick spans and returning `(target, lineNumber1Based, linePreview)`.
   */
  fun extractWikilinks(content: String): List<Triple<String, Int, String>> {
    val results = ArrayList<Triple<String, Int, String>>()
    val lines = content.split('\n')
    for (idx in lines.indices) {
      val lineText = lines[idx].trimEnd('\r')
      if (!lineText.contains("[[")) continue
      val cleaned = stripInlineCode(lineText)
      for (match in WIKILINK_REGEX.findAll(cleaned)) {
        val inner = match.groupValues[1].trim()
        if (inner.isEmpty()) continue
        val beforePipe = inner.substringBefore('|').substringBefore('#').trim()
        if (beforePipe.isNotEmpty()) {
          results.add(Triple(beforePipe, idx + 1, lineText.trim().take(200)))
        }
      }
    }
    return results
  }

  private fun stripInlineCode(line: String): String {
    if (!line.contains('`')) return line
    val sb = StringBuilder(line.length)
    var inCode = false
    for (ch in line) {
      if (ch == '`') {
        inCode = !inCode
        sb.append(' ')
      } else {
        sb.append(if (inCode) ' ' else ch)
      }
    }
    return sb.toString()
  }
}
