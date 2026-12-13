package dev.inkshine.app

import org.json.JSONObject
import java.io.InputStream

data class HostAssetResponse(
  val mimeType: String,
  val stream: InputStream,
)

interface HostBackend {
  fun getWorkspaceRoot(): String?
  fun invokeRpc(method: String, params: JSONObject): Any?
  fun openAssetStream(docPath: String, relativeAsset: String): HostAssetResponse?
  fun close() {}
}

object RpcResults {
  fun ok(value: Any?): JSONObject = JSONObject().apply {
    put("ok", true)
    put("value", value ?: JSONObject.NULL)
  }

  fun notFound(path: String): JSONObject = err(
    JSONObject().apply {
      put("_tag", "NotFoundError")
      put("path", path)
    },
  )

  fun pathEscape(path: String, root: String): JSONObject = err(
    JSONObject().apply {
      put("_tag", "PathEscapeError")
      put("path", path)
      put("root", root)
    },
  )

  fun conflict(
    path: String,
    expectedHash: String,
    actualHash: String,
    diskContent: String? = null,
  ): JSONObject = err(
    JSONObject().apply {
      put("_tag", "ConflictError")
      put("path", path)
      put("expectedHash", expectedHash)
      put("actualHash", actualHash)
      if (diskContent != null) put("diskContent", diskContent)
    },
  )

  fun ioError(path: String, cause: String): JSONObject = err(
    JSONObject().apply {
      put("_tag", "IoError")
      put("path", path)
      put("cause", cause)
    },
  )

  fun validationError(message: String): JSONObject = err(
    JSONObject().apply {
      put("_tag", "ValidationError")
      put("message", message)
    },
  )

  fun unsupported(message: String): JSONObject = err(
    JSONObject().apply {
      put("_tag", "UnsupportedError")
      put("message", message)
    },
  )

  private fun err(errorObj: JSONObject): JSONObject = JSONObject().apply {
    put("ok", false)
    put("error", errorObj)
  }
}
