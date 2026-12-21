package dev.inkshine.app

import android.content.Context
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

class WebBridge(
  private val context: Context,
  private val webView: WebView,
  val storage: LocalAppStorage,
  val safBackend: SafWorkspaceBackend,
  val termuxController: TermuxController,
  val sshKeyStore: SshKeyStore,
  val sshKeyAgent: SshKeyAgent,
  val sshTunnelController: SshTunnelController,
  private val hostCallbacks: HostUiCallbacks,
) {
  data class PickedFileData(
    val name: String,
    val bytes: ByteArray,
  )

  interface HostUiCallbacks {
    suspend fun pickSafFolder(): String?
    suspend fun pickSafFile(): String?
    suspend fun pickSshKeyFile(): PickedFileData?
    suspend fun pickSshConfigFile(): PickedFileData?
    suspend fun requestTermuxPermission(): Boolean
    fun openExternalUrl(url: String)
    fun closeActivity()
    fun updateSystemBars(isLight: Boolean, surfaceColorHex: String)
  }

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val configLock = Any()
  @Volatile private var destroyed = false

  @Volatile private var connectionConfig: StoredConnectionConfig = storage.loadConnectionConfig()
  @Volatile private var httpBackend: HttpHostBackend? = null
  @Volatile private var connectionStatus: String = "connected"
  @Volatile private var connectionDetail: String? = null
  @Volatile private var currentSettings: JSONObject = storage.loadSettings()
  @Volatile private var initialFilesToOpen: List<String> = emptyList()
  @Volatile private var initialSafeInsets: JSONObject = JSONObject().apply {
    put("top", 0)
    put("bottom", 0)
    put("left", 0)
    put("right", 0)
  }

  init {
    if (connectionConfig.mode == "local-saf") {
      // Restore most recently opened accessible SAF folder
      val lastSaf = storage.loadKnownWorkspaces()
        .mapNotNull { it.optString("path").takeIf { p -> p.startsWith("/saf/") } }
        .firstOrNull { safBackend.isTreeAccessible(it) }
      if (lastSaf != null) {
        safBackend.setActiveWorkspaceRoot(lastSaf)
      }
      connectionStatus = "connected"
    } else {
      connectionStatus = "disconnected"
    }
  }

  fun setInitialLaunchFiles(files: List<String>) {
    initialFilesToOpen = files
  }

  fun updateSafeAreaInsets(topDp: Int, bottomDp: Int, leftDp: Int, rightDp: Int) {
    val obj = JSONObject().apply {
      put("top", topDp)
      put("bottom", bottomDp)
      put("left", leftDp)
      put("right", rightDp)
    }
    initialSafeInsets = obj
    emitEvent("safe-area-insets", obj)
  }

  fun onAppResume() {
    val cfg = connectionConfig
    when (cfg.mode) {
      "termux" -> scope.launch {
        val current = httpBackend
        if (current != null && current.checkHealth()) {
          current.reconnectEventsNow()
        } else {
          connectTermuxInternal(autoStart = true)
        }
      }
      "ssh" -> scope.launch {
        val current = httpBackend
        if (current != null && current.checkHealth()) {
          current.reconnectEventsNow()
        } else if (connectionStatus == "connected") {
          httpBackend?.close()
          httpBackend = null
          connectionStatus = "disconnected"
          connectionDetail = "SSH session ended while app was in background. Tap Connect to resume."
          emitConnectionState()
        }
      }
      "remote" -> scope.launch {
        httpBackend?.reconnectEventsNow()
      }
    }
  }

  fun onAppConfigurationChanged() {
    val palette = currentActivePalette()
    hostCallbacks.updateSystemBars(
      palette.optString("mode") == "light",
      palette.optString("surface", "#21252b"),
    )
    emitEvent("theme-changed", palette)
  }

  fun triggerFlush() {
    emitEvent("flush", JSONObject.NULL)
  }

  fun openPathsInUi(paths: List<String>) {
    if (paths.isEmpty()) return
    val arr = JSONArray()
    paths.forEach { arr.put(it) }
    emitEvent("open-paths", arr)
  }

  fun openAssetStream(docPath: String, relativeAsset: String): HostAssetResponse? {
    return activeBackend().openAssetStream(docPath, relativeAsset)
  }

  fun destroy() {
    destroyed = true
    sshKeyAgent.lockAll()
    termuxController.stopBootstrapServer()
    httpBackend?.close()
    httpBackend = null
    scope.cancel()
  }

  private fun activeBackend(): HostBackend {
    val http = httpBackend
    return if (connectionConfig.mode != "local-saf" && http != null) http else safBackend
  }

  @JavascriptInterface
  fun getInitialContextJson(): String {
    val root = activeBackend().getWorkspaceRoot()
    val windowKey = if (root != null) {
      "ws-${PathConfinement.sha256Hex(root).take(12)}"
    } else {
      "empty-default"
    }
    val filesArr = JSONArray()
    initialFilesToOpen.forEach { filesArr.put(it) }

    val appVersion = runCatching {
      @Suppress("DEPRECATION")
      context.packageManager.getPackageInfo(context.packageName, 0).versionName
    }.getOrNull()?.takeIf { it.isNotBlank() }

    return JSONObject().apply {
      put("windowKey", windowKey)
      put("workspaceRoot", root ?: JSONObject.NULL)
      put("initialFiles", filesArr)
      put("safeAreaInsets", initialSafeInsets)
      if (appVersion != null) {
        put("appVersion", appVersion)
      }
    }.toString()
  }

  @JavascriptInterface
  fun invoke(requestId: String, method: String, paramsJson: String) {
    scope.launch {
      try {
        val params = if (paramsJson.isBlank()) JSONObject() else JSONObject(paramsJson)
        val result = dispatchMethod(method, params)
        sendCallback(requestId, ok = true, payloadJson = serializeJsonValue(result))
      } catch (ex: Exception) {
        sendCallback(requestId, ok = false, payloadJson = JSONObject.quote(ex.message ?: ex.toString()))
      }
    }
  }

  private suspend fun dispatchMethod(method: String, params: JSONObject): Any? {
    return when (method) {
      "settings.load" -> {
        val loaded = storage.loadSettings()
        currentSettings = loaded
        RpcResults.ok(loaded)
      }
      "settings.save" -> {
        val next = params.optJSONObject("settings") ?: JSONObject()
        val saved = storage.saveSettings(next)
        currentSettings = saved
        RpcResults.ok(saved)
      }
      "settings.loadWindowSession" -> {
        val wk = params.optString("windowKey")
        RpcResults.ok(storage.loadWindowSession(wk))
      }
      "settings.saveWindowSession" -> {
        val session = params.optJSONObject("session")
        if (session == null) {
          RpcResults.validationError("Missing session")
        } else {
          storage.saveWindowSession(session)
          RpcResults.ok(null)
        }
      }
      "theme.getActive" -> {
        val palette = currentActivePalette()
        hostCallbacks.updateSystemBars(
          palette.optString("mode") == "light",
          palette.optString("surface", "#21252b"),
        )
        palette
      }
      "window.close" -> {
        hostCallbacks.closeActivity()
        null
      }
      "window.flushed" -> null
      "window.openFolderDialog" -> {
        if (connectionConfig.mode != "local-saf") {
          null
        } else {
          hostCallbacks.pickSafFolder()
        }
      }
      "window.openFileDialog" -> hostCallbacks.pickSafFile()
      "window.openExternalUrl" -> {
        val url = params.optString("url")
        if (url.isNotBlank()) hostCallbacks.openExternalUrl(url)
        null
      }
      "workspaces.list" -> listWorkspacesForActiveMode()
      "workspaces.forget" -> {
        val fp = params.optString("folderPath")
        if (connectionConfig.mode == "local-saf" || httpBackend == null) {
          storage.forgetWorkspace(fp)
          RpcResults.ok(null)
        } else {
          httpBackend!!.invokeRpc(method, params)
        }
      }
      "connection.getState" -> buildConnectionStateJson()
      "connection.getTermuxSetupCommand" -> termuxController.getOrCreateSetupCommand()
      "connection.requestTermuxPermission" -> {
        val granted = hostCallbacks.requestTermuxPermission()
        emitConnectionState()
        granted
      }
      "connection.openTermuxApp" -> {
        termuxController.openTermuxApp()
        null
      }
      "connection.useLocalSaf" -> {
        httpBackend?.close()
        httpBackend = null
        connectionConfig = connectionConfig.copy(mode = "local-saf")
        storage.saveConnectionConfig(connectionConfig)
        connectionStatus = "connected"
        connectionDetail = null
        val state = buildConnectionStateJson()
        emitConnectionState()
        RpcResults.ok(state)
      }
      "connection.connectTermux" -> {
        val autoStart = params.optBoolean("autoStart", true)
        connectTermuxInternal(autoStart)
      }
      "connection.connectRemote" -> {
        val rawUrl = params.optString("url")
        val token = params.optString("token").trim()
        connectRemoteInternal(rawUrl, token)
      }
      "connection.listSshProfiles" -> {
        val arr = JSONArray()
        sshKeyStore.listProfiles().forEach { arr.put(it.toJson()) }
        RpcResults.ok(arr)
      }
      "connection.saveSshProfile" -> {
        val profileObj = params.optJSONObject("profile")
          ?: return RpcResults.validationError("Missing SSH profile")
        val host = profileObj.optString("host").trim()
        if (host.isEmpty()) {
          return RpcResults.validationError("SSH host is required")
        }
        val saved = sshKeyStore.saveProfile(
          SshHostProfileRecord(
            id = profileObj.optString("id", ""),
            name = profileObj.optString("name", host),
            host = host,
            port = profileObj.optInt("port", 22),
            username = profileObj.optString("username", ""),
            keyId = profileObj.optString("keyId").takeIf { it.isNotBlank() },
            identityFileHint = profileObj.optString("identityFileHint").takeIf { it.isNotBlank() },
            proxyJump = profileObj.optString("proxyJump").takeIf { it.isNotBlank() },
            workspace = profileObj.optString("workspace").takeIf { it.isNotBlank() },
            remotePlatform = profileObj.optString("remotePlatform", "auto"),
          ),
        )
        RpcResults.ok(saved.toJson())
      }
      "connection.deleteSshProfile" -> {
        val id = params.optString("profileId").trim()
        if (id.isNotEmpty()) sshKeyStore.deleteProfile(id)
        RpcResults.ok(null)
      }
      "connection.listSshKeys" -> {
        val arr = JSONArray()
        sshKeyStore.listKeys().forEach { key ->
          val obj = key.toJson()
          val until = sshKeyAgent.unlockedUntil(key.id)
          obj.put("unlocked", until != null)
          if (until != null && until < Long.MAX_VALUE) {
            obj.put("unlockedUntil", until)
          }
          arr.put(obj)
        }
        RpcResults.ok(arr)
      }
      "connection.importSshKey" -> {
        val picked = hostCallbacks.pickSshKeyFile() ?: return RpcResults.ok(null)
        try {
          val meta = sshKeyStore.importPrivateKey(picked.name, picked.bytes)
          RpcResults.ok(meta.toJson())
        } catch (ex: Exception) {
          RpcResults.validationError(ex.message ?: "Unsupported or invalid SSH private key")
        } finally {
          picked.bytes.fill(0)
        }
      }
      "connection.deleteSshKey" -> {
        val keyId = params.optString("keyId").trim()
        if (keyId.isNotEmpty()) {
          sshKeyAgent.lockKey(keyId)
          sshKeyStore.deleteKey(keyId)
        }
        RpcResults.ok(null)
      }
      "connection.getSshAgentStatus" -> RpcResults.ok(sshKeyAgent.statusJson())
      "connection.setSshAgentConfig" -> {
        val cfgObj = params.optJSONObject("config") ?: params
        val ttl = if (cfgObj.has("ttlMinutes") && !cfgObj.isNull("ttlMinutes")) {
          cfgObj.optInt("ttlMinutes")
        } else {
          null
        }
        val lockOnScreenOff = if (cfgObj.has("lockOnScreenOff") && !cfgObj.isNull("lockOnScreenOff")) {
          cfgObj.optBoolean("lockOnScreenOff")
        } else {
          null
        }
        sshKeyAgent.setConfig(ttlMinutes = ttl, lockOnScreenOff = lockOnScreenOff)
        synchronized(configLock) {
          connectionConfig = connectionConfig.copy(
            sshAgentTtlMinutes = sshKeyAgent.getTtlMinutes(),
            sshAgentLockOnScreenOff = sshKeyAgent.isLockOnScreenOff(),
          )
          storage.saveConnectionConfig(connectionConfig)
        }
        RpcResults.ok(sshKeyAgent.statusJson())
      }
      "connection.unlockSshKey" -> {
        val reqObj = params.optJSONObject("request") ?: params
        val keyId = reqObj.optString("keyId").trim()
        if (keyId.isEmpty()) {
          return RpcResults.validationError("SSH key ID is required")
        }
        val meta = sshKeyStore.findKey(keyId) ?: return RpcResults.notFound(keyId)
        val rawKeyBytes = runCatching { sshKeyStore.loadPrivateKeyBytes(keyId) }.getOrNull()
          ?: return RpcResults.notFound(keyId)
        val passphraseBytes = reqObj.optString("passphrase", "")
          .takeIf { it.isNotEmpty() }
          ?.toByteArray(Charsets.UTF_8)
        try {
          val unlocked = sshKeyAgent.unlock(keyId, meta.name, rawKeyBytes, passphraseBytes)
          if (!unlocked) {
            val msg = if (meta.encrypted && passphraseBytes == null) {
              "Passphrase required to unlock SSH key '${meta.name}'."
            } else {
              "Invalid passphrase or unsupported SSH key '${meta.name}'."
            }
            RpcResults.validationError(msg)
          } else {
            RpcResults.ok(sshKeyAgent.statusJson())
          }
        } finally {
          rawKeyBytes.fill(0)
          passphraseBytes?.fill(0)
        }
      }
      "connection.lockSshKey" -> {
        val keyId = params.optString("keyId").trim()
        if (keyId.isNotEmpty()) sshKeyAgent.lockKey(keyId)
        RpcResults.ok(sshKeyAgent.statusJson())
      }
      "connection.lockAllSshKeys" -> {
        sshKeyAgent.lockAll()
        RpcResults.ok(sshKeyAgent.statusJson())
      }
      "connection.importSshConfig" -> {
        val picked = hostCallbacks.pickSshConfigFile()
        if (picked != null) {
          val text = picked.bytes.toString(Charsets.UTF_8)
          sshKeyStore.importSshConfig(text)
        }
        val arr = JSONArray()
        sshKeyStore.listProfiles().forEach { arr.put(it.toJson()) }
        RpcResults.ok(arr)
      }
      "connection.forgetSshKnownHost" -> {
        val host = params.optString("host").trim()
        val port = params.optInt("port", 22).coerceIn(1, 65535)
        if (host.isNotEmpty()) {
          sshKeyStore.forgetKnownHost(host, port)
        }
        RpcResults.ok(null)
      }
      "connection.connectSsh" -> {
        val reqObj = params.optJSONObject("request") ?: params
        connectSshInternal(reqObj)
      }
      "connection.disconnectSsh" -> {
        httpBackend?.close()
        httpBackend = null
        connectionStatus = "disconnected"
        connectionDetail = null
        val state = buildConnectionStateJson()
        emitConnectionState()
        RpcResults.ok(state)
      }
      else -> activeBackend().invokeRpc(method, params)
    }
  }

  private fun listWorkspacesForActiveMode(): Any? {
    val http = httpBackend
    if (connectionConfig.mode != "local-saf" && http != null) {
      return http.invokeRpc("workspaces.list", JSONObject())
    }
    val arr = JSONArray()
    for (item in storage.loadKnownWorkspaces()) {
      val path = item.optString("path")
      if (!path.startsWith("/saf/")) continue
      val entry = JSONObject(item.toString())
      entry.put("exists", safBackend.isTreeAccessible(path))
      arr.put(entry)
    }
    return RpcResults.ok(arr)
  }

  private fun connectTermuxInternal(autoStart: Boolean): JSONObject {
    connectionConfig = connectionConfig.copy(mode = "termux")
    storage.saveConnectionConfig(connectionConfig)
    connectionStatus = "connecting"
    connectionDetail = null
    emitConnectionState()

    if (!autoStart) {
      connectionStatus = "disconnected"
      emitConnectionState()
      return RpcResults.ok(buildConnectionStateJson())
    }

    val (backend, errMsg) = termuxController.startAndVerifyHost(
      port = connectionConfig.termuxPort,
      onExternalEvent = { ev -> emitEvent("external-file", ev) },
      onConnectionLost = { reason ->
        connectionStatus = "error"
        connectionDetail = reason
        emitConnectionState()
      },
    )

    return if (backend != null) {
      httpBackend?.close()
      httpBackend = backend
      connectionStatus = "connected"
      connectionDetail = null
      val state = buildConnectionStateJson()
      emitConnectionState()
      RpcResults.ok(state)
    } else {
      connectionStatus = "error"
      connectionDetail = errMsg ?: "Failed to connect to Termux host"
      emitConnectionState()
      RpcResults.ioError("termux", connectionDetail!!)
    }
  }

  private fun connectRemoteInternal(rawUrl: String, token: String): JSONObject {
    val normalized = TermuxCommandFormatter.normalizeRemoteUrl(rawUrl)
      ?: return RpcResults.validationError("Invalid host URL (expected http:// or https://)")
    if (!TermuxCommandFormatter.isAllowedRemoteUrl(normalized)) {
      return RpcResults.validationError(
        "Android only allows HTTPS host URLs (e.g. Tailscale Serve) or loopback HTTP tunnels (http://127.0.0.1:<port>).",
      )
    }
    if (token.isBlank()) {
      return RpcResults.validationError("Bearer token is required")
    }

    connectionConfig = connectionConfig.copy(
      mode = "remote",
      remoteUrl = normalized,
      remoteToken = token,
    )
    storage.saveConnectionConfig(connectionConfig)
    connectionStatus = "connecting"
    connectionDetail = null
    emitConnectionState()

    val candidate = HttpHostBackend(
      normalized,
      token,
      onExternalEvent = { ev -> emitEvent("external-file", ev) },
      onConnectionLost = { reason ->
        connectionStatus = "error"
        connectionDetail = reason
        emitConnectionState()
      },
    )
    val probe = candidate.invokeRpc("context.getInitial", JSONObject())
    return if (probe is JSONObject && !(probe.optBoolean("ok", true) == false && probe.has("error"))) {
      httpBackend?.close()
      httpBackend = candidate
      candidate.startEventStream()
      connectionStatus = "connected"
      connectionDetail = null
      val state = buildConnectionStateJson()
      emitConnectionState()
      RpcResults.ok(state)
    } else {
      candidate.close()
      val errMsg = (probe as? JSONObject)?.optJSONObject("error")?.let {
        it.optString("cause").ifEmpty { it.optString("_tag") }
      } ?: "Could not reach remote host"
      connectionStatus = "error"
      connectionDetail = errMsg
      emitConnectionState()
      RpcResults.ioError(normalized, errMsg)
    }
  }

  private fun connectSshInternal(req: JSONObject): JSONObject {
    val profileId = req.optString("profileId").trim().takeIf { it.isNotEmpty() }
    val existingProfile = profileId?.let { sshKeyStore.findProfile(it) }

    val rawHost = req.optString("host", existingProfile?.host ?: "").trim()
    val rawPort = if (req.has("port") && req.optInt("port", 0) > 0) {
      req.optInt("port", 22)
    } else {
      existingProfile?.port ?: 22
    }
    val rawUser = req.optString("username", existingProfile?.username ?: "").trim()
    val rawKeyId = req.optString("keyId", existingProfile?.keyId ?: "").trim().takeIf { it.isNotEmpty() }
    val rawProxyJump = req.optString("proxyJump", existingProfile?.proxyJump ?: "").trim().takeIf { it.isNotEmpty() }
    val rawWorkspace = req.optString("workspace", existingProfile?.workspace ?: "").trim().takeIf { it.isNotEmpty() }
    val rawPlatform = req.optString("remotePlatform", existingProfile?.remotePlatform ?: "auto")
    val passphrase = req.optString("passphrase", "").takeIf { it.isNotEmpty() }
    val password = req.optString("password", "").takeIf { it.isNotEmpty() }
    val trustFingerprint = req.optString("trustFingerprint", "").trim().takeIf { it.isNotEmpty() }
    val shouldSaveProfile = req.optBoolean("saveProfile", profileId != null)
    val profileName = req.optString("name", existingProfile?.name ?: rawHost).trim()

    val connectParams = SshConnectParams(
      host = rawHost,
      port = rawPort,
      username = rawUser,
      keyId = rawKeyId,
      proxyJump = rawProxyJump,
      passphrase = passphrase,
      password = password,
      workspace = rawWorkspace,
      remotePlatform = rawPlatform,
      trustFingerprint = trustFingerprint,
    )

    val displayTarget = buildString {
      if (rawUser.isNotEmpty()) append(rawUser).append('@')
      append(rawHost)
      if (rawPort != 22 && !rawHost.contains(':')) append(':').append(rawPort)
    }

    httpBackend?.close()
    httpBackend = null
    connectionConfig = connectionConfig.copy(
      mode = "ssh",
      sshProfileId = profileId ?: "",
      sshTarget = displayTarget,
    )
    storage.saveConnectionConfig(connectionConfig)
    connectionStatus = "connecting"
    connectionDetail = "Connecting via SSH to $displayTarget…"
    emitConnectionState()

    val outcome = sshTunnelController.openSshHostBackend(
      params = connectParams,
      onExternalEvent = { ev -> emitEvent("external-file", ev) },
      onConnectionLost = { reason ->
        httpBackend = null
        connectionStatus = "error"
        connectionDetail = reason
        emitConnectionState()
      },
    )

    val resolvedTarget = if (outcome.effectiveHost.isNotEmpty()) {
      buildString {
        if (outcome.effectiveUsername.isNotEmpty()) append(outcome.effectiveUsername).append('@')
        append(outcome.effectiveHost)
        if (outcome.effectivePort != 22) append(':').append(outcome.effectivePort)
      }
    } else {
      displayTarget
    }

    if (outcome.backend != null) {
      var savedProfileId = profileId
      if (shouldSaveProfile || existingProfile != null) {
        val saved = sshKeyStore.saveProfile(
          SshHostProfileRecord(
            id = existingProfile?.id ?: profileId ?: "",
            name = profileName.ifEmpty { outcome.effectiveHost },
            host = outcome.effectiveHost,
            port = outcome.effectivePort,
            username = outcome.effectiveUsername,
            keyId = rawKeyId,
            identityFileHint = existingProfile?.identityFileHint,
            proxyJump = rawProxyJump,
            workspace = rawWorkspace,
            remotePlatform = rawPlatform,
            lastConnectedAt = System.currentTimeMillis(),
          ),
        )
        savedProfileId = saved.id
      }

      httpBackend = outcome.backend
      connectionConfig = connectionConfig.copy(
        mode = "ssh",
        sshProfileId = savedProfileId ?: "",
        sshTarget = resolvedTarget,
      )
      storage.saveConnectionConfig(connectionConfig)
      connectionStatus = "connected"
      connectionDetail = null
      val state = buildConnectionStateJson()
      emitConnectionState()

      return RpcResults.ok(
        JSONObject().apply {
          put("state", state)
          put("connected", true)
          if (savedProfileId != null) put("profileId", savedProfileId)
        },
      )
    }

    connectionStatus = if (outcome.hostKeyChallenge != null && !outcome.hostKeyChallenge.mismatch) {
      "disconnected"
    } else {
      "error"
    }
    connectionDetail = outcome.errorMessage
    val state = buildConnectionStateJson()
    emitConnectionState()

    return RpcResults.ok(
      JSONObject().apply {
        put("state", state)
        put("connected", false)
        outcome.hostKeyChallenge?.let { put("hostKeyChallenge", it.toJson()) }
        if (outcome.passphraseRequired) put("passphraseRequired", true)
        if (outcome.remoteHostDisabled) put("remoteHostDisabled", true)
        outcome.errorMessage?.let { put("errorMessage", it) }
      },
    )
  }

  private fun currentActivePalette(): JSONObject {
    val pref = currentSettings.optString("theme", "system")
    return ThemeManager.paletteForPreference(pref, ThemeManager.isSystemDark(context))
  }

  private fun buildConnectionStateJson(): JSONObject = JSONObject().apply {
    put("mode", connectionConfig.mode)
    put("status", connectionStatus)
    val url = when (connectionConfig.mode) {
      "termux" -> "http://127.0.0.1:${connectionConfig.termuxPort}"
      "remote" -> connectionConfig.remoteUrl.takeIf { it.isNotBlank() }
      else -> null
    }
    if (url != null) put("serverUrl", url)
    if (connectionConfig.mode == "ssh" && connectionConfig.sshTarget.isNotBlank()) {
      put("sshTarget", connectionConfig.sshTarget)
    }
    connectionDetail?.let { put("detail", it) }
    put("termuxInstalled", termuxController.isTermuxInstalled())
    put("termuxPermissionGranted", termuxController.hasRunCommandPermission())
  }

  private fun emitConnectionState() {
    emitEvent("connection-state", buildConnectionStateJson())
  }

  private fun emitEvent(channel: String, payload: Any?) {
    val json = serializeJsonValue(payload)
    val script =
      "window.__inkshineAndroidEvent && window.__inkshineAndroidEvent(${JSONObject.quote(channel)}, ${JSONObject.quote(json)});"
    evalJs(script)
  }

  private fun sendCallback(requestId: String, ok: Boolean, payloadJson: String) {
    val script =
      "window.__inkshineAndroidCallback && window.__inkshineAndroidCallback(${JSONObject.quote(requestId)}, $ok, ${JSONObject.quote(payloadJson)});"
    evalJs(script)
  }

  private fun evalJs(script: String) {
    if (destroyed) return
    if (Looper.myLooper() == Looper.getMainLooper()) {
      webView.evaluateJavascript(script, null)
    } else {
      webView.post {
        if (!destroyed) {
          webView.evaluateJavascript(script, null)
        }
      }
    }
  }

  private fun serializeJsonValue(value: Any?): String {
    return when (value) {
      null, JSONObject.NULL -> "null"
      is JSONObject, is JSONArray, is Boolean, is Number -> value.toString()
      else -> JSONObject.quote(value.toString())
    }
  }
}
