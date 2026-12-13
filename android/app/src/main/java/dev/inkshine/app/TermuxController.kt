package dev.inkshine.app

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URI
import java.net.URL
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

object TermuxCommandFormatter {
  private const val HOST_INSTALL_REL = ".local/share/inkshine/inkshine-host.cjs"

  fun buildSetupCommand(bootstrapPort: Int, nonce: String): String {
    return listOf(
      "pkg upgrade -y -o Dpkg::Options::=\"--force-confdef\" -o Dpkg::Options::=\"--force-confold\"",
      "pkg install -y nodejs git ripgrep",
      "mkdir -p ~/.local/share/inkshine ~/.termux",
      "(grep -q '^allow-external-apps=true' ~/.termux/termux.properties 2>/dev/null || printf '\\nallow-external-apps=true\\n' >> ~/.termux/termux.properties)",
      "curl -fsSL http://127.0.0.1:$bootstrapPort/bootstrap/$nonce/inkshine-host.cjs -o ~/$HOST_INSTALL_REL",
      "termux-reload-settings",
      "node -v",
      "([ -d ~/storage/shared ] || termux-setup-storage)",
    ).joinToString(" && ")
  }

  fun formatExecutionFailure(result: TermuxCommandResult): String {
    val errMsg = result.errMsg.trim()
    if (errMsg.isNotEmpty()) {
      return "Termux rejected command: ${errMsg.take(300)}"
    }
    val codeLabel = result.exitCode?.toString() ?: "?"
    val stderr = result.stderr.trim()
    if (stderr.isNotEmpty()) {
      return "Termux host failed (exit $codeLabel): ${stderr.take(300)}"
    }
    val stdout = result.stdout.trim()
    if (stdout.isNotEmpty()) {
      return "Termux host failed (exit $codeLabel): ${stdout.take(300)}"
    }
    return "Termux host exited unexpectedly (exit $codeLabel)."
  }

  fun normalizeRemoteUrl(rawUrl: String): String? {
    val trimmed = rawUrl.trim().trimEnd('/')
    if (trimmed.isEmpty()) return null
    return try {
      val parsed = URL(trimmed)
      val proto = parsed.protocol.lowercase()
      if ((proto == "http" || proto == "https") && !parsed.host.isNullOrBlank()) {
        trimmed
      } else {
        null
      }
    } catch (_: Exception) {
      null
    }
  }

  fun isAllowedRemoteUrl(normalizedUrl: String): Boolean {
    return try {
      val uri = URI(normalizedUrl)
      val scheme = uri.scheme?.lowercase() ?: return false
      val host = uri.host?.lowercase()?.trim('[', ']') ?: return false
      if (host.isEmpty()) return false
      if (scheme == "https") return true
      if (scheme == "http") {
        return host == "127.0.0.1" || host == "localhost" || host == "::1"
      }
      false
    } catch (_: Exception) {
      false
    }
  }
}

internal class LoopbackBootstrapServer(private val loadPayload: () -> ByteArray) {
  private val random = SecureRandom()
  @Volatile private var bootstrapSocket: ServerSocket? = null
  @Volatile private var bootstrapPort: Int = 0
  @Volatile private var bootstrapNonce: String = ""

  @Synchronized
  fun ensureRunning(): Pair<Int, String> {
    val existing = bootstrapSocket
    if (existing != null && !existing.isClosed && bootstrapPort > 0 && bootstrapNonce.isNotEmpty()) {
      return bootstrapPort to bootstrapNonce
    }

    stop()
    val nonceBytes = ByteArray(16)
    random.nextBytes(nonceBytes)
    val nonce = nonceBytes.joinToString("") { "%02x".format(it) }
    val server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1")).apply {
      soTimeout = 300_000
    }
    bootstrapSocket = server
    bootstrapPort = server.localPort
    bootstrapNonce = nonce

