package dev.opi.android

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.webkit.MimeTypeMap
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat.Type
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import org.json.JSONObject
import java.io.FileNotFoundException

private const val CONNECT = "connect:"
private const val ORIGIN = "https://${WebViewAssetLoader.DEFAULT_DOMAIN}"
private const val CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; " +
    "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; " +
    "base-uri 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'none'"

private class GuiAssets(context: Context) : WebViewClient() {
    private val loader = WebViewAssetLoader.Builder().addPathHandler("/") { path ->
        val file = path.ifEmpty { "index.html" }
        if (".." in file.split('/') || '\\' in file) return@addPathHandler null
        val stream = try {
            context.assets.open("gui/$file")
        } catch (_: FileNotFoundException) {
            return@addPathHandler null
        }
        val mime = when (val extension = file.substringAfterLast('.')) {
            "js" -> "text/javascript"
            "webmanifest" -> "application/manifest+json"
            else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "application/octet-stream"
        }
        val headers = mapOf("Content-Security-Policy" to CSP, "X-Content-Type-Options" to "nosniff",
            "Referrer-Policy" to "no-referrer", "Cache-Control" to "no-store")
        WebResourceResponse(mime, if (mime.startsWith("text/")) "UTF-8" else null, 200, "OK", headers, stream)
    }.build()

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse =
        loader.shouldInterceptRequest(request.url) ?: WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), null)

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

class WorkspaceView(context: Context) : FrameLayout(context) {
    val page = WebView(context)
    private var engine: EngineConnection? = null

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
        page.webViewClient = GuiAssets(context)
        WebViewCompat.addWebMessageListener(page, "opiEngine", setOf(ORIGIN)) { _, message, _, main, reply ->
            if (!main) return@addWebMessageListener
            val data = message.data ?: return@addWebMessageListener
            if (!data.startsWith(CONNECT)) {
                engine?.sendIfReady(data)
                return@addWebMessageListener
            }
            val channel = data.removePrefix(CONNECT).toIntOrNull() ?: return@addWebMessageListener
            fun post(json: String) = reply.postMessage("""{"channel":$channel,"message":$json}""")
            engine?.close()
            engine = EngineConnection(context,
                onReady = { post("""{"kind":"ready"}""") },
                onMessage = ::post,
                onError = { post(JSONObject().put("kind", "disconnected").put("message", it).toString()) },
            )
        }
        page.loadUrl("$ORIGIN/")
    }

    fun back(leave: () -> Unit) {
        // 让共享界面先按 Escape 关闭最上层的菜单、设置或预览。
        page.evaluateJavascript("(document.activeElement || document).dispatchEvent(new KeyboardEvent('keydown', " +
            "{key:'Escape', bubbles:true, cancelable:true}))") { if (it != "false") leave() }
    }

    fun destroy() {
        WebViewCompat.removeWebMessageListener(page, "opiEngine")
        engine?.close()
        removeView(page)
        page.destroy()
    }
}
