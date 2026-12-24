package dev.opi.android

import android.app.ActivityManager
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Insets
import android.net.Uri
import android.os.Process
import android.provider.DocumentsContract
import android.view.WindowInsets
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 31)
class WorkspaceTest : WorkspaceFixture() {
    @Before
    fun prepareFiles() {
        root.resolve("示例.txt").writeText("来自手机存储。")
    }

    private fun keyboardHeight(height: Int) = instrumentation.runOnMainSync {
        val ime = WindowInsets.Type.ime()
        workspace.dispatchApplyWindowInsets(WindowInsets.Builder()
            .setInsets(ime, Insets.of(0, 0, 0, height)).setVisible(ime, height > 0).build())
    }

    private fun preview(name: String, text: String) {
        openFiles(name)
        click(".mobile-sidebar [aria-label=\"$name\"]")
        await("document.querySelector('.file-preview-body')?.innerText.includes('$text')")
    }

    @Test
    fun offlineWorkspace() = withWorkspace {
        val before = currentSession()
        click("[aria-label=菜单]")
        click(".mobile-sidebar [aria-label=新建会话]")
        await("sessionStorage.getItem('opi.session') && sessionStorage.getItem('opi.session') !== $before")
        awaitReady()
        val full = js("innerHeight").toInt()
        keyboardHeight(320)
        await("innerHeight === ${full - 320} && document.querySelector('.message-editor')?.getBoundingClientRect().bottom <= innerHeight")
        keyboardHeight(0)
        await("innerHeight === $full")
        openSettings()
        await("document.body.innerText.includes('界面外观')")
        back("设置")
        await("!document.querySelector('[role=dialog]')")
    }

    @Test
    fun reconnectAfterEngineExit() = withWorkspace {
        val engine = context.getSystemService(ActivityManager::class.java).runningAppProcesses.single {
            it.uid == Process.myUid() && it.processName == "${context.packageName}:engine"
        }
        val original = currentSession()
        deliver(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "未发送的草稿"))
        await("document.querySelector('.message-editor')?.value === '未发送的草稿'")
        Process.killProcess(engine.pid)
        await("sessionStorage.getItem('opi.session') && sessionStorage.getItem('opi.session') !== $original")
        awaitReady()
        assertEquals("\"未发送的草稿\"", js("document.querySelector('.message-editor').value"))
        preview("示例.txt", "来自手机存储。")
    }

    @Test
    fun pickDirectory() = withWorkspace {
        val project = root.resolve("项目 A").apply { mkdirs() }
        project.resolve("说明.txt").writeText("项目正文")
        val original = currentSession()
        click("[aria-label=菜单]")
        await("document.querySelector('.mobile-sidebar [aria-label=工作区]')?.innerText.includes('手机存储')")
        click(".mobile-sidebar [aria-label=工作区]")
        button("打开文件夹")
        await("document.querySelector('.workspace-options button:not(:disabled)')?.offsetWidth")
        assertEquals(original, currentSession())
        selectedDirectory = DocumentsContract.buildTreeDocumentUri("cloud.documents", "project")
        button("打开文件夹")
        await("document.body.innerText.includes('无法获取本地路径')")
        selectedDirectory = DocumentsContract.buildTreeDocumentUri("com.android.externalstorage.documents",
            "primary:${project.relativeTo(storageRoot()).path}")
        button("打开文件夹")
        await("!document.querySelector('.mobile-sidebar') && sessionStorage.getItem('opi.session') !== $original")
        awaitReady()
        preview("说明.txt", "项目正文")
        back("文件预览")
        await("document.querySelector('.session-sidebar')?.inert")
        click("[aria-label=菜单]")
        click(".mobile-sidebar [aria-label=工作区]")
        click("[role=option][aria-label=\"${root.path}\"]")
        await("sessionStorage.getItem('opi.session') === $original")
    }

    @Test
    fun sharedFilesAndPreview() = withWorkspace {
        val image = root.resolve("相片.png")
        val bitmap = Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888)
        image.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        deliver(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "现有草稿"))
        val streams = arrayListOf(context.fileUri(root.resolve("示例.txt")), context.fileUri(image))
        deliver(Intent(Intent.ACTION_SEND_MULTIPLE).putExtra(Intent.EXTRA_TEXT, "补充说明")
            .putParcelableArrayListExtra(Intent.EXTRA_STREAM, streams))
        await("document.querySelector('.message-editor')?.value === '现有草稿\\n补充说明'")
        await("document.querySelector('[aria-label=\"预览附件 示例.txt\"]') && document.querySelector('.image-preview img')?.naturalWidth === 8")
        val camera = context.cacheDir.resolve("camera").apply { mkdirs() }
        val photo = image.copyTo(camera.resolve("拍照.png"))
        instrumentation.runOnMainSync { workspace.bridge.sharePhoto(photo) }
        await("document.querySelectorAll('.image-preview img').length === 2")
        deliver(Intent(Intent.ACTION_VIEW, Uri.fromFile(image)))
        await("document.querySelector('.file-preview-body img')?.naturalWidth === 8")
        assertFalse(photo.exists())
        val shared = camera.resolve("外部.txt")
        shared.writeText("没有本地路径的内容")
        val existing = root.resolve("attachments").apply { mkdirs() }.resolve(shared.name)
        existing.writeText("保留原文件")
        deliver(Intent(Intent.ACTION_VIEW, context.fileUri(shared)))
        await("document.querySelector('.file-preview-body')?.innerText.includes('没有本地路径的内容')")
        assertEquals("保留原文件", existing.readText())
        assertEquals(shared.readText(), root.resolve("attachments/外部 (1).txt").readText())
    }
}
