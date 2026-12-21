package dev.inkshine.app

import com.jcraft.jsch.ChannelExec
import com.jcraft.jsch.HostKey
import com.jcraft.jsch.HostKeyRepository
import com.jcraft.jsch.Identity
import com.jcraft.jsch.JSch
import com.jcraft.jsch.JSchException
import com.jcraft.jsch.KeyPair
import com.jcraft.jsch.Session
import com.jcraft.jsch.UIKeyboardInteractive
import com.jcraft.jsch.UserInfo
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.util.Base64
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

data class SshChallengeInfo(
  val host: String,
  val port: Int,
  val keyType: String,
  val fingerprint: String,
  val mismatch: Boolean,
  val expectedFingerprint: String? = null,
) {
  fun toJson(): JSONObject = JSONObject().apply {
    put("host", host)
    put("port", port)
    put("keyType", keyType)
    put("fingerprint", fingerprint)
    put("mismatch", mismatch)
    if (!expectedFingerprint.isNullOrBlank()) {
      put("expectedFingerprint", expectedFingerprint)
    }
  }
}

data class SshConnectParams(
  val host: String,
  val port: Int = 22,
  val username: String = "",
  val keyId: String? = null,
  val proxyJump: String? = null,
  val passphrase: String? = null,
  val password: String? = null,
  val workspace: String? = null,
  val remotePlatform: String = "auto",
  val trustFingerprint: String? = null,
)

data class SshConnectOutcome(
  val backend: HttpHostBackend? = null,
  val hostKeyChallenge: SshChallengeInfo? = null,
  val passphraseRequired: Boolean = false,
  val remoteHostDisabled: Boolean = false,
  val errorMessage: String? = null,
  val effectiveHost: String = "",
  val effectivePort: Int = 22,
  val effectiveUsername: String = "",
)

