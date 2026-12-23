package dev.opi.android

import android.content.Context
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

abstract class WorkspaceFixture {
    protected val instrumentation = InstrumentationRegistry.getInstrumentation()
    protected val context = instrumentation.targetContext
    protected val root = checkNotNull(context.getExternalFilesDir(null))
    protected lateinit var workspace: WorkspaceView
    protected var selectedDirectory: Uri? = null

    protected fun js(script: String): String {
        val result = LinkedBlockingQueue<String>()
        instrumentation.runOnMainSync { workspace.page.evaluateJavascript(script) { result.add(it) } }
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

    protected fun awaitReady() = await("document.querySelector('.connection-status')?.dataset.state === '就绪'")

    protected fun currentSession() = js("sessionStorage.getItem('opi.session')")

    protected fun click(selector: String) = activate("document.querySelector('$selector')")

    protected fun button(text: String) = activate("[...document.querySelectorAll('button')].find(b => b.offsetWidth && b.textContent === '$text')")

    private fun activate(button: String) {
        await("$button?.offsetWidth && !$button.disabled && !$button.closest('[inert]')")
        js("$button.click()")
    }

    protected fun openSettings() {
        click("[aria-label=菜单]")
        click(".mobile-sidebar [aria-label=设置]")
    }

    protected fun openFiles(expected: String) {
        click("[aria-label=菜单]")
        click(".mobile-sidebar .workbench-pane-tabs button:last-child")
        await("document.querySelector('.mobile-sidebar [aria-label=\"$expected\"]')?.offsetWidth")
    }

    protected fun back(panel: String) = instrumentation.runOnMainSync {
        workspace.back { error("${panel}未处理返回") }
    }

    private fun attach(window: Context) = instrumentation.runOnMainSync {
        workspace = WorkspaceView(window, root, chooseAttachment = {}, bars = {}) { workspace.directorySelected(selectedDirectory) }
        window.getSystemService(WindowManager::class.java).addView(workspace, LayoutParams(
            LayoutParams.TYPE_PRIVATE_PRESENTATION, LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_NOT_TOUCHABLE))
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
                    awaitReady()
                    test(screen)
                } finally {
                    detach()
                }
            } finally {
                screen.release()
            }
        }
    }
}
