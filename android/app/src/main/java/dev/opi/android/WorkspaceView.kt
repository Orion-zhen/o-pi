package dev.opi.android

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.webkit.MimeTypeMap
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat.Type
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException

private const val ORIGIN = "https://${WebViewAssetLoader.DEFAULT_DOMAIN}"
private const val CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; " +
    "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; " +
    "base-uri 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'none'"

private class GuiAssets(
    private val context: Context,
    private val incoming: IncomingFiles,
    private val preview: (WebResourceRequest) -> WebResourceResponse?,
) : WebViewClient() {
    private val headers = mapOf("Content-Security-Policy" to CSP, "X-Content-Type-Options" to "nosniff",
        "Referrer-Policy" to "no-referrer", "Cache-Control" to "no-store")

    private fun asset(file: String): WebResourceResponse? {
        if (".." in file.split('/') || '\\' in file) return null
        val stream = try {
            context.assets.open("gui/$file")
        } catch (_: FileNotFoundException) {
            return null
        }
        val mime = when (val extension = file.substringAfterLast('.')) {
            "js", "mjs" -> "text/javascript"
            "wasm" -> "application/wasm"
            "webmanifest" -> "application/manifest+json"
            else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "application/octet-stream"
        }
        return WebResourceResponse(mime, if (mime.startsWith("text/")) "UTF-8" else null, 200, "OK", headers, stream)
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
        val url = request.url
        val path = url.path
        val result = when {
            url.scheme != "https" || url.authority != WebViewAssetLoader.DEFAULT_DOMAIN || path == null -> null
            path == "/api/file" -> preview(request)
            path.startsWith("/api/incoming/") -> path.removePrefix("/api/incoming/").toIntOrNull()?.let(incoming::response)
            path.startsWith("/api/") -> null
            else -> asset(path.removePrefix("/").ifEmpty { "index.html" })
        }
        return result ?: WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), null)
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val url = request.url
        if (!request.isForMainFrame || url.host == WebViewAssetLoader.DEFAULT_DOMAIN) return true
        if (request.hasGesture() && url.scheme in listOf("https", "http", "mailto")) {
            try {
                view.context.startActivity(Intent(Intent.ACTION_VIEW, url))
            } catch (_: ActivityNotFoundException) {
                Toast.makeText(view.context, "没有可打开此链接的应用", Toast.LENGTH_SHORT).show()
            }
        }
        return true
    }
}

class WorkspaceView(context: Context, root: File, chooseAttachment: () -> Unit, bars: (Boolean) -> Unit, chooseDirectory: () -> Unit) : FrameLayout(context) {
    val page = WebView(context)
    private val bridge = AndroidBridge(context, chooseAttachment, chooseDirectory) { dark, background ->
        setBackgroundColor(background)
        bars(dark)
    }
    @Volatile private var engine: EngineConnection? = null

    init {
        ViewCompat.setOnApplyWindowInsetsListener(this) { view, insets ->
            val padding = insets.getInsets(Type.systemBars() or Type.displayCutout() or Type.ime())
            view.setPadding(padding.left, padding.top, padding.right, padding.bottom)
            insets.inset(padding.left, padding.top, padding.right, padding.bottom)
        }
        addView(page)
        page.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowContentAccess = false
            allowFileAccess = false
            blockNetworkLoads = true
        }
        page.webViewClient = GuiAssets(context, bridge.incoming) { engine?.file(it) }
        listen("opiAndroid") { data, reply -> bridge.receive(JSONObject(data), reply) }
        listen("opiEngine") { data, reply ->
            when {
                data.startsWith("connect:") -> {
                    val id = data.removePrefix("connect:").toIntOrNull() ?: return@listen
                    engine?.close()
                    engine = EngineConnection(context, root.path, id, reply)
                }
                data.startsWith("close:") -> {
                    val current = engine ?: return@listen
                    if (data != "close:${current.id}") return@listen
                    current.close()
                    engine = null
                }
                else -> engine?.sendIfReady(data)
            }
        }
        val accent = if (Build.VERSION.SDK_INT >= 31) "?accent=%06X".format(context.getColor(android.R.color.system_accent1_600) and 0xffffff) else ""
        page.loadUrl("$ORIGIN/$accent")
    }

    private fun listen(name: String, receive: (String, JavaScriptReplyProxy) -> Unit) {
        WebViewCompat.addWebMessageListener(page, name, setOf(ORIGIN)) { _, message, _, main, reply ->
            if (main) message.data?.let { receive(it, reply) }
        }
    }

    fun accept(intent: Intent) = bridge.accept(intent)
    fun share(uris: List<Uri>, camera: File?) = bridge.share(uris, camera)
    fun directorySelected(tree: Uri?) = bridge.directorySelected(tree)

    fun back(leave: () -> Unit) {
        // 让共享界面先按 Escape 关闭最上层的菜单、设置或预览。
        page.evaluateJavascript("(document.activeElement || document).dispatchEvent(new KeyboardEvent('keydown', " +
            "{key:'Escape', bubbles:true, cancelable:true}))") { if (it != "false") leave() }
    }

    fun destroy() {
        bridge.close()
        WebViewCompat.removeWebMessageListener(page, "opiAndroid")
        WebViewCompat.removeWebMessageListener(page, "opiEngine")
        engine?.close()
        removeView(page)
        page.destroy()
    }
}
