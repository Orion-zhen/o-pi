package dev.opi.android

import android.os.FileObserver
import android.os.Process
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 31)
class ConversationTest : WorkspaceFixture() {
    private fun fill(label: String, value: String) {
        val field = "document.querySelector('[aria-label=\"$label\"]')"
        await("$field?.offsetWidth && !$field.disabled")
        js("""(() => {
            const field = $field;
            Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, ${JSONObject.quote(value)});
            field.dispatchEvent(new Event('input', { bubbles: true }));
        })()""")
    }

    private fun choose(label: String, choice: String) {
        val trigger = "document.querySelector('[role=combobox][aria-label=\"$label\"]')"
        await("$trigger?.offsetWidth && !$trigger.disabled")
        js("$trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))")
        val option = "[...document.querySelectorAll('[role=option]')].find(o => o.textContent === '$choice')"
        await("$option?.offsetWidth")
        js("$option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))")
        await("!document.querySelector('[role=listbox]')")
    }

    private fun button(text: String) = activate("[...document.querySelectorAll('button')].find(b => b.offsetWidth && b.textContent === '$text')")

    private fun configure(port: Int) {
        click("[aria-label=菜单]")
        click(".mobile-sidebar [aria-label=设置]")
        choose("设置分类", "模型服务")
        button("添加服务")
        fill("服务 ID", "local")
        click(".service-add [type=submit]")
        fill("API 地址", "http://127.0.0.1:$port/v1")
        choose("API 协议", "openai-completions")
        fill("API Key", "fixture")
        button("添加模型")
        fill("模型 ID", "test")
        click(".service-models .service-add [type=submit]")
        choose("设置分类", "权限审批")
        click("[role=radiogroup][aria-label=写入文件] [role=radio][value=ask]")
        button("保存")
        await("document.querySelector('.settings-actions [aria-label=已保存]')")
        instrumentation.runOnMainSync { workspace.back { error("设置未处理返回") } }
        await("!document.querySelector('[role=dialog]')")
        click("[aria-label=菜单]")
        click(".mobile-sidebar [aria-label=重载资源]")
        await("!document.querySelector('.mobile-sidebar') && document.querySelector('.model-control')?.textContent.includes('test')")
    }

    private fun send(message: String) {
        fill("消息", message)
        click(".send-button[aria-label=发送]")
    }

    private fun reply(state: String, text: String) {
        await("[...document.querySelectorAll('.assistant-reply[data-state=$state] .reply-answer .message')].some(m => m.offsetWidth && m.innerText.trim() === '$text')")
    }

    @Test
    fun conversation() {
        val port = checkNotNull(InstrumentationRegistry.getArguments().getString("port")).toInt()
        // 关闭自动重试和更新检查，让断线只对应一次模型请求。
        val configs = context.noBackupFilesDir.resolve("home/.pi/agent/configs")
        configs.mkdirs()
        configs.resolve("model.jsonc").writeText("""{"retry":{"enabled":false}}""")
        configs.resolve("notices.jsonc").writeText("""{"pi_sdk_update":false}""")
        withWorkspace {
            configure(port)
            send("分段对话")
            reply("running", "手机")
            reply("running", "手机正在")
            val session = js("sessionStorage.getItem('opi.session')")
            recreateWorkspace()
            await("document.querySelector('.assistant-reply[data-state=running] .reply-answer')?.innerText.includes('手机正在')")
            assertEquals(session, js("sessionStorage.getItem('opi.session')"))
            reply("completed", "手机正在分段回复。")
            assertEquals("1", js("document.querySelectorAll('.assistant-reply').length"))
            send("中断生成")
            reply("running", "开始生成")
            click(".send-button[aria-label=暂停]")
            click(".send-button[aria-label=停止]")
            await("document.querySelector('.assistant-reply[data-state=stopped] .reply-outcome')")
            send("再次发送")
            reply("completed", "停止后发送成功。")
            send("断开连接")
            await("document.querySelector('.assistant-reply[data-state=failed] [role=alert] pre')?.offsetWidth")
            send("恢复连接")
            reply("completed", "连接已恢复。")
            assertEquals("false", js("document.body.innerText.includes('不应显示')"))
            checkLocalGui()
        }
    }

