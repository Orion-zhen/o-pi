package dev.opi.android

import android.app.ActivityManager
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Insets
import android.net.Uri
import android.os.Process
import android.os.SystemClock
import android.provider.DocumentsContract
import android.system.Os
import android.system.OsConstants
import android.view.Surface
import android.view.WindowInsets
import androidx.core.content.FileProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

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

    @Before
    fun prepareFiles() {
        root.resolve("示例.txt").writeText("来自手机存储。")
    }

    private fun previewSample() {
        openFiles("示例.txt")
        click(".mobile-sidebar [aria-label=\"示例.txt\"]")
        await("document.querySelector('.file-preview-body')?.innerText.includes('来自手机存储。')")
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
        js("fetch('/api/file').then(r => window.previewStatus = r.status)")
        await("window.previewStatus === 404")
        button("重新连接")
        awaitReady()
        previewSample()
    }

    @Test
    fun pickDirectory() = withWorkspace {
        val project = root.resolve("项目 A")
        project.mkdirs()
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
        openFiles("说明.txt")
        click(".mobile-sidebar [aria-label=\"说明.txt\"]")
        await("document.querySelector('.file-preview-body')?.innerText.includes('项目正文')")
        back("文件预览")
        await("document.querySelector('.chat-workspace')?.dataset.inspector === 'closed'")
        click("[aria-label=菜单]")
        click(".mobile-sidebar [aria-label=工作区]")
        val home = "[role=option][aria-label=\"${root.path}\"]"
        await("document.querySelector('$home')?.innerText.includes('手机存储')")
        click(home)
        await("sessionStorage.getItem('opi.session') === $original")
    }

    @Test
    fun sharedFilesAndPreview() = withWorkspace {
        fun deliver(intent: Intent) = instrumentation.runOnMainSync { workspace.accept(intent) }
        val image = root.resolve("相片.png")
        val bitmap = Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888)
        image.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        val text = root.resolve("示例.txt")
        deliver(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "现有草稿"))
        deliver(Intent(Intent.ACTION_SEND_MULTIPLE).putExtra(Intent.EXTRA_TEXT, "补充说明")
            .putParcelableArrayListExtra(Intent.EXTRA_STREAM, arrayListOf(Uri.fromFile(text), Uri.fromFile(image))))
        await("document.querySelector('.message-editor')?.value === '现有草稿\\n补充说明'")
        await("document.querySelector('[aria-label=\"预览附件 示例.txt\"]') && document.querySelector('.image-preview img')?.naturalWidth === 8")
        deliver(Intent(Intent.ACTION_VIEW, Uri.fromFile(image)))
        await("document.querySelector('.file-preview-body img')?.naturalWidth === 8")
        val shared = context.cacheDir.resolve("camera").apply { mkdirs() }.resolve("外部.txt")
        shared.writeText("没有本地路径的内容")
        val existing = root.resolve("attachments").apply { mkdirs() }.resolve(shared.name)
        existing.writeText("保留原文件")
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", shared)
        deliver(Intent(Intent.ACTION_VIEW, uri))
        await("document.querySelector('.file-preview-body')?.innerText.includes('没有本地路径的内容')")
        assertEquals("保留原文件", existing.readText())
        assertEquals(shared.readText(), root.resolve("attachments/外部 (1).txt").readText())
    }

    @Test
    fun cancelIncomingCopies() {
        val incoming = IncomingFiles(context)
        val cache = context.cacheDir.resolve("camera").apply { mkdirs() }
        val folder = root.resolve("取消分享")
        val replies = LinkedBlockingQueue<Int>()
        fun resolve(file: File): Int {
            val id = checkNotNull(incoming.register(context.fileUri(file)))
            incoming.resolve(id, folder.path) { replies.add(it.getInt("id")) }
            return id
        }
        // 用管道暂停第一个提供方，让第二份文件确定处于排队状态。
        val pipe = cache.resolve("传输中")
        Os.mkfifo(pipe.path, OsConstants.S_IRUSR or OsConstants.S_IWUSR)
        try {
            val writer = Os.open(pipe.path, OsConstants.O_RDWR, 0)
            try {
                Os.write(writer, byteArrayOf(1), 0, 1)
                val first = resolve(pipe)
                val end = SystemClock.elapsedRealtime() + 5000
                while (folder.resolve("attachments/传输中").length() == 0L) {
                    check(SystemClock.elapsedRealtime() < end) { "提供方未开始复制" }
                    Thread.sleep(10)
                }
                val second = resolve(cache.resolve("排队中").apply { writeText("不应写入") })
                incoming.release(second)
                incoming.release(first)
            } finally { Os.close(writer) }
            val last = resolve(cache.resolve("保留").apply { writeText("新请求") })
            assertEquals(last, replies.poll(5, TimeUnit.SECONDS))
            assertEquals(listOf("保留"), folder.resolve("attachments").list()?.toList())
        } finally {
            incoming.close()
            pipe.delete()
        }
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