    val active = AtomicBoolean(true)
    val startedAt = System.currentTimeMillis()
    thread(isDaemon = true, name = "InkshineBootstrap") {
      try {
        while (active.get() && !server.isClosed) {
          if (System.currentTimeMillis() - startedAt > 300_000L) break
          val client = server.accept()
          thread(isDaemon = true) {
            runCatching {
              client.use { sock ->
                val reader = BufferedReader(InputStreamReader(sock.getInputStream(), Charsets.UTF_8))
                val reqLine = reader.readLine() ?: return@use
                val targetPath = reqLine.split(' ').getOrNull(1) ?: ""
                val out = sock.getOutputStream()
                if (targetPath == "/bootstrap/$nonce/inkshine-host.cjs") {
                  val payload = loadPayload()
                  val header = (
                    "HTTP/1.1 200 OK\r\n" +
                      "Content-Type: application/javascript; charset=utf-8\r\n" +
                      "Content-Length: ${payload.size}\r\n" +
                      "Connection: close\r\n\r\n"
                    ).toByteArray(Charsets.US_ASCII)
                  out.write(header)
                  out.write(payload)
                  out.flush()
                } else {
                  val body = "Not found".toByteArray(Charsets.US_ASCII)
                  val header = (
                    "HTTP/1.1 404 Not Found\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n"
                    ).toByteArray(Charsets.US_ASCII)
                  out.write(header)
                  out.write(body)
                  out.flush()
                }
              }
            }
          }
        }
      } catch (_: Exception) {
        // Expected when ServerSocket is closed by stop() or accept times out
      } finally {
        active.set(false)
        runCatching { server.close() }
        synchronized(this) {
          if (bootstrapSocket === server) {
            bootstrapSocket = null
            bootstrapPort = 0
            bootstrapNonce = ""
          }
        }
      }
    }

    return server.localPort to nonce
  }

  @Synchronized
  fun stop() {
    runCatching { bootstrapSocket?.close() }
    bootstrapSocket = null
    bootstrapPort = 0
    bootstrapNonce = ""
  }
}

class TermuxController(private val context: Context) {
  companion object {
    const val TERMUX_PACKAGE = "com.termux"
    const val PERMISSION_RUN_COMMAND = "com.termux.permission.RUN_COMMAND"
    private const val RUN_COMMAND_SERVICE = "com.termux.app.RunCommandService"
    private const val ACTION_RUN_COMMAND = "com.termux.RUN_COMMAND"
    private const val TERMUX_NODE_PATH = "/data/data/com.termux/files/usr/bin/node"
    private const val TERMUX_HOST_SCRIPT = "/data/data/com.termux/files/home/.local/share/inkshine/inkshine-host.cjs"
    private const val TERMUX_HOME = "/data/data/com.termux/files/home"
  }

  private val random = SecureRandom()
  private val bootstrapServer = LoopbackBootstrapServer {
    context.assets.open("host/inkshine-host.cjs").use { it.readBytes() }
  }
  @Volatile private var currentToken: String? = null

  fun isTermuxInstalled(): Boolean {
    return try {
      @Suppress("DEPRECATION")
      context.packageManager.getPackageInfo(TERMUX_PACKAGE, 0)
      true
    } catch (_: PackageManager.NameNotFoundException) {
      false
    } catch (_: Exception) {
      false
    }
  }

  fun hasRunCommandPermission(): Boolean {
    return ContextCompat.checkSelfPermission(context, PERMISSION_RUN_COMMAND) ==
      PackageManager.PERMISSION_GRANTED
  }

  fun generateToken(): String {
    val bytes = ByteArray(32)
    random.nextBytes(bytes)
    return bytes.joinToString("") { "%02x".format(it) }
  }

  fun getOrCreateSetupCommand(): String {
    val (port, nonce) = bootstrapServer.ensureRunning()
    return TermuxCommandFormatter.buildSetupCommand(port, nonce)
  }

  fun stopBootstrapServer() {
    bootstrapServer.stop()
  }

  fun openTermuxApp(): Boolean {
    val launchIntent = context.packageManager.getLaunchIntentForPackage(TERMUX_PACKAGE) ?: return false
    launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return try {
      context.startActivity(launchIntent)
      true
    } catch (_: Exception) {
      false
    }
  }