    @Test
    fun files() {
        val sample = checkNotNull(InstrumentationRegistry.getArguments().getString("sample"))
        val directory = context.noBackupFilesDir.resolve("home/workspace")
        directory.resolve("输入.txt").writeText("私有输入：$sample")
        val output = directory.resolve("结果.txt")
        val content = "核对完成\n$sample"
        val commits = AtomicInteger()
        // 引擎通过重命名临时文件提交。只数目标文件，不能从最终内容推断写入次数。
        val observer = object : FileObserver(directory, FileObserver.MOVED_TO or FileObserver.CLOSE_WRITE) {
            override fun onEvent(event: Int, path: String?) {
                if (path == output.name) commits.incrementAndGet()
            }
        }
        fun decide(choice: String) {
            val target = "document.querySelector('[role=dialog] .approval-target')"
            await("$target?.offsetWidth")
            // Android 可通过 /data/user/0 和 /data/data 访问同一目录，目标文件还不存在。
            val path = File(JSONTokener(js("$target.textContent")).nextValue() as String)
            assertTrue(Files.isSameFile(directory.toPath(), path.toPath().parent))
            assertEquals(output.name, path.name)
            assertEquals(JSONObject.quote(content), js("document.querySelector('.approval-details pre').textContent"))
            assertFalse(output.exists())
            assertEquals(0, commits.get())
            button(choice)
            await("!document.querySelector('.approval-details')")
        }
        observer.startWatching()
        try {
            withWorkspace {
                send("检查 Bash")
                reply("completed", "Bash 不可用。")
                send("读取输入并写入结果")
                await("[...document.querySelectorAll('.activity-summary')].some(b => b.querySelector('.activity-target')?.textContent === '输入.txt' && b.querySelector('[data-state=completed]'))")
                decide("拒绝")
                reply("completed", "已拒绝写入。")
                assertFalse(output.exists())
                click("[aria-label=菜单]")
                click(".mobile-sidebar .workbench-pane-tabs button:last-child")
                await("document.querySelector('.mobile-sidebar [aria-label=\"输入.txt\"]')?.offsetWidth")
                assertEquals("0", js("document.querySelectorAll('.mobile-sidebar [aria-label=\"结果.txt\"]').length"))
                instrumentation.runOnMainSync { workspace.back { error("文件树未处理返回") } }
                await("!document.querySelector('.mobile-sidebar')")
                send("再次请求写入")
                await("document.querySelector('.approval-details')?.offsetWidth")
                backgroundAndResume()
                decide("允许一次")
                reply("completed", "已写入结果。")
                assertEquals(content, output.readText())
                // 不点刷新，验证对话结束后同一棵文件树出现新文件。
                click("[aria-label=菜单]")
                click(".mobile-sidebar [aria-label=\"结果.txt\"]")
                await("document.querySelector('.file-preview-body code')?.offsetWidth")
                assertEquals(JSONObject.quote(output.readText()), js("document.querySelector('.file-preview-body code').textContent"))
                assertEquals(1, commits.get())
                checkLocalGui()
            }
        } finally {
            observer.stopWatching()
        }
    }

    @Test
    fun history() = withWorkspace {
        val pid = enginePid()
        Process.killProcess(pid)
        reconnectAfterExit(pid)
        click("[aria-label=菜单]")
        click(".mobile-sidebar .history-session[aria-label=分段对话]")
        await("!document.querySelector('.mobile-sidebar')")
        reply("completed", "连接已恢复。")
        send("重启后发送")
        reply("completed", "已读取历史和配置。")
        checkLocalGui()
    }
}
