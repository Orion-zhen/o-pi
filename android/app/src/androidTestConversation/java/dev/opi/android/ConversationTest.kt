package dev.opi.android

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith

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

    private fun configure(port: Int) {
        openSettings()
        click("nav[aria-label=设置分类] [aria-label=子代理]")
        await("document.querySelector('[aria-label=\"展开 scout\"]')?.innerText.includes('共享预设')")
        back("子代理")
        click("nav[aria-label=设置分类] [aria-label=模型服务]")
        button("添加服务")
        fill("服务 ID", "local")
        click(".service-add [type=submit]")
        fill("API 地址", "http://127.0.0.1:$port/v1")
        choose("API 协议", "openai-completions")
        fill("API Key", "fixture")
        button("添加模型")
        fill("模型 ID", "test")
        click(".service-models .service-add [type=submit]")
        click("[aria-label=返回设置分类]")
        click("nav[aria-label=设置分类] [aria-label=权限审批]")
        click("[role=radiogroup][aria-label=写入文件] [role=radio][value=ask]")
        button("保存")
        await("document.querySelector('.settings-actions [aria-label=已保存]')")
        back("权限审批")
        await("document.querySelector('nav[aria-label=设置分类]')?.closest('[inert]') === null")
        back("设置")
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
        val configs = root.resolve(".pi/agent/configs")
        configs.mkdirs()
        configs.resolve("model.jsonc").writeText("""{"retry":{"enabled":false}}""")
        configs.resolve("notices.jsonc").writeText("""{"pi_sdk_update":false}""")
        val agents = root.resolve(".agents/agents").apply { mkdirs() }
        agents.resolve("scout.md").writeText("---\nname: scout\ndescription: 共享预设\ntools: read\n---\n检查文件。")
        withWorkspace {
            configure(port)
            send("分段对话")
            val streaming = "document.querySelector('.assistant-reply[data-state=running] .reply-answer')?.innerText.includes('手机')"
            await(streaming)
            val session = currentSession()
            recreateWorkspace()
            await(streaming)
            assertEquals(session, currentSession())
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
        }
    }

    @Test
    fun files() {
        val sample = checkNotNull(InstrumentationRegistry.getArguments().getString("sample"))
        root.resolve("输入.txt").writeText("私有输入：$sample")
        val output = root.resolve("结果.txt")
        val content = "核对完成\n$sample"
        fun decide(choice: String) {
            val target = "document.querySelector('[role=dialog] .approval-target')"
            await("$target?.offsetWidth")
            assertEquals("true", js("$target.textContent === ${JSONObject.quote(output.path)}"))
            assertEquals(JSONObject.quote(content), js("document.querySelector('.approval-details pre').textContent"))
            assertFalse(output.exists())
            button(choice)
            await("!document.querySelector('.approval-details')")
        }
        withWorkspace {
            send("读取输入并写入结果")
            await("[...document.querySelectorAll('.activity-summary')].some(b => b.querySelector('.activity-target')?.textContent === '输入.txt' && b.querySelector('[data-state=completed]'))")
            decide("拒绝")
            reply("completed", "已拒绝写入。")
            assertFalse(output.exists())
            openFiles("输入.txt")
            assertEquals("0", js("document.querySelectorAll('.mobile-sidebar [aria-label=\"结果.txt\"]').length"))
            back("文件树")
            await("!document.querySelector('.mobile-sidebar')")
            send("再次请求写入")
            await("document.querySelector('.approval-details')?.offsetWidth")
            backgroundAndResume()
            decide("允许一次")
            reply("completed", "已写入结果。")
            assertEquals(content, output.readText())
            click("[aria-label=菜单]")
            click(".mobile-sidebar [aria-label=\"结果.txt\"]")
            await("document.querySelector('.file-preview-body code')?.offsetWidth")
            assertEquals(JSONObject.quote(content), js("document.querySelector('.file-preview-body code').textContent"))
        }
    }

    @Test
    fun history() = withWorkspace {
        val saved = root.resolve(".pi/agent/sessions").walk().single { it.extension == "jsonl" }
        val id = saved.nameWithoutExtension.substringAfterLast('_')
        instrumentation.runOnMainSync {
            workspace.accept(Intent("$SESSION_ACTION$id").putExtra("path", saved.path))
        }
        reply("completed", "连接已恢复。")
        val original = currentSession()
        assertEquals(JSONObject.quote(id), original)
        instrumentation.runOnMainSync { workspace.accept(Intent(NEW_SESSION)) }
        await("sessionStorage.getItem('opi.session') && sessionStorage.getItem('opi.session') !== $original")
        awaitReady()
        click("[aria-label=菜单]")
        click(".mobile-sidebar .history-session[aria-label=分段对话]")
        await("!document.querySelector('.mobile-sidebar')")
        reply("completed", "连接已恢复。")
        send("重启后发送")
        reply("completed", "已读取历史和配置。")
    }
}
