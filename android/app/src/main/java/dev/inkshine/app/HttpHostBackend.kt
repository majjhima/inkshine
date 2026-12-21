package dev.inkshine.app

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.atomic.AtomicBoolean

class HttpHostBackend(
  rawUrl: String,
  private val token: String,
  private val onExternalEvent: (JSONObject) -> Unit,
  private val onConnectionLost: (String) -> Unit,
  private val onClose: (() -> Unit)? = null,
  private val isTransportAlive: (() -> Boolean)? = null,
) : HostBackend {

  private val baseUrl = rawUrl.trimEnd('/')
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  @Volatile private var sseJob: Job? = null
  @Volatile private var activeConnection: HttpURLConnection? = null
  @Volatile private var cachedWorkspaceRoot: String? = null
  @Volatile private var closed = false
  private val closeHookInvoked = AtomicBoolean(false)

  override fun getWorkspaceRoot(): String? = cachedWorkspaceRoot

  fun checkHealth(): Boolean {
    if (closed || isTransportAlive?.invoke() == false) {
      return false
    }
    return try {
      val conn = (URL("$baseUrl/api/health").openConnection() as HttpURLConnection).apply {
        requestMethod = "GET"
        connectTimeout = 1500
        readTimeout = 2000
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

  fun startEventStream() {
    if (closed) return
    sseJob?.cancel()
    sseJob = scope.launch {
      var backoffMs = 1000L
      while (isActive && !closed) {
        try {
          val conn = (URL("$baseUrl/api/events").openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 4000
            readTimeout = 60_000
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Accept", "text/event-stream")
          }
          activeConnection = conn
          val code = conn.responseCode
          if (code !in 200..299) {
            conn.disconnect()
            if (code == 401 || code == 403) {
              onConnectionLost("Host rejected authentication ($code)")
              return@launch
            }
            delay(backoffMs)
            backoffMs = (backoffMs * 2).coerceAtMost(10_000L)
            continue
          }

          backoffMs = 1000L
          BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { reader ->
            var eventName = ""
            val dataBuilder = StringBuilder()
            while (isActive && !closed) {
              val line = reader.readLine() ?: break
              if (line.isEmpty()) {
                if (eventName == "external-file" && dataBuilder.isNotEmpty()) {
                  runCatching { JSONObject(dataBuilder.toString()) }
                    .getOrNull()
                    ?.let { onExternalEvent(it) }
                }
                eventName = ""
                dataBuilder.setLength(0)
              } else if (line.startsWith(":")) {
                // Keepalive comment
              } else if (line.startsWith("event:")) {
                eventName = line.removePrefix("event:").trim()
              } else if (line.startsWith("data:")) {
                if (dataBuilder.isNotEmpty()) dataBuilder.append('\n')
                dataBuilder.append(line.removePrefix("data:").trimStart())
              }
            }
          }
          conn.disconnect()
        } catch (_: Exception) {
          // Will retry with backoff unless closed
        } finally {
          activeConnection = null
        }

        if (!closed && isActive) {
          delay(backoffMs)
          backoffMs = (backoffMs * 2).coerceAtMost(10_000L)
        }
      }
    }
  }

  fun reconnectEventsNow() {
    if (closed) return
    activeConnection?.disconnect()
    startEventStream()
  }

  override fun invokeRpc(method: String, params: JSONObject): Any? {
    val payload = JSONObject().apply {
      put("method", method)
      put("params", params)
    }.toString()

    return try {
      val conn = (URL("$baseUrl/api/rpc").openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        doOutput = true
        connectTimeout = 4000
        readTimeout = 20_000
        setRequestProperty("Authorization", "Bearer $token")
        setRequestProperty("Content-Type", "application/json; charset=utf-8")
      }
      try {
        conn.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
        val code = conn.responseCode
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
        if (code !in 200..299) {
          return fallbackForRpcFailure(method, "HTTP $code: $text")
        }
        val parsed = JSONObject(text)
        val result = parsed.opt("result")
        if (method == "workspaces.open" && result is JSONObject && result.optBoolean("ok")) {
          val value = result.optJSONObject("value")
          if (value != null && !value.isNull("workspaceRoot")) {
            cachedWorkspaceRoot = value.optString("workspaceRoot").ifEmpty { null }
          }
        } else if (method == "workspace.getRoot") {
          cachedWorkspaceRoot = if (result == null || result == JSONObject.NULL) null else result.toString()
        } else if (method == "context.getInitial" && result is JSONObject) {
          cachedWorkspaceRoot = if (result.isNull("workspaceRoot")) null else result.optString("workspaceRoot").ifEmpty { null }
        }
        result
      } finally {
        conn.disconnect()
      }
    } catch (ex: Exception) {
      fallbackForRpcFailure(method, ex.message ?: ex.toString())
    }
  }

  override fun openAssetStream(docPath: String, relativeAsset: String): HostAssetResponse? {
    return try {
      val encodedDoc = URLEncoder.encode(docPath, "UTF-8")
      val encodedAsset = URLEncoder.encode(relativeAsset, "UTF-8")
      val conn = (URL("$baseUrl/api/asset?doc=$encodedDoc&asset=$encodedAsset").openConnection() as HttpURLConnection).apply {
        requestMethod = "GET"
        connectTimeout = 4000
        readTimeout = 15_000
        setRequestProperty("Authorization", "Bearer $token")
      }
      if (conn.responseCode !in 200..299) {
        conn.disconnect()
        return null
      }
      val mime = conn.contentType?.substringBefore(';')?.trim()?.takeIf { it.isNotEmpty() }
        ?: PathConfinement.mimeTypeForFileName(relativeAsset)
      HostAssetResponse(mime, conn.inputStream)
    } catch (_: Exception) {
      null
    }
  }

  override fun close() {
    closed = true
    sseJob?.cancel()
    activeConnection?.disconnect()
    scope.cancel()
    if (closeHookInvoked.compareAndSet(false, true)) {
      runCatching { onClose?.invoke() }
    }
  }

  private fun fallbackForRpcFailure(method: String, message: String): Any? {
    return when (method) {
      "git.isRepo" -> false
      "workspace.getRoot" -> null
      "theme.getActive" -> ThemeManager.darkPalette()
      else -> RpcResults.ioError(method, message)
    }
  }
}
