package dev.opi.android

import android.graphics.Insets
import android.view.View
import android.view.WindowInsets
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 31)
class WorkspaceTest : WorkspaceFixture() {
    private fun keyboardHeight(height: Int) {
        instrumentation.runOnMainSync {
            val ime = WindowInsets.Type.ime()
            workspace.dispatchApplyWindowInsets(WindowInsets.Builder()
                .setInsets(ime, Insets.of(0, 0, 0, height)).setVisible(ime, height > 0).build())
        }
    }

    @Test
    fun offlineWorkspace() = withWorkspace {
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
        checkLocalGui()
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
