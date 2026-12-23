package dev.opi.android

import android.app.ActivityManager
import android.graphics.Insets
import android.os.Process
import android.view.Surface
import android.view.WindowInsets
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

    private fun newSession() {
        val before = currentSession()
        click("[aria-label=菜单]")
        click(".mobile-sidebar .session-create")
        await("sessionStorage.getItem('opi.session') && sessionStorage.getItem('opi.session') !== $before")
        await("!document.querySelector('.mobile-sidebar')")
        awaitReady()
    }

    private fun previewSample() {
        openFiles("示例.txt")
        click(".mobile-sidebar [aria-label=\"示例.txt\"]")
        await("document.querySelector('.file-preview-body')?.innerText.includes('这是手机上的私有工作区。')")
    }

    @Test
    @SdkSuppress(minSdkVersion = 36)
    fun rotationAndRebind() = withWorkspace { screen ->
        newSession()
        val selected = currentSession()
        for (rotation in listOf(Surface.ROTATION_90, Surface.ROTATION_0)) {
            screen.setRotation(rotation)
            await(if (rotation == Surface.ROTATION_90) "innerWidth > innerHeight" else "innerWidth < innerHeight")
            recreateWorkspace()
            awaitReady()
            assertEquals(selected, currentSession())
        }
    }

    @Test
    fun reconnectAfterEngineExit() = withWorkspace {
        val engine = context.getSystemService(ActivityManager::class.java).runningAppProcesses.single {
            it.uid == Process.myUid() && it.processName == "${context.packageName}:engine"
        }
        Process.killProcess(engine.pid)
        await("document.body.innerText.includes('连接已断开') && document.body.innerText.includes('引擎进程已退出')")
        button("重新连接")
        awaitReady()
        previewSample()
    }

    @Test
    fun offlineWorkspace() = withWorkspace {
        // 注入 IME 遮挡高度，不在用户手机上弹出输入法。
        val full = js("innerHeight").toInt()
        keyboardHeight(320)
        await("innerHeight === ${full - 320} && document.querySelector('.message-editor')?.getBoundingClientRect().bottom <= innerHeight")
        keyboardHeight(0)
        await("innerHeight === $full")
        openSettings()
        await("document.body.innerText.includes('界面外观')")
        back("设置")
        await("!document.querySelector('[role=dialog]')")
        newSession()
        backgroundAndResume()
        previewSample()
        back("文件预览")
        await("document.querySelector('.chat-workspace')?.dataset.inspector === 'closed'")
    }
}
