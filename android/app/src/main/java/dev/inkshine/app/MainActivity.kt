package dev.inkshine.app

import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import kotlinx.coroutines.CompletableDeferred
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File

class MainActivity : AppCompatActivity() {

  companion object {
    private const val APP_HOST = "appassets.androidplatform.net"
    private const val APP_URL = "https://$APP_HOST/assets/www/index.html"
    private const val MAX_PICKED_SSH_FILE_BYTES = 512 * 1024
  }

  private lateinit var container: FrameLayout
  private lateinit var webView: WebView
  private lateinit var webBridge: WebBridge
  private lateinit var safBackend: SafWorkspaceBackend
  private lateinit var storage: LocalAppStorage
  private lateinit var sshKeyStore: SshKeyStore
  private lateinit var sshKeyAgent: SshKeyAgent
  private lateinit var sshTunnelController: SshTunnelController
  private var screenOffReceiver: BroadcastReceiver? = null

  private var lastInsets: WindowInsetsCompat? = null
  private var globalLayoutListener: ViewTreeObserver.OnGlobalLayoutListener? = null
  private var pendingFolderPick: CompletableDeferred<String?>? = null
  private var pendingFilePick: CompletableDeferred<String?>? = null
  private var pendingBytesPick: CompletableDeferred<WebBridge.PickedFileData?>? = null
  private var pendingTermuxPermission: CompletableDeferred<Boolean>? = null
  private var pendingBiometricAuth: CompletableDeferred<Boolean>? = null

  private val openTreeLauncher = registerForActivityResult(
    ActivityResultContracts.OpenDocumentTree(),
  ) { uri ->
    val deferred = pendingFolderPick
    pendingFolderPick = null
    if (uri == null) {
      deferred?.complete(null)
      return@registerForActivityResult
    }
    val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
    runCatching { contentResolver.takePersistableUriPermission(uri, flags) }
    val record = safBackend.registerTreeUri(uri)
    storage.rememberWorkspace(record.virtualRoot)
    deferred?.complete(record.virtualRoot)
  }

  private val openFileLauncher = registerForActivityResult(
    ActivityResultContracts.OpenDocument(),
  ) { uri ->
    val deferred = pendingFilePick
    pendingFilePick = null
    if (uri == null) {
      deferred?.complete(null)
      return@registerForActivityResult
    }
    val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
    runCatching { contentResolver.takePersistableUriPermission(uri, flags) }
    val virtualPath = safBackend.registerSingleFileUri(uri)
    deferred?.complete(virtualPath)
  }

  private val openBytesLauncher = registerForActivityResult(
    ActivityResultContracts.OpenDocument(),
  ) { uri ->
    val deferred = pendingBytesPick
    pendingBytesPick = null
    if (uri == null) {
      deferred?.complete(null)
      return@registerForActivityResult
    }
    val data = runCatching { readPickedBytes(uri) }.getOrNull()
    deferred?.complete(data)
  }

  private val termuxPermLauncher = registerForActivityResult(
    ActivityResultContracts.RequestPermission(),
  ) { granted ->
    val deferred = pendingTermuxPermission
    pendingTermuxPermission = null
    deferred?.complete(granted)
  }

  private val backCallback = object : OnBackPressedCallback(true) {
    override fun handleOnBackPressed() {
      webView.evaluateJavascript(
        "window.__inkshineAndroidHandleBack ? window.__inkshineAndroidHandleBack() : false",
      ) { rawResult ->
        if (rawResult?.trim() != "true") {
          isEnabled = false
          onBackPressedDispatcher.onBackPressed()
          isEnabled = true
        }
      }
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    WindowCompat.setDecorFitsSystemWindows(window, false)

    val baseDir = File(filesDir, "inkshine")
    storage = LocalAppStorage(baseDir, AndroidKeyStoreCipher("inkshine_remote_token_wrap_v1"))
    safBackend = SafWorkspaceBackend(applicationContext, storage)
    val termuxController = TermuxController(applicationContext)
    val biometricCipher = AndroidBiometricKeyCipher(applicationContext)
    sshKeyStore = SshKeyStore(baseDir, biometricCipher = biometricCipher)
    val initialConnConfig = storage.loadConnectionConfig()
    sshKeyAgent = SshKeyAgent(
      initialTtlMinutes = initialConnConfig.sshAgentTtlMinutes,
      initialLockOnScreenOff = initialConnConfig.sshAgentLockOnScreenOff,
    )
    sshTunnelController = SshTunnelController(sshKeyStore, sshKeyAgent)

    val receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context?, intent: Intent?) {
        if (intent?.action == Intent.ACTION_SCREEN_OFF) {
          if (::webBridge.isInitialized) {
            webBridge.onScreenOff()
          } else {
            sshKeyAgent.onScreenOff()
          }
        }
      }
    }
    screenOffReceiver = receiver
    ContextCompat.registerReceiver(
      this,
      receiver,
      IntentFilter(Intent.ACTION_SCREEN_OFF),
      ContextCompat.RECEIVER_NOT_EXPORTED,
    )