  fun startAndVerifyHost(
    port: Int,
    onExternalEvent: (org.json.JSONObject) -> Unit,
    onConnectionLost: (String) -> Unit,
  ): Pair<HttpHostBackend?, String?> {
    if (!isTermuxInstalled()) {
      return null to "Termux (com.termux) is not installed on this device."
    }
    if (!hasRunCommandPermission()) {
      return null to "Grant Termux RUN_COMMAND permission first."
    }

    // Reuse current session token if server is already alive and authenticated
    val existingToken = currentToken
    if (existingToken != null) {
      val existingBackend = HttpHostBackend("http://127.0.0.1:$port", existingToken, onExternalEvent, onConnectionLost)
      if (existingBackend.checkHealth()) {
        val probe = existingBackend.invokeRpc("context.getInitial", org.json.JSONObject())
        if (probe is org.json.JSONObject && !probe.has("error")) {
          existingBackend.startEventStream()
          return existingBackend to null
        }
      }
      existingBackend.close()
    }

    val token = generateToken()
    currentToken = token

    val executionId = TermuxResultReceiver.nextExecutionId()
    val resultSlot = TermuxResultReceiver.register(executionId)
    val callbackIntent = Intent(context, TermuxResultReceiver::class.java).apply {
      putExtra(TermuxResultReceiver.EXTRA_EXECUTION_ID, executionId)
    }
    val pendingFlags = PendingIntent.FLAG_ONE_SHOT or
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
    val resultPendingIntent = PendingIntent.getBroadcast(context, executionId, callbackIntent, pendingFlags)

    val intent = Intent(ACTION_RUN_COMMAND).apply {
      component = ComponentName(TERMUX_PACKAGE, RUN_COMMAND_SERVICE)
      putExtra("com.termux.RUN_COMMAND_PATH", TERMUX_NODE_PATH)
      putExtra(
        "com.termux.RUN_COMMAND_ARGUMENTS",
        arrayOf(
          TERMUX_HOST_SCRIPT,
          "--host",
          "127.0.0.1",
          "--port",
          port.toString(),
          "--token",
          token,
        ),
      )
      putExtra("com.termux.RUN_COMMAND_WORKDIR", TERMUX_HOME)
      putExtra("com.termux.RUN_COMMAND_BACKGROUND", true)
      putExtra("com.termux.RUN_COMMAND_SESSION_ACTION", "0")
      putExtra("com.termux.RUN_COMMAND_PENDING_INTENT", resultPendingIntent)
    }

    try {
      try {
        context.startService(intent)
      } catch (_: IllegalStateException) {
        try {
          ContextCompat.startForegroundService(context, intent)
        } catch (ex: Exception) {
          return null to "Could not launch Termux host service: ${ex.message}"
        }
      } catch (ex: SecurityException) {
        return null to "Termux denied RUN_COMMAND (${ex.message}). Ensure allow-external-apps=true is enabled."
      } catch (ex: Exception) {
        return null to "Failed to start Termux host: ${ex.message}"
      }

      val deadline = System.currentTimeMillis() + 8000L
      while (System.currentTimeMillis() < deadline) {
        if (isHealthReachable("http://127.0.0.1:$port/api/health")) {
          val backend = HttpHostBackend("http://127.0.0.1:$port", token, onExternalEvent, onConnectionLost)
          val probe = backend.invokeRpc("context.getInitial", org.json.JSONObject())
          if (probe is org.json.JSONObject && !(probe.optBoolean("ok", true) == false && probe.has("error"))) {
            backend.startEventStream()
            return backend to null
          }
          backend.close()
          return null to "Termux host responded but rejected session token. If an older inkshine-host is running in Termux, stop it and retry."
        }
        val pendingResult = resultSlot.get()
        if (pendingResult != null) {
          return null to TermuxCommandFormatter.formatExecutionFailure(pendingResult)
        }
        try {
          Thread.sleep(200)
        } catch (_: InterruptedException) {
          break
        }
      }
    } finally {
      TermuxResultReceiver.unregister(executionId)
    }

    return null to "Termux host did not start within 8s. Ensure Termux has Appear on top + Battery Unrestricted, run the 1-time setup command, and restart Termux."
  }

  private fun isHealthReachable(url: String): Boolean {
    return try {
      val conn = (URL(url).openConnection() as HttpURLConnection).apply {
        requestMethod = "GET"
        connectTimeout = 500
        readTimeout = 800
      }
      try {
        conn.responseCode in 200..299
      } finally {
        conn.disconnect()
      }
    } catch (_: Exception) {
      false
    }
  }
}
