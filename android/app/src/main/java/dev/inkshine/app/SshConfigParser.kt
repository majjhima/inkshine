package dev.inkshine.app

data class ParsedSshHostEntry(
  val name: String,
  val hostName: String,
  val user: String,
  val port: Int,
  val identityFile: String?,
  val proxyJump: String?,
)

data class ParsedSshTarget(
  val host: String,
  val port: Int,
  val username: String,
)

object SshConfigParser {
  private data class MutableBlock(
    val patterns: List<String>,
    var hostName: String? = null,
    var user: String? = null,
    var port: Int? = null,
    var identityFile: String? = null,
    var proxyJump: String? = null,
  )

  fun parseSshTarget(
    rawTarget: String,
    defaultUser: String = "",
    defaultPort: Int = 22,
  ): ParsedSshTarget {
    var trimmed = rawTarget.trim()
    if (trimmed.startsWith("ssh://", ignoreCase = true)) {
      trimmed = trimmed.substring(6).trim().trimEnd('/')
    }
    var username = defaultUser.trim()
    val atIdx = trimmed.lastIndexOf('@')
    val hostPortPart = if (atIdx > 0) {
      username = trimmed.substring(0, atIdx).trim()
      trimmed.substring(atIdx + 1).trim()
    } else {
      trimmed
    }

    if (hostPortPart.startsWith("[")) {
      val closeBracket = hostPortPart.indexOf(']')
      if (closeBracket > 1) {
        val ipv6 = hostPortPart.substring(1, closeBracket)
        val rest = hostPortPart.substring(closeBracket + 1)
        val parsedPort = if (rest.startsWith(":")) {
          rest.substring(1).toIntOrNull()?.takeIf { it in 1..65535 } ?: defaultPort
        } else {
          defaultPort
        }
        return ParsedSshTarget(host = ipv6, port = parsedPort, username = username)
      }
    }

    val firstColon = hostPortPart.indexOf(':')
    val lastColon = hostPortPart.lastIndexOf(':')
    if (firstColon > 0 && firstColon == lastColon) {
      val maybePort = hostPortPart.substring(lastColon + 1).toIntOrNull()
      if (maybePort != null && maybePort in 1..65535) {
        return ParsedSshTarget(
          host = hostPortPart.substring(0, lastColon).trim(),
          port = maybePort,
          username = username,
        )
      }
    }

    return ParsedSshTarget(
      host = hostPortPart,
      port = defaultPort.coerceIn(1, 65535),
      username = username,
    )
  }

  fun parseConfig(configText: String): List<ParsedSshHostEntry> {
    val blocks = ArrayList<MutableBlock>()
    var currentBlock: MutableBlock? = null
    var activeMatchUnsupported = false

    for (rawLine in configText.lineSequence()) {
      val line = stripCommentOutsideQuotes(rawLine).trim()
      if (line.isEmpty()) continue

      val (keyRaw, valRaw) = splitDirective(line) ?: continue
      val key = keyRaw.lowercase()
      val value = valRaw.trim()
      if (value.isEmpty()) continue

      if (key == "match") {
        // Ignore Match blocks so conditional directives do not bleed into concrete Host entries.
        currentBlock = null
        activeMatchUnsupported = true
        continue
      }

      if (key == "host") {
        activeMatchUnsupported = false
        val patterns = tokenizeValues(value)
        currentBlock = MutableBlock(patterns = patterns).also { blocks.add(it) }
        continue
      }

      if (activeMatchUnsupported) continue

      val targetBlock = currentBlock ?: MutableBlock(patterns = listOf("*")).also {
        blocks.add(it)
        currentBlock = it
      }

      when (key) {
        "hostname" -> if (targetBlock.hostName == null) targetBlock.hostName = unquote(value)
        "user" -> if (targetBlock.user == null) targetBlock.user = unquote(value)
        "port" -> {
          val p = unquote(value).toIntOrNull()
          if (p != null && p in 1..65535 && targetBlock.port == null) {
            targetBlock.port = p
          }
        }
        "identityfile" -> if (targetBlock.identityFile == null) {
          targetBlock.identityFile = unquote(value)
        }
        "proxyjump" -> if (targetBlock.proxyJump == null) {
          val cleaned = unquote(value)
          targetBlock.proxyJump = if (cleaned.equals("none", ignoreCase = true)) "" else cleaned
        }
      }
    }

    val concreteAliases = ArrayList<String>()
    val byAlias = LinkedHashMap<String, MutableBlock>()

    for (block in blocks) {
      for (pattern in block.patterns) {
        if (!hasWildcard(pattern) && !pattern.startsWith("!")) {
          if (!byAlias.containsKey(pattern)) {
            concreteAliases.add(pattern)
            byAlias[pattern] = block
          }
        }
      }
    }

    val results = ArrayList<ParsedSshHostEntry>(concreteAliases.size)
    for (alias in concreteAliases) {
      var hostName: String? = null
      var user: String? = null
      var port: Int? = null
      var identityFile: String? = null
      var proxyJump: String? = null

      // Match specific (non-wildcard) Host blocks first, then wildcard/global blocks in file order.
      val orderedBlocks = blocks.sortedBy { block ->
        if (block.patterns.any { !hasWildcard(it) && !it.startsWith("!") }) 0 else 1
      }
      for (block in orderedBlocks) {
        if (!matchesHostPatterns(alias, block.patterns)) continue
        if (hostName == null && block.hostName != null) {
          hostName = block.hostName!!.replace("%h", alias)
        }
        if (user == null && block.user != null) user = block.user
        if (port == null && block.port != null) port = block.port
        if (identityFile == null && block.identityFile != null) identityFile = block.identityFile
        if (proxyJump == null && block.proxyJump != null) proxyJump = block.proxyJump
      }

      val resolvedProxy = proxyJump?.takeIf { it.isNotBlank() }
      results.add(
        ParsedSshHostEntry(
          name = alias,
          hostName = (hostName ?: alias).trim(),
          user = user?.trim() ?: "",
          port = (port ?: 22).coerceIn(1, 65535),
          identityFile = identityFile?.trim()?.takeIf { it.isNotEmpty() },
          proxyJump = resolvedProxy,
        ),
      )
    }

    return results
  }

