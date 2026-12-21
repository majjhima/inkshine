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
import java.util.Collections
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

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
    suspend fun authenticateBiometric(title: String, subtitle: String): Boolean
    fun openExternalUrl(url: String)
    fun closeActivity()
    fun updateSystemBars(isLight: Boolean, surfaceColorHex: String)
  }

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val configLock = Any()
  private val sshStateLock = Any()
  private val biometricPromptRequiredKeys = Collections.synchronizedSet(mutableSetOf<String>())
  @Volatile private var destroyed = false

  @Volatile private var connectionConfig: StoredConnectionConfig = storage.loadConnectionConfig()
  @Volatile private var httpBackend: HttpHostBackend? = null
  @Volatile private var connectionStatus: String = "connected"
  @Volatile private var connectionDetail: String? = null
  @Volatile private var lastSshConnectParams: SshConnectParams? = null
  @Volatile private var lastSshProfileId: String? = null
  @Volatile private var lastSshWorkspace: String? = null
  @Volatile private var sshDisconnectIntentional: Boolean = false
  @Volatile private var sshDisconnectReason: String? = null
  @Volatile private var lastBiometricPromptEndedAtMs: Long = 0L
  private val sshReconnectTrigger = AtomicInteger(0)
  private val reconnectInFlight = AtomicBoolean(false)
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
        if (sshDisconnectIntentional || reconnectInFlight.get() || connectionStatus == "connecting") {
          return@launch
        }
        if (System.currentTimeMillis() - lastBiometricPromptEndedAtMs < 1500L) {
          return@launch
        }
        val current = httpBackend
        if (current != null && current.checkHealth()) {
          current.reconnectEventsNow()
        } else {
          var staleToClose: HttpHostBackend? = null
          var shouldEmit = false
          synchronized(sshStateLock) {
            if (
              !sshDisconnectIntentional &&
              !reconnectInFlight.get() &&
              connectionStatus != "connecting" &&
              System.currentTimeMillis() - lastBiometricPromptEndedAtMs >= 1500L
            ) {
              if (httpBackend === current && current != null) {
                lastSshWorkspace = current.getWorkspaceRoot()?.takeIf { it.isNotBlank() } ?: lastSshWorkspace
                httpBackend = null
                staleToClose = current
              }
              if (httpBackend == null && resolveReconnectParams() != null) {
                connectionStatus = "disconnected"
                sshDisconnectReason = "connection-lost"
                connectionDetail = "SSH session ended while app was in background. Reconnect to continue."
                sshReconnectTrigger.incrementAndGet()
                shouldEmit = true
              }
            }
          }
          staleToClose?.close()
          if (shouldEmit) {
            emitConnectionState()
          }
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
    if (connectionConfig.mode == "ssh" && httpBackend == null) {
      return null
    }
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

  fun onScreenOff() {
    if (sshKeyAgent.onScreenOff() > 0) {
      sshKeyStore.listKeys()
        .filter { it.biometricEnabled }
        .forEach { biometricPromptRequiredKeys.add(it.id) }
    }
  }

  private fun agentStatusJson(): JSONObject =
    sshKeyAgent.statusJson(biometricAvailable = sshKeyStore.isBiometricAvailable())

  private fun enrichKeyJson(meta: SshKeyMetadata): JSONObject {
    val obj = meta.toJson()
    val until = sshKeyAgent.unlockedUntil(meta.id)
    obj.put("unlocked", until != null)
    if (until != null && until < Long.MAX_VALUE) {
      obj.put("unlockedUntil", until)
    }
    return obj
  }

  private suspend fun unlockKeyViaBiometric(keyId: String): Pair<Boolean, String?> {
    val meta = sshKeyStore.findKey(keyId) ?: return false to null
    if (!meta.biometricEnabled || !sshKeyStore.hasBiometricKeyBlob(keyId)) {
      return false to null
    }
    if (!sshKeyStore.isBiometricAvailable()) {
      return false to "Biometric or device credential unlock is not available."
    }

    var prompted = false
    if (biometricPromptRequiredKeys.contains(keyId)) {
      prompted = true
      val authed = try {
        hostCallbacks.authenticateBiometric(
          "Unlock SSH key",
          "Authenticate to unlock '${meta.name}'",
        )
      } finally {
        lastBiometricPromptEndedAtMs = System.currentTimeMillis()
      }
      if (!authed) {
        return false to "Biometric authentication canceled."
      }
    }

    var bioBytes: ByteArray? = null
    return try {
      bioBytes = try {
        sshKeyStore.loadBiometricPrivateKeyBytes(keyId)
      } catch (_: BiometricAuthRequiredException) {
        if (prompted) {
          return false to "Biometric authentication required to unlock '${meta.name}'."
        }
        val authed = try {
          hostCallbacks.authenticateBiometric(
            "Unlock SSH key",
            "Authenticate to unlock '${meta.name}'",
          )
        } finally {
          lastBiometricPromptEndedAtMs = System.currentTimeMillis()
        }
        if (!authed) {
          return false to "Biometric authentication canceled."
        }
        sshKeyStore.loadBiometricPrivateKeyBytes(keyId)
      }
      val unlockedBytes = bioBytes
        ?: return false to "Biometric SSH key data is missing for '${meta.name}'."
      val unlocked = sshKeyAgent.unlock(keyId, meta.name, unlockedBytes, null)
      if (!unlocked) {
        return false to "Failed to load biometric SSH key '${meta.name}'."
      }
      biometricPromptRequiredKeys.remove(keyId)
      true to null
    } catch (_: BiometricAuthRequiredException) {
      false to "Biometric authentication required to unlock '${meta.name}'."
    } catch (_: BiometricKeyInvalidatedException) {
      sshKeyStore.disableBiometricUnlock(keyId)
      biometricPromptRequiredKeys.remove(keyId)
      false to "Biometric credentials changed. Unlock with passphrase to re-enable biometric unlock."
    } finally {
      bioBytes?.fill(0)
    }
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
        val http = httpBackend
        if (connectionConfig.mode == "ssh" && http == null) {
          RpcResults.ioError("ssh", "SSH connection is disconnected. Reconnect to continue.")
        } else if (connectionConfig.mode == "local-saf" || http == null) {
          storage.forgetWorkspace(fp)
          RpcResults.ok(null)
        } else {
          http.invokeRpc(method, params)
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
        val prevBackend = synchronized(sshStateLock) {
          val prev = httpBackend
          httpBackend = null
          sshDisconnectIntentional = true
          sshDisconnectReason = "intentional"
          lastSshWorkspace = null
          prev
        }
        prevBackend?.close()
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
            lastWorkspace = profileObj.optString("lastWorkspace").trim().takeIf { it.isNotEmpty() },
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
          arr.put(enrichKeyJson(key))
        }
        RpcResults.ok(arr)
      }
      "connection.importSshKey" -> {
        val picked = hostCallbacks.pickSshKeyFile() ?: return RpcResults.ok(null)
        try {
          val meta = sshKeyStore.importPrivateKey(picked.name, picked.bytes)
          RpcResults.ok(enrichKeyJson(meta))
        } catch (ex: Exception) {
          RpcResults.validationError(ex.message ?: "Unsupported or invalid SSH private key")
        } finally {
          picked.bytes.fill(0)
        }
      }
      "connection.generateSshKey" -> {
        val reqObj = params.optJSONObject("request") ?: params
        val cleanName = reqObj.optString("name", "").trim().ifEmpty { "inkshine-android" }
        val enableBiometric = reqObj.optBoolean("enableBiometric", false)
        val passphraseBytes = reqObj.optString("passphrase", "")
          .takeIf { it.isNotEmpty() }
          ?.toByteArray(Charsets.UTF_8)
        try {
          if (enableBiometric && !sshKeyStore.isBiometricAvailable()) {
            return RpcResults.validationError(
              "Biometric or device credential unlock is not available on this device.",
            )
          }
          val meta = try {
            sshKeyStore.generateEd25519Key(cleanName, passphraseBytes, enableBiometric)
          } catch (_: BiometricAuthRequiredException) {
            val authed = hostCallbacks.authenticateBiometric(
              "Protect SSH key",
              "Authenticate to protect '$cleanName' with device security",
            )
            if (!authed) {
              return RpcResults.validationError("Biometric authentication canceled.")
            }
            try {
              sshKeyStore.generateEd25519Key(cleanName, passphraseBytes, enableBiometric)
            } catch (ex: Exception) {
              return RpcResults.validationError(ex.message ?: "Failed to generate SSH key.")
            }
          } catch (_: BiometricKeyInvalidatedException) {
            val authed = hostCallbacks.authenticateBiometric(
              "Protect SSH key",
              "Authenticate to protect '$cleanName' with device security",
            )
            if (!authed) {
              return RpcResults.validationError("Biometric authentication canceled.")
            }
            try {
              sshKeyStore.generateEd25519Key(cleanName, passphraseBytes, enableBiometric)
            } catch (ex: Exception) {
              return RpcResults.validationError(ex.message ?: "Failed to generate SSH key.")
            }
          } catch (ex: Exception) {
            return RpcResults.validationError(ex.message ?: "Failed to generate SSH key.")
          }

          var bioKeyBytes: ByteArray? = null
          var stdKeyBytes: ByteArray? = null
          try {
            if (enableBiometric) {
              var unlocked = false
              bioKeyBytes = runCatching {
                sshKeyStore.loadBiometricPrivateKeyBytes(meta.id)
              }.getOrNull()
              if (bioKeyBytes != null) {
                unlocked = sshKeyAgent.unlock(meta.id, meta.name, bioKeyBytes, null)
              }
              if (!unlocked && passphraseBytes != null && sshKeyStore.hasStandardKeyBlob(meta.id)) {
                stdKeyBytes = runCatching { sshKeyStore.loadPrivateKeyBytes(meta.id) }.getOrNull()
                if (stdKeyBytes != null) {
                  sshKeyAgent.unlock(meta.id, meta.name, stdKeyBytes, passphraseBytes)
                }
              }
            } else if (passphraseBytes != null) {
              stdKeyBytes = runCatching { sshKeyStore.loadPrivateKeyBytes(meta.id) }.getOrNull()
              if (stdKeyBytes != null) {
                sshKeyAgent.unlock(meta.id, meta.name, stdKeyBytes, passphraseBytes)
              }
            }
          } finally {
            bioKeyBytes?.fill(0)
            stdKeyBytes?.fill(0)
          }

          biometricPromptRequiredKeys.remove(meta.id)
          RpcResults.ok(enrichKeyJson(meta))
        } finally {
          passphraseBytes?.fill(0)
        }
      }
      "connection.enableSshKeyBiometric" -> {
        val reqObj = params.optJSONObject("request") ?: params
        val keyId = reqObj.optString("keyId").trim()
        if (keyId.isEmpty()) {
          return RpcResults.validationError("SSH key ID is required")
        }
        val meta = sshKeyStore.findKey(keyId) ?: return RpcResults.notFound(keyId)
        if (!sshKeyStore.isBiometricAvailable()) {
          return RpcResults.validationError(
            "Biometric or device credential unlock is not available on this device.",
          )
        }
        val passphraseBytes = reqObj.optString("passphrase", "")
          .takeIf { it.isNotEmpty() }
          ?.toByteArray(Charsets.UTF_8)
        var rawKeyBytes: ByteArray? = null
        var unlockedBytes: ByteArray? = null
        try {
          unlockedBytes = sshKeyAgent.exportUnlockedOpenSshPrivateKey(keyId)
          if (unlockedBytes == null) {
            if (!sshKeyStore.hasStandardKeyBlob(keyId)) {
              return RpcResults.validationError(
                "Unlock SSH key '${meta.name}' before enabling biometric unlock.",
              )
            }
            rawKeyBytes = runCatching { sshKeyStore.loadPrivateKeyBytes(keyId) }.getOrNull()
              ?: return RpcResults.notFound(keyId)
            val unlocked = sshKeyAgent.unlock(keyId, meta.name, rawKeyBytes, passphraseBytes)
            if (!unlocked) {
              val msg = if (meta.encrypted && passphraseBytes == null) {
                "Passphrase required to unlock SSH key '${meta.name}'."
              } else {
                "Invalid passphrase or unsupported SSH key '${meta.name}'."
              }
              return RpcResults.validationError(msg)
            }
            unlockedBytes = sshKeyAgent.exportUnlockedOpenSshPrivateKey(keyId)
              ?: return RpcResults.validationError(
                "Could not export unlocked SSH key '${meta.name}' for biometric protection.",
              )
          }

          val updated = try {
            sshKeyStore.enableBiometricUnlock(keyId, unlockedBytes)
          } catch (_: BiometricAuthRequiredException) {
            val authed = hostCallbacks.authenticateBiometric(
              "Enable biometric unlock",
              "Authenticate to protect '${meta.name}' with device security",
            )
            if (!authed) {
              return RpcResults.validationError("Biometric authentication canceled.")
            }
            try {
              sshKeyStore.enableBiometricUnlock(keyId, unlockedBytes)
            } catch (ex: Exception) {
              return RpcResults.validationError(
                ex.message ?: "Failed to enable biometric unlock.",
              )
            }
          } catch (_: BiometricKeyInvalidatedException) {
            val authed = hostCallbacks.authenticateBiometric(
              "Enable biometric unlock",
              "Authenticate to protect '${meta.name}' with device security",
            )
            if (!authed) {
              return RpcResults.validationError("Biometric authentication canceled.")
            }
            try {
              sshKeyStore.enableBiometricUnlock(keyId, unlockedBytes)
            } catch (ex: Exception) {
              return RpcResults.validationError(
                ex.message ?: "Failed to enable biometric unlock.",
              )
            }
          } catch (ex: Exception) {
            return RpcResults.validationError(
              ex.message ?: "Failed to enable biometric unlock.",
            )
          }
          biometricPromptRequiredKeys.remove(keyId)
          RpcResults.ok(enrichKeyJson(updated))
        } finally {
          unlockedBytes?.fill(0)
          rawKeyBytes?.fill(0)
          passphraseBytes?.fill(0)
        }
      }
      "connection.disableSshKeyBiometric" -> {
        val keyId = params.optString("keyId").trim()
        if (keyId.isEmpty()) {
          return RpcResults.validationError("SSH key ID is required")
        }
        sshKeyStore.findKey(keyId) ?: return RpcResults.notFound(keyId)
        if (!sshKeyStore.hasStandardKeyBlob(keyId)) {
          return RpcResults.validationError(
            "This key is protected only by biometric/device lock. Delete the key instead of disabling biometric unlock.",
          )
        }
        val updated = sshKeyStore.disableBiometricUnlock(keyId)
          ?: return RpcResults.notFound(keyId)
        biometricPromptRequiredKeys.remove(keyId)
        RpcResults.ok(enrichKeyJson(updated))
      }
      "connection.deleteSshKey" -> {
        val keyId = params.optString("keyId").trim()
        if (keyId.isNotEmpty()) {
          biometricPromptRequiredKeys.remove(keyId)
          sshKeyAgent.lockKey(keyId)
          sshKeyStore.deleteKey(keyId)
        }
        RpcResults.ok(null)
      }
      "connection.getSshAgentStatus" -> RpcResults.ok(agentStatusJson())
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
        RpcResults.ok(agentStatusJson())
      }
      "connection.unlockSshKey" -> {
        val reqObj = params.optJSONObject("request") ?: params
        val keyId = reqObj.optString("keyId").trim()
        if (keyId.isEmpty()) {
          return RpcResults.validationError("SSH key ID is required")
        }
        val meta = sshKeyStore.findKey(keyId) ?: return RpcResults.notFound(keyId)
        val passphraseRaw = reqObj.optString("passphrase", "")
        if (sshKeyAgent.isUnlocked(keyId) && passphraseRaw.isEmpty()) {
          return RpcResults.ok(agentStatusJson())
        }
        if (!sshKeyAgent.isUnlocked(keyId) && passphraseRaw.isEmpty() && meta.biometricEnabled) {
          val (ok, errMsg) = unlockKeyViaBiometric(keyId)
          if (ok) {
            return RpcResults.ok(agentStatusJson())
          }
          if (!sshKeyStore.hasStandardKeyBlob(keyId)) {
            return RpcResults.validationError(
              errMsg ?: "Biometric authentication is required to unlock '${meta.name}'.",
            )
          }
          if (errMsg != null) {
            return RpcResults.validationError(errMsg)
          }
        }
        if (!sshKeyStore.hasStandardKeyBlob(keyId)) {
          return RpcResults.validationError(
            "SSH key '${meta.name}' is protected by biometric/device lock only.",
          )
        }
        val rawKeyBytes = runCatching { sshKeyStore.loadPrivateKeyBytes(keyId) }.getOrNull()
          ?: return RpcResults.notFound(keyId)
        val passphraseBytes = passphraseRaw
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
            biometricPromptRequiredKeys.remove(keyId)
            RpcResults.ok(agentStatusJson())
          }
        } finally {
          rawKeyBytes.fill(0)
          passphraseBytes?.fill(0)
        }
      }
      "connection.lockSshKey" -> {
        val keyId = params.optString("keyId").trim()
        if (keyId.isNotEmpty()) {
          sshKeyAgent.lockKey(keyId)
          biometricPromptRequiredKeys.add(keyId)
        }
        RpcResults.ok(agentStatusJson())
      }
      "connection.lockAllSshKeys" -> {
        sshKeyAgent.lockAll()
        sshKeyStore.listKeys()
          .filter { it.biometricEnabled }
          .forEach { biometricPromptRequiredKeys.add(it.id) }
        RpcResults.ok(agentStatusJson())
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
      "connection.reconnectSsh" -> {
        val reqObj = params.optJSONObject("request") ?: params
        reconnectSshInternal(reqObj)
      }
      "connection.disconnectSsh" -> {
        val prevBackend = synchronized(sshStateLock) {
          val prev = httpBackend
          httpBackend = null
          sshDisconnectIntentional = true
          sshDisconnectReason = "intentional"
          lastSshWorkspace = prev?.getWorkspaceRoot()?.trim()?.takeIf { it.isNotEmpty() } ?: lastSshWorkspace
          prev
        }
        prevBackend?.close()
        connectionStatus = "disconnected"
        connectionDetail = null
        val state = buildConnectionStateJson()
        emitConnectionState()
        RpcResults.ok(state)
      }
      else -> {
        val http = httpBackend
        if (connectionConfig.mode == "ssh" && http == null) {
          when (method) {
            "git.isRepo" -> false
            "workspace.getRoot" -> null
            else -> RpcResults.ioError("ssh", "SSH connection is disconnected. Reconnect to continue.")
          }
        } else {
          val result = activeBackend().invokeRpc(method, params)
          if (
            connectionConfig.mode == "ssh" &&
            method == "workspaces.open" &&
            result is JSONObject &&
            result.optBoolean("ok")
          ) {
            val openedRoot = result.optJSONObject("value")?.optString("workspaceRoot")?.trim()?.takeIf { it.isNotEmpty() }
              ?: http?.getWorkspaceRoot()?.trim()?.takeIf { it.isNotEmpty() }
            if (openedRoot != null) {
              synchronized(sshStateLock) {
                lastSshWorkspace = openedRoot
                lastSshConnectParams = lastSshConnectParams?.copy(workspace = openedRoot)
              }
              val activeProfileId = synchronized(configLock) {
                connectionConfig = connectionConfig.copy(sshLastWorkspace = openedRoot)
                storage.saveConnectionConfig(connectionConfig)
                lastSshProfileId?.trim()?.takeIf { it.isNotEmpty() }
                  ?: connectionConfig.sshProfileId.trim().takeIf { it.isNotEmpty() }
              }
              if (activeProfileId != null) {
                sshKeyStore.updateProfileLastWorkspace(activeProfileId, openedRoot)
              }
            }
          }
          result
        }
      }
    }
  }

  private fun listWorkspacesForActiveMode(): Any? {
    val http = httpBackend
    if (connectionConfig.mode == "ssh" && http == null) {
      return RpcResults.ioError("ssh", "SSH connection is disconnected. Reconnect to continue.")
    }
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
    synchronized(sshStateLock) {
      sshDisconnectIntentional = true
      sshDisconnectReason = "intentional"
      lastSshWorkspace = null
    }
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

    synchronized(sshStateLock) {
      sshDisconnectIntentional = true
      sshDisconnectReason = "intentional"
      lastSshWorkspace = null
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

  private fun resolveReconnectParams(): SshConnectParams? {
    val saved = lastSshConnectParams
    if (saved != null && saved.host.isNotBlank()) {
      return saved.copy(
        passphrase = null,
        password = null,
        trustFingerprint = null,
        workspace = lastSshWorkspace ?: saved.workspace,
      )
    }
    val profileId = lastSshProfileId?.takeIf { it.isNotBlank() }
      ?: connectionConfig.sshProfileId.takeIf { it.isNotBlank() }
      ?: return null
    val profile = sshKeyStore.findProfile(profileId) ?: return null
    val cfg = synchronized(configLock) { connectionConfig }
    val rememberedConn = if (profileId == cfg.sshProfileId) {
      cfg.sshLastWorkspace.trim().takeIf { it.isNotEmpty() }
    } else {
      null
    }
    return SshConnectParams(
      host = profile.host,
      port = profile.port,
      username = profile.username,
      keyId = profile.keyId,
      proxyJump = profile.proxyJump,
      passphrase = null,
      password = null,
      workspace = SshReconnectPolicy.resolveEffectiveWorkspace(
        explicitWorkspace = lastSshWorkspace,
        profileLastWorkspace = profile.lastWorkspace,
        profileWorkspace = profile.workspace,
        rememberedConnWorkspace = rememberedConn,
      ),
      remotePlatform = profile.remotePlatform,
      trustFingerprint = null,
    )
  }

  private fun computeSshReconnectMetadata(): SshReconnectMetadata {
    val params = resolveReconnectParams() ?: return SshReconnectMetadata(available = false)
    val keyId = params.keyId?.trim()?.takeIf { it.isNotEmpty() }
    val keyMeta = keyId?.let { sshKeyStore.findKey(it) }
    val isUnlocked = keyId != null && sshKeyAgent.isUnlocked(keyId)
    val hasStandard = keyId != null && sshKeyStore.hasStandardKeyBlob(keyId)
    val hasBio = keyId != null && sshKeyStore.hasBiometricKeyBlob(keyId)
    return SshReconnectPolicy.resolve(
      hasTarget = params.host.isNotBlank(),
      keyId = keyId,
      keyMeta = keyMeta,
      isKeyUnlocked = isUnlocked,
      anyUnlockedAgentKeys = sshKeyAgent.unlockedKeyIds().isNotEmpty(),
      hasStandardBlob = hasStandard,
      hasBiometricBlob = hasBio,
      biometricAvailable = sshKeyStore.isBiometricAvailable(),
    )
  }

  private suspend fun reconnectSshInternal(req: JSONObject): JSONObject {
    if (!reconnectInFlight.compareAndSet(false, true)) {
      return RpcResults.ok(
        JSONObject().apply {
          put("state", buildConnectionStateJson())
          put("connected", false)
          put("errorMessage", "SSH reconnect already in progress.")
        },
      )
    }
    try {
      val base = resolveReconnectParams()
      if (base == null) {
        return RpcResults.ok(
          JSONObject().apply {
            put("state", buildConnectionStateJson())
            put("connected", false)
            put("errorMessage", "No saved SSH session available to reconnect.")
          },
        )
      }
      val profileId = lastSshProfileId?.takeIf { it.isNotBlank() }
        ?: connectionConfig.sshProfileId.takeIf { it.isNotBlank() }
      val mergedReq = JSONObject().apply {
        put("host", base.host)
        put("port", base.port)
        put("username", base.username)
        base.keyId?.let { put("keyId", it) }
        base.proxyJump?.let { put("proxyJump", it) }
        put("remotePlatform", base.remotePlatform)
        profileId?.let { put("profileId", it) }
        (lastSshWorkspace ?: base.workspace)?.let { put("workspace", it) }
        put("saveProfile", false)
        val passphrase = req.optString("passphrase", "")
        if (passphrase.isNotEmpty()) put("passphrase", passphrase)
        val password = req.optString("password", "")
        if (password.isNotEmpty()) put("password", password)
        val trustFingerprint = req.optString("trustFingerprint", "").trim()
        if (trustFingerprint.isNotEmpty()) put("trustFingerprint", trustFingerprint)
      }
      return connectSshInternal(mergedReq)
    } finally {
      reconnectInFlight.set(false)
    }
  }

  private suspend fun connectSshInternal(req: JSONObject): JSONObject {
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
    val explicitWorkspace = req.optString("workspace", "").trim().takeIf { it.isNotEmpty() }
    val rawPlatform = req.optString("remotePlatform", existingProfile?.remotePlatform ?: "auto")
    val passphrase = req.optString("passphrase", "").takeIf { it.isNotEmpty() }
    val password = req.optString("password", "").takeIf { it.isNotEmpty() }
    val trustFingerprint = req.optString("trustFingerprint", "").trim().takeIf { it.isNotEmpty() }
    val shouldSaveProfile = req.optBoolean("saveProfile", profileId != null)
    val profileName = req.optString("name", existingProfile?.name ?: rawHost).trim()

    val displayTarget = buildString {
      if (rawUser.isNotEmpty()) append(rawUser).append('@')
      append(rawHost)
      if (rawPort != 22 && !rawHost.contains(':')) append(':').append(rawPort)
    }

    val prevConfig = synchronized(configLock) { connectionConfig }
    val matchesPrevTarget = SshReconnectPolicy.matchesRememberedSshTarget(
      profileId = profileId,
      displayTarget = displayTarget,
      config = prevConfig,
    )
    val rememberedConnWorkspace = SshReconnectPolicy.resolveRememberedConnectionWorkspace(
      profileId = profileId,
      displayTarget = displayTarget,
      config = prevConfig,
    )
    val effectiveWorkspace = SshReconnectPolicy.resolveEffectiveWorkspace(
      explicitWorkspace = explicitWorkspace,
      profileLastWorkspace = existingProfile?.lastWorkspace,
      profileWorkspace = existingProfile?.workspace,
      rememberedConnWorkspace = rememberedConnWorkspace,
    )

    val connectParams = SshConnectParams(
      host = rawHost,
      port = rawPort,
      username = rawUser,
      keyId = rawKeyId,
      proxyJump = rawProxyJump,
      passphrase = passphrase,
      password = password,
      workspace = effectiveWorkspace,
      remotePlatform = rawPlatform,
      trustFingerprint = trustFingerprint,
    )

    if (rawKeyId != null && passphrase == null && !sshKeyAgent.isUnlocked(rawKeyId)) {
      val keyMeta = sshKeyStore.findKey(rawKeyId)
      if (keyMeta?.biometricEnabled == true) {
        val (bioOk, bioErr) = unlockKeyViaBiometric(rawKeyId)
        if (!bioOk) {
          val state = buildConnectionStateJson()
          val hasStd = sshKeyStore.hasStandardKeyBlob(rawKeyId)
          val errText = bioErr ?: "Biometric authentication canceled."
          return RpcResults.ok(
            JSONObject().apply {
              put("state", state)
              put("connected", false)
              if (hasStd && bioErr != null) {
                put("passphraseRequired", true)
              }
              put("errorMessage", errText)
            },
          )
        }
      } else if (keyMeta != null && !sshKeyStore.hasStandardKeyBlob(rawKeyId)) {
        val state = buildConnectionStateJson()
        return RpcResults.ok(
          JSONObject().apply {
            put("state", state)
            put("connected", false)
            put(
              "errorMessage",
              "SSH key '${keyMeta.name}' is no longer available via biometric unlock. Delete and re-create or re-import the key.",
            )
          },
        )
      }
    }

    val previousBackend = synchronized(sshStateLock) {
      val prev = httpBackend
      if (prev != null) {
        if (matchesPrevTarget) {
          lastSshWorkspace = prev.getWorkspaceRoot()?.trim()?.takeIf { it.isNotEmpty() } ?: lastSshWorkspace
        }
        httpBackend = null
      }
      if (!matchesPrevTarget) {
        lastSshWorkspace = effectiveWorkspace
      }
      sshDisconnectIntentional = false
      if (rawHost.isNotEmpty()) {
        lastSshConnectParams = connectParams.copy(
          passphrase = null,
          password = null,
          trustFingerprint = null,
          workspace = effectiveWorkspace,
        )
      }
      if (profileId != null) {
        lastSshProfileId = profileId
      }
      prev
    }
    previousBackend?.close()
    synchronized(configLock) {
      connectionConfig = connectionConfig.copy(
        mode = "ssh",
        sshProfileId = profileId ?: "",
        sshTarget = displayTarget,
        sshLastWorkspace = if (matchesPrevTarget) prevConfig.sshLastWorkspace else "",
      )
      storage.saveConnectionConfig(connectionConfig)
    }
    connectionStatus = "connecting"
    connectionDetail = "Connecting via SSH to $displayTarget…"
    emitConnectionState()

    val attachedBackendRef = AtomicReference<HttpHostBackend?>(null)
    val lostBeforeAttach = AtomicBoolean(false)
    val lostReasonBeforeAttach = AtomicReference<String?>(null)
    val outcome = sshTunnelController.openSshHostBackend(
      params = connectParams,
      onExternalEvent = { ev -> emitEvent("external-file", ev) },
      onConnectionLost = { reason ->
        val attached = attachedBackendRef.get()
        if (attached == null) {
          lostReasonBeforeAttach.set(reason)
          lostBeforeAttach.set(true)
          return@openSshHostBackend
        }
        var shouldClose = false
        synchronized(sshStateLock) {
          if (httpBackend !== attached || sshDisconnectIntentional) {
            return@openSshHostBackend
          }
          lastSshWorkspace = attached.getWorkspaceRoot()?.takeIf { it.isNotBlank() } ?: lastSshWorkspace
          httpBackend = null
          connectionStatus = "disconnected"
          sshDisconnectReason = "connection-lost"
          connectionDetail = reason.ifBlank { "SSH connection lost. Reconnect to continue editing." }
          sshReconnectTrigger.incrementAndGet()
          shouldClose = true
        }
        if (shouldClose) {
          attached.close()
          emitConnectionState()
        }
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
      val backend = outcome.backend
      val droppedDuringAttach = synchronized(sshStateLock) {
        if (lostBeforeAttach.get() && !sshDisconnectIntentional) {
          connectionStatus = "disconnected"
          sshDisconnectReason = "connection-lost"
          connectionDetail = lostReasonBeforeAttach.get()?.takeIf { it.isNotBlank() }
            ?: "SSH connection lost. Reconnect to continue editing."
          sshReconnectTrigger.incrementAndGet()
          true
        } else {
          false
        }
      }
      if (droppedDuringAttach) {
        backend.close()
        val state = buildConnectionStateJson()
        emitConnectionState()
        return RpcResults.ok(
          JSONObject().apply {
            put("state", state)
            put("connected", false)
            put("errorMessage", connectionDetail ?: "SSH connection lost.")
          },
        )
      }

      val openedWorkspace = backend.getWorkspaceRoot()?.trim()?.takeIf { it.isNotEmpty() } ?: effectiveWorkspace
      var savedProfileId = profileId
      if (shouldSaveProfile || existingProfile != null) {
        val profileWorkspace = if (!shouldSaveProfile && existingProfile != null) {
          existingProfile.workspace
        } else {
          explicitWorkspace
        }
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
            workspace = profileWorkspace,
            lastWorkspace = openedWorkspace ?: existingProfile?.lastWorkspace,
            remotePlatform = rawPlatform,
            lastConnectedAt = System.currentTimeMillis(),
          ),
        )
        savedProfileId = saved.id
      }

      val droppedAfterProfileSave = synchronized(sshStateLock) {
        if (lostBeforeAttach.get() && !sshDisconnectIntentional) {
          connectionStatus = "disconnected"
          sshDisconnectReason = "connection-lost"
          connectionDetail = lostReasonBeforeAttach.get()?.takeIf { it.isNotBlank() }
            ?: "SSH connection lost. Reconnect to continue editing."
          sshReconnectTrigger.incrementAndGet()
          true
        } else {
          attachedBackendRef.set(backend)
          httpBackend = backend
          sshDisconnectIntentional = false
          sshDisconnectReason = null
          lastSshProfileId = savedProfileId
          lastSshWorkspace = openedWorkspace
          lastSshConnectParams = SshConnectParams(
            host = outcome.effectiveHost.ifEmpty { rawHost },
            port = outcome.effectivePort,
            username = outcome.effectiveUsername.ifEmpty { rawUser },
            keyId = rawKeyId,
            proxyJump = rawProxyJump,
            passphrase = null,
            password = null,
            workspace = openedWorkspace,
            remotePlatform = rawPlatform,
            trustFingerprint = null,
          )
          false
        }
      }
      if (droppedAfterProfileSave) {
        backend.close()
        val state = buildConnectionStateJson()
        emitConnectionState()
        return RpcResults.ok(
          JSONObject().apply {
            put("state", state)
            put("connected", false)
            put("errorMessage", connectionDetail ?: "SSH connection lost.")
          },
        )
      }
      synchronized(configLock) {
        connectionConfig = connectionConfig.copy(
          mode = "ssh",
          sshProfileId = savedProfileId ?: "",
          sshTarget = resolvedTarget,
          sshLastWorkspace = openedWorkspace ?: "",
        )
        storage.saveConnectionConfig(connectionConfig)
      }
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
    if (connectionConfig.mode == "ssh") {
      if (connectionConfig.sshTarget.isNotBlank()) {
        put("sshTarget", connectionConfig.sshTarget)
      }
      val profileId = lastSshProfileId?.takeIf { it.isNotBlank() }
        ?: connectionConfig.sshProfileId.takeIf { it.isNotBlank() }
      if (profileId != null) {
        put("sshProfileId", profileId)
      }
      val meta = computeSshReconnectMetadata()
      put("sshReconnectAvailable", meta.available)
      sshDisconnectReason?.let { put("sshDisconnectReason", it) }
      meta.keyId?.let { put("sshKeyId", it) }
      meta.keyName?.let { put("sshKeyName", it) }
      meta.authRequired?.let { put("sshAuthRequired", it) }
      if (meta.passphraseFallback) {
        put("sshPassphraseFallback", true)
      }
      val trigger = sshReconnectTrigger.get()
      if (trigger > 0) {
        put("sshReconnectTrigger", trigger)
      }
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
