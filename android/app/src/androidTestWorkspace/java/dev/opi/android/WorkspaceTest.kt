package dev.opi.android

import android.graphics.Insets
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.media.ImageReader
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 31)
class WorkspaceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private lateinit var workspace: WorkspaceView
    private val page get() = workspace.page

    private fun js(script: String): String {
        val result = LinkedBlockingQueue<String>()
        instrumentation.runOnMainSync { page.evaluateJavascript(script) { result.add(it) } }
        return result.poll(5, TimeUnit.SECONDS) ?: error("脚本超时: $script")
    }

    private fun await(condition: String) {
        val end = SystemClock.elapsedRealtime() + 15000
        while (js("Boolean($condition)") != "true") {
            if (SystemClock.elapsedRealtime() > end) {
                error("等待 $condition 超时: ${js("[location.href,document.visibilityState,document.body?.innerText.slice(0,600)]")}")
            }
            Thread.sleep(80)
        }
    }

    private fun click(selector: String) {
        val button = "document.querySelector('$selector')"
        await("$button?.offsetWidth && !$button.disabled && !$button.closest('[inert]')")
        js("$button.click()")
    }

    @Test
    fun offlineWorkspace() {
        // 只向内存表面绘制，不启动 Activity，不向物理屏幕派发输入。
        ImageReader.newInstance(412, 892, PixelFormat.RGBA_8888, 2).use { surface ->
            surface.setOnImageAvailableListener({ it.acquireLatestImage()?.close() }, Handler(Looper.getMainLooper()))
            val displays = context.getSystemService(DisplayManager::class.java)
            val screen = checkNotNull(displays.createVirtualDisplay("opi-test", 412, 892, 160, surface.surface,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY))
            try {
                val type = LayoutParams.TYPE_PRIVATE_PRESENTATION
                val window = context.createWindowContext(screen.display, type, null)
                val manager = window.getSystemService(WindowManager::class.java)
                instrumentation.runOnMainSync {
                    workspace = WorkspaceView(window)
                    manager.addView(workspace, LayoutParams(type, LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_NOT_TOUCHABLE))
                    WebViewCompat.addDocumentStartJavaScript(page, """
                        window.requests = [];
                        const send = window.fetch;
                        window.fetch = (...args) => { requests.push(String(args[0])); return send(...args); };
                        window.WebSocket = class extends WebSocket {
                            constructor(...args) { requests.push(String(args[0])); super(...args); }
                        };
                    """.trimIndent(), setOf("https://${WebViewAssetLoader.DEFAULT_DOMAIN}"))
                    workspace.openWorkspace()
                }
                try {
                    browse()
                } finally {
                    instrumentation.runOnMainSync {
                        manager.removeViewImmediate(workspace)
                        workspace.destroy()
                    }
                }
            } finally {
                screen.release()
            }
        }
    }

    private fun keyboardHeight(height: Int) {
        instrumentation.runOnMainSync {
            val ime = WindowInsets.Type.ime()
            workspace.dispatchApplyWindowInsets(WindowInsets.Builder()
                .setInsets(ime, Insets.of(0, 0, 0, height)).setVisible(ime, height > 0).build())
        }
    }

    private fun browse() {
        await("document.querySelector('.connection-status')?.dataset.state === '就绪'")
        assertEquals("true", js("!window.opi && !!window.opiEngine && innerWidth < 768"))
        // 注入 IME 遮挡高度，不在用户手机上弹出输入法。
        val full = js("innerHeight").toInt()
        keyboardHeight(320)
        await("innerHeight === ${full - 320} && document.querySelector('.message-editor')?.getBoundingClientRect().bottom <= innerHeight")
        keyboardHeight(0)
        await("innerHeight === $full")
        click("[aria-label=菜单]")
        click(".mobile-sidebar [aria-label=设置]")
        await("document.body.innerText.includes('界面外观')")
        instrumentation.runOnMainSync { workspace.back { error("设置未处理返回") } }
        await("!document.querySelector('[role=dialog]')")
        // 每次都等共享界面收到新的 selected，不能靠一次合并帧跨过发送窗口。
        repeat(5) {
            val before = js("sessionStorage.getItem('opi.session')")
            click("[aria-label=菜单]")
            click(".mobile-sidebar .session-create")
            await("sessionStorage.getItem('opi.session') && sessionStorage.getItem('opi.session') !== $before")
            await("!document.querySelector('.mobile-sidebar') && document.querySelector('.connection-status')?.dataset.state === '就绪'")
        }
        instrumentation.runOnMainSync { workspace.visibility = View.INVISIBLE }
        await("document.hidden")
        instrumentation.runOnMainSync { workspace.visibility = View.VISIBLE }
        await("!document.hidden")
        click("[aria-label=菜单]")
        click(".mobile-sidebar .workbench-pane-tabs button:last-child")
        click(".mobile-sidebar [aria-label=\"示例.txt\"]")
        await("document.querySelector('.file-preview-body')?.innerText.includes('这是手机上的私有工作区。')")
        instrumentation.runOnMainSync { workspace.back { error("文件预览未处理返回") } }
        await("document.querySelector('.chat-workspace')?.dataset.inspector === 'closed'")
        assertEquals("[]", js("requests.filter(url => url.includes('/api/'))"))
        // 正式资源加载器拒绝外站。只替换测试页面的内容来源，沿用同一 WebView 上的消息桥。
        instrumentation.runOnMainSync {
            page.webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) =
                    WebResourceResponse("text/html", "UTF-8", "<body>external</body>".byteInputStream())
            }
            page.loadUrl("https://external.invalid/")
        }
        await("location.origin === 'https://external.invalid' && document.body?.innerText === 'external'")
        assertEquals("true", js("typeof window.opiEngine === 'undefined'"))
    }
}