    if ((applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
      WebView.setWebContentsDebuggingEnabled(true)
    }

    val initialPalette = ThemeManager.paletteForPreference(
      storage.loadSettings().optString("theme", "system"),
      ThemeManager.isSystemDark(this),
    )
    val initialSurface = runCatching {
      Color.parseColor(initialPalette.optString("surface", "#21252b"))
    }.getOrElse { Color.parseColor("#21252b") }
    val initialBg = runCatching {
      Color.parseColor(initialPalette.optString("background", "#181a1f"))
    }.getOrElse { Color.parseColor("#181a1f") }

    container = FrameLayout(this).apply {
      setBackgroundColor(initialSurface)
    }
    webView = WebView(this).apply {
      setBackgroundColor(initialBg)
      layoutParams = FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      )
    }
    container.addView(webView)
    setContentView(container)

    webBridge = WebBridge(
      context = applicationContext,
      webView = webView,
      storage = storage,
      safBackend = safBackend,
      termuxController = termuxController,
      sshKeyStore = sshKeyStore,
      sshKeyAgent = sshKeyAgent,
      sshTunnelController = sshTunnelController,
      hostCallbacks = object : WebBridge.HostUiCallbacks {
        override suspend fun pickSafFolder(): String? {
          val deferred = CompletableDeferred<String?>()
          pendingFolderPick?.complete(null)
          pendingFolderPick = deferred
          runOnUiThread { openTreeLauncher.launch(null) }
          return deferred.await()
        }

        override suspend fun pickSafFile(): String? {
          val deferred = CompletableDeferred<String?>()
          pendingFilePick?.complete(null)
          pendingFilePick = deferred
          runOnUiThread { openFileLauncher.launch(arrayOf("text/*", "application/json", "*/*")) }
          return deferred.await()
        }

        override suspend fun pickSshKeyFile(): WebBridge.PickedFileData? = pickDocumentBytes()

        override suspend fun pickSshConfigFile(): WebBridge.PickedFileData? = pickDocumentBytes()

        override suspend fun requestTermuxPermission(): Boolean {
          if (termuxController.hasRunCommandPermission()) return true
          val deferred = CompletableDeferred<Boolean>()
          pendingTermuxPermission?.complete(false)
          pendingTermuxPermission = deferred
          runOnUiThread { termuxPermLauncher.launch(TermuxController.PERMISSION_RUN_COMMAND) }
          return deferred.await()
        }

        override suspend fun authenticateBiometric(title: String, subtitle: String): Boolean {
          val deferred = CompletableDeferred<Boolean>()
          runOnUiThread {
            pendingBiometricAuth?.complete(false)
            pendingBiometricAuth = deferred
            if (isFinishing || isDestroyed) {
              pendingBiometricAuth = null
              deferred.complete(false)
              return@runOnUiThread
            }
            try {
              val prompt = BiometricPrompt(
                this@MainActivity,
                ContextCompat.getMainExecutor(this@MainActivity),
                object : BiometricPrompt.AuthenticationCallback() {
                  override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    if (pendingBiometricAuth === deferred) pendingBiometricAuth = null
                    deferred.complete(true)
                  }

                  override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    if (pendingBiometricAuth === deferred) pendingBiometricAuth = null
                    deferred.complete(false)
                  }

                  override fun onAuthenticationFailed() {
                    // Keep the prompt open so the user can retry.
                  }
                },
              )
              val promptInfo = BiometricPrompt.PromptInfo.Builder()
                .setTitle(title)
                .setSubtitle(subtitle)
                .setAllowedAuthenticators(AndroidBiometricKeyCipher.allowedAuthenticators())
                .build()
              prompt.authenticate(promptInfo)
            } catch (_: Exception) {
              if (pendingBiometricAuth === deferred) pendingBiometricAuth = null
              deferred.complete(false)
            }
          }
          return deferred.await()
        }

        override fun openExternalUrl(url: String) {
          openSafeExternalUrl(url)
        }

        override fun closeActivity() {
          runOnUiThread { finish() }
        }