  private fun hasWildcard(pattern: String): Boolean = pattern.contains('*') || pattern.contains('?')

  private fun matchesHostPatterns(host: String, patterns: List<String>): Boolean {
    var matchedPositive = false
    for (pattern in patterns) {
      if (pattern.startsWith("!")) {
        val negated = pattern.substring(1)
        if (globMatches(host, negated)) return false
      } else if (globMatches(host, pattern)) {
        matchedPositive = true
      }
    }
    return matchedPositive
  }

  private fun globMatches(text: String, pattern: String): Boolean {
    val regex = StringBuilder("^")
    for (ch in pattern) {
      when (ch) {
        '*' -> regex.append(".*")
        '?' -> regex.append('.')
        else -> regex.append(Regex.escape(ch.toString()))
      }
    }
    regex.append('$')
    return Regex(regex.toString()).matches(text)
  }

  private fun stripCommentOutsideQuotes(line: String): String {
    var inQuotes = false
    val sb = StringBuilder(line.length)
    for (ch in line) {
      if (ch == '"') {
        inQuotes = !inQuotes
        sb.append(ch)
      } else if (ch == '#' && !inQuotes) {
        break
      } else {
        sb.append(ch)
      }
    }
    return sb.toString()
  }

  private fun splitDirective(line: String): Pair<String, String>? {
    var i = 0
    while (i < line.length && !line[i].isWhitespace() && line[i] != '=') {
      i += 1
    }
    if (i == 0 || i >= line.length) return null
    val key = line.substring(0, i)
    var j = i
    while (j < line.length && line[j].isWhitespace()) j += 1
    if (j < line.length && line[j] == '=') {
      j += 1
      while (j < line.length && line[j].isWhitespace()) j += 1
    }
    if (j >= line.length) return null
    return key to line.substring(j)
  }

  private fun tokenizeValues(raw: String): List<String> {
    val tokens = ArrayList<String>()
    val current = StringBuilder()
    var inQuotes = false
    for (ch in raw) {
      when {
        ch == '"' -> inQuotes = !inQuotes
        ch.isWhitespace() && !inQuotes -> {
          if (current.isNotEmpty()) {
            tokens.add(current.toString())
            current.setLength(0)
          }
        }
        else -> current.append(ch)
      }
    }
    if (current.isNotEmpty()) tokens.add(current.toString())
    return tokens
  }

  private fun unquote(raw: String): String {
    val trimmed = raw.trim()
    return if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
      trimmed.substring(1, trimmed.length - 1)
    } else {
      trimmed
    }
  }
}