class SshTunnelController(
  private val keyStore: SshKeyStore,
  private val keyAgent: SshKeyAgent = SshKeyAgent(),
) {
  companion object {
    private const val CONNECT_TIMEOUT_MS = 12_000
    private const val READY_TIMEOUT_MS = 15_000L
    private const val SERVER_ALIVE_INTERVAL_MS = 15_000
    private const val SERVER_ALIVE_COUNT_MAX = 3
  }

  private class SingleUseKeyPairIdentity(
    private val identityName: String,
    private val keyPair: KeyPair,
  ) : Identity {
    override fun setPassphrase(passphrase: ByteArray?): Boolean = true
    override fun decrypt(): Boolean = true
    override fun getPublicKeyBlob(): ByteArray? = keyPair.publicKeyBlob?.copyOf()
    override fun getSignature(data: ByteArray?): ByteArray? =
      if (data == null) null else keyPair.getSignature(data)
    override fun getSignature(data: ByteArray?, alg: String?): ByteArray? =
      if (data == null) null else if (alg == null) keyPair.getSignature(data) else keyPair.getSignature(data, alg)
    override fun getAlgName(): String = keyPair.keyTypeString ?: ""
    override fun getName(): String = identityName
    override fun isEncrypted(): Boolean = false
    // Disposed deterministically in openSshHostBackend's finally block after jump + target connect.
    override fun clear() {}
  }

  private class HostKeyProbe(
    val host: String,
    val port: Int,
    private val baseRepo: HostKeyRepository,
    private val trustFingerprint: String?,
  ) : HostKeyRepository {
    @Volatile var observedChallenge: SshChallengeInfo? = null

    override fun check(hostName: String?, key: ByteArray?): Int {
      val status = baseRepo.check(hostName, key)
      if (key == null) return status
      val actualFp = SshKeyStore.sha256Fingerprint(key)
      val lookupHost = hostName ?: host
      val existing = runCatching { baseRepo.getHostKey(lookupHost, null) }.getOrNull()
      val keyType = parseWireKeyType(key)
      when (status) {
        HostKeyRepository.NOT_INCLUDED -> {
          observedChallenge = SshChallengeInfo(
            host = host,
            port = port,
            keyType = keyType,
            fingerprint = actualFp,
            mismatch = false,
          )
        }
        HostKeyRepository.CHANGED -> {
          val expectedFp = existing?.firstOrNull()?.let { hk ->
            runCatching {
              SshKeyStore.sha256Fingerprint(Base64.getDecoder().decode(hk.key))
            }.getOrNull()
          }
          observedChallenge = SshChallengeInfo(
            host = host,
            port = port,
            keyType = keyType,
            fingerprint = actualFp,
            mismatch = true,
            expectedFingerprint = expectedFp,
          )
        }
      }
      return status
    }

    fun matchesTrustedFingerprint(): Boolean {
      val challenge = observedChallenge ?: return false
      val matched = !challenge.mismatch &&
        !trustFingerprint.isNullOrBlank() &&
        challenge.fingerprint == trustFingerprint.trim()
      if (matched) {
        observedChallenge = null
      }
      return matched
    }

    override fun add(hostkey: HostKey?, userinfo: UserInfo?) {
      observedChallenge = null
      baseRepo.add(hostkey, userinfo)
    }
    override fun remove(host: String?, type: String?) = baseRepo.remove(host, type)
    override fun remove(host: String?, type: String?, key: ByteArray?) = baseRepo.remove(host, type, key)
    override fun getKnownHostsRepositoryID(): String? = baseRepo.knownHostsRepositoryID
    override fun getHostKey(): Array<HostKey>? = baseRepo.getHostKey()
    override fun getHostKey(host: String?, type: String?): Array<HostKey>? = baseRepo.getHostKey(host, type)

    private fun parseWireKeyType(blob: ByteArray): String {
      if (blob.size < 4) return "ssh"
      val len = ((blob[0].toInt() and 0xff) shl 24) or
        ((blob[1].toInt() and 0xff) shl 16) or
        ((blob[2].toInt() and 0xff) shl 8) or
        (blob[3].toInt() and 0xff)
      if (len <= 0 || 4 + len > blob.size) return "ssh"
      return String(blob, 4, len, Charsets.UTF_8)
    }
  }

  private sealed class SessionConnectResult {
    data class Connected(val session: Session) : SessionConnectResult()
    data class Challenge(val info: SshChallengeInfo) : SessionConnectResult()
    data class Failed(
      val message: String,
      val passphraseRequired: Boolean = false,
    ) : SessionConnectResult()
  }

  fun openSshHostBackend(
    params: SshConnectParams,
    onExternalEvent: (JSONObject) -> Unit,
    onConnectionLost: (String) -> Unit,
  ): SshConnectOutcome {
    SshCryptoProvider.ensureRegistered()

    val parsedTarget = SshConfigParser.parseSshTarget(
      rawTarget = params.host,
      defaultUser = params.username,
      defaultPort = params.port,
    )
    val effectiveHost = parsedTarget.host.trim()
    val effectivePort = parsedTarget.port.coerceIn(1, 65535)
    val effectiveUser = params.username.trim().ifEmpty { parsedTarget.username.trim() }

    if (effectiveHost.isEmpty()) {
      return SshConnectOutcome(errorMessage = "SSH hostname is required.")
    }
    if (effectiveUser.isEmpty()) {
      return SshConnectOutcome(
        errorMessage = "SSH username is required.",
        effectiveHost = effectiveHost,
        effectivePort = effectivePort,
      )
    }

    val knownHosts = keyStore.ensureKnownHostsFile()
    val passphraseBytes = params.passphrase?.takeIf { it.isNotEmpty() }?.toByteArray(Charsets.UTF_8)
    val passwordBytes = params.password?.takeIf { it.isNotEmpty() }?.toByteArray(Charsets.UTF_8)
    val selectedKeyId = params.keyId?.trim()?.takeIf { it.isNotEmpty() }
    var rawKeyBytes: ByteArray? = null
    var tempUnencryptedKeyPair: KeyPair? = null

    var jumpSession: Session? = null
    var targetSession: Session? = null
    var activeChannel: ChannelExec? = null
    var forwardLocalPort = 0

    fun cleanupAll() {
      runCatching { activeChannel?.outputStream?.close() }
      runCatching { activeChannel?.disconnect() }
      if (forwardLocalPort > 0) {
        runCatching { targetSession?.delPortForwardingL("127.0.0.1", forwardLocalPort) }
      }
      runCatching { targetSession?.disconnect() }
      runCatching { jumpSession?.disconnect() }
    }

    try {
      val jsch = JSch()
      jsch.setKnownHosts(knownHosts.absolutePath)

      if (selectedKeyId != null) {
        val unlockedIdentity = keyAgent.getIdentity(selectedKeyId)
        if (unlockedIdentity != null) {
          jsch.identityRepository = keyAgent.asIdentityRepository(preferredKeyId = selectedKeyId)
        } else {
          rawKeyBytes = runCatching { keyStore.loadPrivateKeyBytes(selectedKeyId) }.getOrNull()
          val loadedBytes = rawKeyBytes
          if (loadedBytes == null) {
            return SshConnectOutcome(
              errorMessage = "Selected SSH private key could not be decrypted or is missing.",
              effectiveHost = effectiveHost,
              effectivePort = effectivePort,
              effectiveUsername = effectiveUser,
            )
          }

          val selectedMeta = keyStore.findKey(selectedKeyId)
          val keyName = selectedMeta?.name ?: "inkshine-ssh-key"
          if (selectedMeta?.encrypted == true) {
            if (passphraseBytes == null) {
              return SshConnectOutcome(
                passphraseRequired = true,
                errorMessage = "Passphrase required to unlock SSH key '${selectedMeta.name}'.",
                effectiveHost = effectiveHost,
                effectivePort = effectivePort,
                effectiveUsername = effectiveUser,
              )
            }
            if (!keyAgent.unlock(selectedKeyId, keyName, loadedBytes, passphraseBytes)) {
              return SshConnectOutcome(
                passphraseRequired = true,
                errorMessage = "Invalid or missing passphrase for SSH key.",
                effectiveHost = effectiveHost,
                effectivePort = effectivePort,
                effectiveUsername = effectiveUser,
              )
            }
            jsch.identityRepository = keyAgent.asIdentityRepository(preferredKeyId = selectedKeyId)
          } else {
            val keyCopy = loadedBytes.copyOf()
            val pair = try {
              KeyPair.load(jsch, keyCopy, null)
            } catch (ex: JSchException) {
              val msg = ex.message ?: ex.toString()
              val needPass = msg.contains("passphrase", ignoreCase = true) ||
                msg.contains("decrypt", ignoreCase = true)
              return SshConnectOutcome(
                passphraseRequired = needPass,
                errorMessage = if (needPass) "Invalid or missing passphrase for SSH key." else msg,
                effectiveHost = effectiveHost,
                effectivePort = effectivePort,
                effectiveUsername = effectiveUser,
              )
            } finally {
              keyCopy.fill(0)
            }
            if (pair.isEncrypted) {
              runCatching { pair.dispose() }
              if (passphraseBytes == null) {
                return SshConnectOutcome(
                  passphraseRequired = true,
                  errorMessage = "Passphrase required to unlock SSH key '$keyName'.",
                  effectiveHost = effectiveHost,
                  effectivePort = effectivePort,
                  effectiveUsername = effectiveUser,
                )
              }
              if (!keyAgent.unlock(selectedKeyId, keyName, loadedBytes, passphraseBytes)) {
                return SshConnectOutcome(
                  passphraseRequired = true,
                  errorMessage = "Invalid or missing passphrase for SSH key.",
                  effectiveHost = effectiveHost,
                  effectivePort = effectivePort,
                  effectiveUsername = effectiveUser,
                )
              }
              jsch.identityRepository = keyAgent.asIdentityRepository(preferredKeyId = selectedKeyId)
            } else {
              tempUnencryptedKeyPair = pair
              jsch.identityRepository = keyAgent.asIdentityRepository(
                preferredKeyId = null,
                extraIdentities = listOf(SingleUseKeyPairIdentity(keyName, pair)),
              )
            }
          }
        }
      } else if (keyAgent.unlockedKeyIds().isNotEmpty()) {
        jsch.identityRepository = keyAgent.asIdentityRepository()
      }

      var connectHost = effectiveHost
      var connectPort = effectivePort
      var hostKeyAlias: String? = null

      val jumpRaw = params.proxyJump?.trim().orEmpty()
      if (jumpRaw.isNotEmpty() && !jumpRaw.equals("none", ignoreCase = true)) {
        val parsedJump = SshConfigParser.parseSshTarget(
          rawTarget = jumpRaw,
          defaultUser = effectiveUser,
          defaultPort = 22,
        )
        val jumpUser = parsedJump.username.ifEmpty { effectiveUser }
        when (
          val jumpRes = connectConfiguredSession(
            jsch = jsch,
            connectHost = parsedJump.host,
            connectPort = parsedJump.port,
            logicalHost = parsedJump.host,
            logicalPort = parsedJump.port,
            username = jumpUser,
            passwordBytes = passwordBytes,
            trustFingerprint = params.trustFingerprint,
            hostKeyAlias = null,
          )
        ) {
          is SessionConnectResult.Connected -> {
            jumpSession = jumpRes.session
            val hopPort = jumpRes.session.setPortForwardingL(
              "127.0.0.1",
              0,
              effectiveHost,
              effectivePort,
            )
            connectHost = "127.0.0.1"
            connectPort = hopPort
            hostKeyAlias = SshKeyStore.canonicalKnownHostName(effectiveHost, effectivePort)
          }
          is SessionConnectResult.Challenge -> {
            cleanupAll()
            return SshConnectOutcome(
              hostKeyChallenge = jumpRes.info,
              errorMessage = if (jumpRes.info.mismatch) {
                "Jump host key changed for ${jumpRes.info.host}:${jumpRes.info.port}."
              } else {
                "Verify jump host key fingerprint for ${jumpRes.info.host}:${jumpRes.info.port}."
              },
              effectiveHost = effectiveHost,
              effectivePort = effectivePort,
              effectiveUsername = effectiveUser,
            )
          }
          is SessionConnectResult.Failed -> {
            cleanupAll()
            return SshConnectOutcome(
              passphraseRequired = jumpRes.passphraseRequired,
              errorMessage = "ProxyJump (${parsedJump.host}) failed: ${jumpRes.message}",
              effectiveHost = effectiveHost,
              effectivePort = effectivePort,
              effectiveUsername = effectiveUser,
            )
          }
        }
      }

      when (
        val res = connectConfiguredSession(
          jsch = jsch,
          connectHost = connectHost,
          connectPort = connectPort,
          logicalHost = effectiveHost,
          logicalPort = effectivePort,
          username = effectiveUser,
          passwordBytes = passwordBytes,
          trustFingerprint = params.trustFingerprint,
          hostKeyAlias = hostKeyAlias,
        )
      ) {
        is SessionConnectResult.Connected -> targetSession = res.session
        is SessionConnectResult.Challenge -> {
          cleanupAll()
          return SshConnectOutcome(
            hostKeyChallenge = res.info,
            errorMessage = if (res.info.mismatch) {
              "SSH host key changed for ${res.info.host}:${res.info.port}."
            } else {
              "Verify SSH host key fingerprint for ${res.info.host}:${res.info.port}."
            },
            effectiveHost = effectiveHost,
            effectivePort = effectivePort,
            effectiveUsername = effectiveUser,
          )
        }
        is SessionConnectResult.Failed -> {
          cleanupAll()
          return SshConnectOutcome(
            passphraseRequired = res.passphraseRequired,
            errorMessage = res.message,
            effectiveHost = effectiveHost,
            effectivePort = effectivePort,
            effectiveUsername = effectiveUser,
          )
        }
      }

      val session = targetSession!!
      val token = SshKeyStore.generateSessionTokenHex()
      val commands = buildCommandCandidates(params.remotePlatform, params.workspace)

      var launchedRemotePort: Int? = null
      var launchedReader: BufferedReader? = null
      var lastErrMessage = "Failed to start inkshine-host over SSH."

      for (cmd in commands) {
        val channel = session.openChannel("exec") as ChannelExec
        channel.setCommand(cmd)
        val stdinStream = channel.outputStream
        val stdoutReader = BufferedReader(InputStreamReader(channel.inputStream, Charsets.UTF_8))
        val stderrStream = channel.errStream
        val stderrBuf = StringBuilder()

        channel.connect(CONNECT_TIMEOUT_MS)
        stdinStream.write("$token\n".toByteArray(Charsets.UTF_8))
        stdinStream.flush()

        val errThread = thread(isDaemon = true, name = "InkshineSshStderr") {
          runCatching {
            BufferedReader(InputStreamReader(stderrStream, Charsets.UTF_8)).use { errReader ->
              while (true) {
                val line = errReader.readLine() ?: break
                synchronized(stderrBuf) {
                  if (stderrBuf.length < 8192) {
                    if (stderrBuf.isNotEmpty()) stderrBuf.append('\n')
                    stderrBuf.append(line)
                  }
                }
              }
            }
          }
        }

        val deadline = System.currentTimeMillis() + READY_TIMEOUT_MS
        var readyPort: Int? = null
        while (System.currentTimeMillis() < deadline) {
          val line = stdoutReader.readLine() ?: break
          val parsedPort = SshRemoteCommandBuilder.parseReadyPort(line)
          if (parsedPort != null) {
            readyPort = parsedPort
            break
          }
        }

        if (readyPort != null) {
          activeChannel = channel
          launchedRemotePort = readyPort
          launchedReader = stdoutReader
          break
        }

        val exitDeadline = System.currentTimeMillis() + 800L
        while (!channel.isClosed && System.currentTimeMillis() < exitDeadline) {
          Thread.sleep(30)
        }
        errThread.join(400)
        val stderrText = synchronized(stderrBuf) { stderrBuf.toString().trim() }
        val exitCode = channel.exitStatus
        runCatching { stdinStream.close() }
        runCatching { stdoutReader.close() }
        runCatching { channel.disconnect() }

        when (SshRemoteCommandBuilder.classifyLaunchFailure(exitCode, stderrText)) {
          SshRemoteCommandBuilder.LaunchFailureKind.OPT_IN_DISABLED -> {
            cleanupAll()
            return SshConnectOutcome(
              remoteHostDisabled = true,
              errorMessage = "Remote host access is disabled on $effectiveHost. Enable it in Inkshine Desktop (Command Palette -> Remote Host: Enable SSH Access) or run `inkshine-host --enable-remote`.",
              effectiveHost = effectiveHost,
              effectivePort = effectivePort,
              effectiveUsername = effectiveUser,
            )
          }
          SshRemoteCommandBuilder.LaunchFailureKind.NOT_FOUND_OR_WRONG_SHELL -> {
            lastErrMessage =
              "Could not find inkshine-host on $effectiveHost. Ensure Inkshine Desktop is installed and Remote Host is enabled, or install @inkshine/host-server."
          }
          SshRemoteCommandBuilder.LaunchFailureKind.OTHER -> {
            val detail = stderrText.ifEmpty { "remote exit code $exitCode" }
            cleanupAll()
            return SshConnectOutcome(
              errorMessage = "Remote inkshine-host failed: $detail",
              effectiveHost = effectiveHost,
              effectivePort = effectivePort,
              effectiveUsername = effectiveUser,
            )
          }
        }
      }

      val remotePort = launchedRemotePort ?: run {
        cleanupAll()
        return SshConnectOutcome(
          errorMessage = lastErrMessage,
          effectiveHost = effectiveHost,
          effectivePort = effectivePort,
          effectiveUsername = effectiveUser,
        )
      }

      forwardLocalPort = session.setPortForwardingL("127.0.0.1", 0, "127.0.0.1", remotePort)
      val closedByUs = AtomicBoolean(false)

      val backend = HttpHostBackend(
        rawUrl = "http://127.0.0.1:$forwardLocalPort",
        token = token,
        onExternalEvent = onExternalEvent,
        onConnectionLost = { reason ->
          if (!closedByUs.get()) onConnectionLost(reason)
        },
        onClose = {
          closedByUs.set(true)
          cleanupAll()
        },
        isTransportAlive = {
          !closedByUs.get() && session.isConnected && activeChannel?.isClosed == false
        },
      )

      val probe = backend.invokeRpc("context.getInitial", JSONObject())
      val probeFailed = probe !is JSONObject || (probe.optBoolean("ok", true) == false && probe.has("error"))
      if (probeFailed) {
        backend.close()
        return SshConnectOutcome(
          errorMessage = "SSH tunnel established, but Inkshine HTTP host did not respond.",
          effectiveHost = effectiveHost,
          effectivePort = effectivePort,
          effectiveUsername = effectiveUser,
        )
      }

      val requestedWorkspace = params.workspace?.trim()?.takeIf { it.isNotEmpty() }
      if (requestedWorkspace != null && backend.getWorkspaceRoot().isNullOrEmpty()) {
        backend.invokeRpc("workspaces.open", JSONObject().put("folderPath", requestedWorkspace))
      }

      backend.startEventStream()
      thread(isDaemon = true, name = "InkshineSshWatch") {
        try {
          val reader = launchedReader
          while (!closedByUs.get() && activeChannel?.isClosed == false && session.isConnected) {
            if (reader != null) {
              if (reader.readLine() == null) break
            } else {
              Thread.sleep(1000)
            }
          }
        } catch (_: Exception) {
          // Channel/stream closed
        } finally {
          if (!closedByUs.get()) {
            onConnectionLost("SSH connection closed")
          }
        }
      }

      return SshConnectOutcome(
        backend = backend,
        effectiveHost = effectiveHost,
        effectivePort = effectivePort,
        effectiveUsername = effectiveUser,
      )
    } catch (ex: Exception) {
      cleanupAll()
      return SshConnectOutcome(
        errorMessage = ex.message ?: ex.toString(),
        effectiveHost = effectiveHost,
        effectivePort = effectivePort,
        effectiveUsername = effectiveUser,
      )
    } finally {
      runCatching { tempUnencryptedKeyPair?.dispose() }
      rawKeyBytes?.fill(0)
      passphraseBytes?.fill(0)
      passwordBytes?.fill(0)
    }
  }

  private fun buildCommandCandidates(remotePlatform: String, workspace: String?): List<String> {
    return when (remotePlatform.lowercase()) {
      "posix" -> listOf(SshRemoteCommandBuilder.buildPosixLaunchCommand(workspace))
      "windows" -> listOf(
        SshRemoteCommandBuilder.buildWindowsCmdLaunchCommand(workspace),
        SshRemoteCommandBuilder.buildWindowsPowerShellLaunchCommand(workspace),
      )
      else -> listOf(
        SshRemoteCommandBuilder.buildPosixLaunchCommand(workspace),
        SshRemoteCommandBuilder.buildWindowsCmdLaunchCommand(workspace),
        SshRemoteCommandBuilder.buildWindowsPowerShellLaunchCommand(workspace),
      )
    }
  }

  private fun connectConfiguredSession(
    jsch: JSch,
    connectHost: String,
    connectPort: Int,
    logicalHost: String,
    logicalPort: Int,
    username: String,
    passwordBytes: ByteArray?,
    trustFingerprint: String?,
    hostKeyAlias: String?,
  ): SessionConnectResult {
    val probe = HostKeyProbe(
      host = logicalHost,
      port = logicalPort,
      baseRepo = jsch.hostKeyRepository,
      trustFingerprint = trustFingerprint,
    )
    val session = jsch.getSession(username, connectHost, connectPort)
    session.hostKeyRepository = probe
    if (!hostKeyAlias.isNullOrBlank()) {
      session.hostKeyAlias = hostKeyAlias
    }
    session.setConfig("StrictHostKeyChecking", "ask")
    session.setConfig(
      "PreferredAuthentications",
      "publickey,keyboard-interactive,password",
    )
    session.serverAliveInterval = SERVER_ALIVE_INTERVAL_MS
    session.serverAliveCountMax = SERVER_ALIVE_COUNT_MAX
    if (passwordBytes != null && passwordBytes.isNotEmpty()) {
      session.setPassword(passwordBytes)
    }

    var authPassphraseRequested = false
    val passwordStr = passwordBytes?.toString(Charsets.UTF_8)

    session.userInfo = object : UserInfo, UIKeyboardInteractive {
      override fun getPassphrase(): String? = null
      override fun getPassword(): String? = passwordStr
      override fun promptPassword(message: String?): Boolean = passwordBytes != null && passwordBytes.isNotEmpty()
      override fun promptPassphrase(message: String?): Boolean {
        authPassphraseRequested = true
        return false
      }
      override fun promptYesNo(message: String?): Boolean = probe.matchesTrustedFingerprint()
      override fun showMessage(message: String?) {}
      override fun promptKeyboardInteractive(
        destination: String?,
        name: String?,
        instruction: String?,
        prompt: Array<out String>?,
        echo: BooleanArray?,
      ): Array<String>? {
        if (passwordStr.isNullOrEmpty() || prompt == null || prompt.size != 1) return null
        if (echo != null && echo.size == 1 && echo[0]) return null
        return arrayOf(passwordStr)
      }
    }

    return try {
      session.connect(CONNECT_TIMEOUT_MS)
      SessionConnectResult.Connected(session)
    } catch (ex: JSchException) {
      runCatching { session.disconnect() }
      val challenge = probe.observedChallenge
      if (challenge != null) {
        return SessionConnectResult.Challenge(challenge)
      }
      val msg = ex.message ?: ex.toString()
      val isAuthFail = msg.contains("Auth fail", ignoreCase = true) ||
        msg.contains("USERAUTH fail", ignoreCase = true)
      if (authPassphraseRequested || msg.contains("passphrase", ignoreCase = true)) {
        SessionConnectResult.Failed(
          message = "Invalid or missing passphrase for SSH private key.",
          passphraseRequired = true,
        )
      } else if (isAuthFail) {
        SessionConnectResult.Failed("SSH authentication failed for $username@$logicalHost.")
      } else {
        SessionConnectResult.Failed(msg)
      }
    }
  }
}
