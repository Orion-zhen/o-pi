package dev.opi.android

import android.app.ActivityManager
import android.content.Context
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

abstract class WorkspaceFixture {
    protected val instrumentation = InstrumentationRegistry.getInstrumentation()
    protected val context = instrumentation.targetContext
    protected lateinit var workspace: WorkspaceView
    protected val page get() = workspace.page

    protected fun js(script: String): String {
        val result = LinkedBlockingQueue<String>()
        instrumentation.runOnMainSync { page.evaluateJavascript(script) { result.add(it) } }
        return result.poll(5, TimeUnit.SECONDS) ?: error("脚本超时: $script")
    }

    protected fun await(condition: String) {
        val end = SystemClock.elapsedRealtime() + 15000
        while (js("Boolean($condition)") != "true") {
            if (SystemClock.elapsedRealtime() > end) {
                error("等待 $condition 超时: ${js("[location.href,document.visibilityState,document.body?.innerText.slice(0,600)]")}")
            }
            Thread.sleep(80)
        }
    }

    protected fun click(selector: String) = activate("document.querySelector('$selector')")

    protected fun activate(button: String) {
        await("$button?.offsetWidth && !$button.disabled && !$button.closest('[inert]')")
        js("$button.click()")
    }

    private fun attach(window: Context) = instrumentation.runOnMainSync {
        workspace = WorkspaceView(window)
        window.getSystemService(WindowManager::class.java).addView(workspace, LayoutParams(
            LayoutParams.TYPE_PRIVATE_PRESENTATION, LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_NOT_TOUCHABLE))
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

    private fun detach() = instrumentation.runOnMainSync {
        workspace.context.getSystemService(WindowManager::class.java).removeViewImmediate(workspace)
        workspace.destroy()
    }

    protected fun backgroundAndResume() {
        instrumentation.runOnMainSync { workspace.visibility = View.INVISIBLE }
        await("document.hidden")
        instrumentation.runOnMainSync { workspace.visibility = View.VISIBLE }
        await("!document.hidden")
    }

    protected fun recreateWorkspace() {
        val window = workspace.context
        detach()
        attach(window)
    }

    protected fun withWorkspace(test: (VirtualDisplay) -> Unit) {
        // 只向内存表面绘制，不启动 Activity，不向物理屏幕派发输入。
        ImageReader.newInstance(412, 892, PixelFormat.RGBA_8888, 2).use { surface ->
            surface.setOnImageAvailableListener({ it.acquireLatestImage()?.close() }, Handler(Looper.getMainLooper()))
            val displays = context.getSystemService(DisplayManager::class.java)
            val screen = checkNotNull(displays.createVirtualDisplay("opi-test", 412, 892, 160, surface.surface,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY))
            try {
                attach(context.createWindowContext(screen.display, LayoutParams.TYPE_PRIVATE_PRESENTATION, null))
                try {
                    await("document.querySelector('.connection-status')?.dataset.state === '就绪'")
                    test(screen)
                } finally {
                    detach()
                }
            } finally {
                screen.release()
            }
        }
    }

    protected fun enginePid() = context.getSystemService(ActivityManager::class.java).runningAppProcesses.single {
        it.uid == Process.myUid() && it.processName == "${context.packageName}:engine"
    }.pid

    protected fun reconnectAfterExit(pid: Int) {
        await("document.body.innerText.includes('连接已断开') && document.body.innerText.includes('可能已执行')")
        val message = js("document.body.innerText")
        check(message.contains("引擎进程已退出")) { message }
        activate("[...document.querySelectorAll('button')].find(b => b.textContent === '重新连接')")
        await("document.querySelector('.connection-status')?.dataset.state === '就绪'")
        assertNotEquals(pid, enginePid())
    }

    protected fun checkLocalGui() {
        instrumentation.runOnMainSync { assertEquals(true, page.settings.blockNetworkLoads) }
        assertEquals("[]", js("requests.filter(url => url.includes('/api/') || new URL(url, location.href).origin !== location.origin)"))
    }
}