        override fun updateSystemBars(isLight: Boolean, surfaceColorHex: String) {
          runOnUiThread {
            runCatching { container.setBackgroundColor(Color.parseColor(surfaceColorHex)) }
            val controller = WindowInsetsControllerCompat(window, webView)
            controller.isAppearanceLightStatusBars = isLight
            controller.isAppearanceLightNavigationBars = isLight
          }
        }
      },
    )

    val launchPaths = extractIncomingPaths(intent)
    if (launchPaths.isNotEmpty()) {
      webBridge.setInitialLaunchFiles(launchPaths)
    }

    val assetLoader = WebViewAssetLoader.Builder()
      .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
      .build()

    webView.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      allowFileAccess = false
      allowContentAccess = false
      javaScriptCanOpenWindowsAutomatically = false
      setSupportMultipleWindows(false)
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
    }

    webView.addJavascriptInterface(webBridge, "__inkshineAndroidNative")

    webView.webViewClient = object : WebViewClient() {
      override fun shouldInterceptRequest(
        view: WebView,
        request: WebResourceRequest,
      ): WebResourceResponse? {
        val url = request.url
        if (url.host == APP_HOST && url.path?.startsWith("/inkshine-asset") == true) {
          val doc = url.getQueryParameter("doc")
          val asset = url.getQueryParameter("asset")
          if (doc.isNullOrBlank() || asset.isNullOrBlank()) {
            return WebResourceResponse(
              "text/plain",
              "utf-8",
              400,
              "Bad Request",
              null,
              ByteArrayInputStream(ByteArray(0)),
            )
          }
          val assetRes = webBridge.openAssetStream(doc, asset)
          return if (assetRes != null) {
            val rawMime = assetRes.mimeType.trim().lowercase()
            val safeMime = when {
              rawMime.startsWith("text/html") ||
                rawMime.startsWith("application/xhtml+xml") ||
                rawMime.startsWith("text/javascript") ||
                rawMime.startsWith("application/javascript") ||
                rawMime.startsWith("application/ecmascript") -> "text/plain"
              else -> assetRes.mimeType
            }
            WebResourceResponse(
              safeMime,
              null,
              200,
              "OK",
              mapOf(
                "Cache-Control" to "no-store",
                "X-Content-Type-Options" to "nosniff",
                "Content-Security-Policy" to "default-src 'none'; sandbox",
              ),
              assetRes.stream,
            )
          } else {
            WebResourceResponse(
              "text/plain",
              "utf-8",
              404,
              "Not Found",
              null,
              ByteArrayInputStream(ByteArray(0)),
            )
          }
        }
        return assetLoader.shouldInterceptRequest(url)
      }

      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val uri = request.url
        val path = uri.path ?: ""
        if (uri.scheme == "https" &&
          uri.host == APP_HOST &&
          (path.isEmpty() || path == "/" || path == "/assets/www/index.html")
        ) {
          return false
        }
        openSafeExternalUrl(uri.toString())
        return true
      }

      override fun onPageFinished(view: WebView?, url: String?) {
        super.onPageFinished(view, url)
        ViewCompat.requestApplyInsets(container)
      }
    }

    ViewCompat.setOnApplyWindowInsetsListener(container) { _, insets ->
      lastInsets = insets
      applyContainerInsets(insets)
      webBridge.updateSafeAreaInsets(0, 0, 0, 0)
      WindowInsetsCompat.CONSUMED
    }

    val listener = ViewTreeObserver.OnGlobalLayoutListener {
      applyContainerInsets(lastInsets)
    }
    globalLayoutListener = listener
    window.decorView.viewTreeObserver.addOnGlobalLayoutListener(listener)
    ViewCompat.requestApplyInsets(container)

    onBackPressedDispatcher.addCallback(this, backCallback)
    webView.loadUrl(APP_URL)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    val paths = extractIncomingPaths(intent)
    if (paths.isNotEmpty()) {
      webBridge.openPathsInUi(paths)
    }
  }

  override fun onResume() {
    super.onResume()
    webView.onResume()
    webBridge.onAppResume()
  }

  override fun onPause() {
    webBridge.triggerFlush()
    webView.onPause()
    super.onPause()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    webBridge.onAppConfigurationChanged()
  }

  override fun onDestroy() {
    val listener = globalLayoutListener
    globalLayoutListener = null
    if (listener != null && window.decorView.viewTreeObserver.isAlive) {
      window.decorView.viewTreeObserver.removeOnGlobalLayoutListener(listener)
    }
    val receiver = screenOffReceiver
    screenOffReceiver = null
    if (receiver != null) {
      runCatching { unregisterReceiver(receiver) }
    }
    pendingBiometricAuth?.complete(false)
    pendingBiometricAuth = null
    webBridge.destroy()
    webView.destroy()
    super.onDestroy()
  }

  private fun measureCaptionOverlayPx(): Int {
    val captionId = resources.getIdentifier("caption", "id", "android")
    if (captionId == 0) return 0
    val captionView = window.decorView.findViewById<View>(captionId) ?: return 0
    if (captionView.visibility != View.VISIBLE || captionView.height <= 0) return 0

    val captionPos = IntArray(2)
    val containerPos = IntArray(2)
    captionView.getLocationInWindow(captionPos)
    container.getLocationInWindow(containerPos)
    return SystemInsetLayout.computeCaptionOverlapPx(
      captionVisible = true,
      captionBottomInWindow = captionPos[1] + captionView.height,
      containerTopInWindow = containerPos[1],
    )
  }

  private fun applyContainerInsets(insets: WindowInsetsCompat?) {
    val effective = insets ?: ViewCompat.getRootWindowInsets(container)
    val bars = effective?.getInsets(
      WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
    )
    val caption = effective?.getInsets(WindowInsetsCompat.Type.captionBar())
    val ime = effective?.getInsets(WindowInsetsCompat.Type.ime())
    val captionOverlayPx = measureCaptionOverlayPx()

    val pad = SystemInsetLayout.computeContainerPadding(
      systemLeft = bars?.left ?: 0,
      systemTop = bars?.top ?: 0,
      systemRight = bars?.right ?: 0,
      systemBottom = bars?.bottom ?: 0,
      captionTop = caption?.top ?: 0,
      imeBottom = ime?.bottom ?: 0,
      captionOverlayPx = captionOverlayPx,
    )

    if (
      container.paddingLeft != pad.left ||
      container.paddingTop != pad.top ||
      container.paddingRight != pad.right ||
      container.paddingBottom != pad.bottom
    ) {
      container.setPadding(pad.left, pad.top, pad.right, pad.bottom)
      webBridge.updateSafeAreaInsets(0, 0, 0, 0)
    }
  }

  private fun extractIncomingPaths(intent: Intent?): List<String> {
    if (intent == null) return emptyList()
    val out = ArrayList<String>()
    when (intent.action) {
      Intent.ACTION_VIEW -> {
        intent.data?.let { uri ->
          if (uri.scheme == "content") {
            out.add(safBackend.registerSingleFileUri(uri))
          }
        }
      }
      Intent.ACTION_SEND -> {
        @Suppress("DEPRECATION")
        val streamUri = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
        if (streamUri != null && streamUri.scheme == "content") {
          out.add(safBackend.registerSingleFileUri(streamUri))
        }
      }
    }
    return out
  }

  private suspend fun pickDocumentBytes(): WebBridge.PickedFileData? {
    val deferred = CompletableDeferred<WebBridge.PickedFileData?>()
    pendingBytesPick?.complete(null)
    pendingBytesPick = deferred
    runOnUiThread { openBytesLauncher.launch(arrayOf("*/*")) }
    return deferred.await()
  }

  private fun readPickedBytes(uri: Uri): WebBridge.PickedFileData {
    var displayName = uri.lastPathSegment?.substringAfterLast('/')?.trim().orEmpty()
    contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
      if (cursor.moveToFirst()) {
        val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        if (idx >= 0) {
          cursor.getString(idx)?.trim()?.takeIf { it.isNotEmpty() }?.let { displayName = it }
        }
      }
    }
    if (displayName.isEmpty()) displayName = "imported"

    val out = ByteArrayOutputStream()
    val buf = ByteArray(8192)
    contentResolver.openInputStream(uri)?.use { input ->
      var total = 0
      while (true) {
        val read = input.read(buf)
        if (read <= 0) break
        total += read
        if (total > MAX_PICKED_SSH_FILE_BYTES) {
          throw IllegalArgumentException("Selected file exceeds 512 KB limit")
        }
        out.write(buf, 0, read)
      }
    } ?: throw IllegalStateException("Could not open selected file")

    return WebBridge.PickedFileData(name = displayName, bytes = out.toByteArray())
  }

  private fun openSafeExternalUrl(rawUrl: String) {
    val parsed = runCatching { Uri.parse(rawUrl) }.getOrNull() ?: return
    val scheme = parsed.scheme?.lowercase() ?: return
    if (scheme !in setOf("http", "https", "mailto")) return
    runCatching {
      startActivity(Intent(Intent.ACTION_VIEW, parsed).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
  }
}
