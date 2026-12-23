package dev.opi.android

import android.os.Build
import android.os.Looper
import android.os.Process
import android.system.Os
import android.system.OsConstants
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class EngineServiceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext

    private fun exchange(request: JSONObject, service: Class<out EngineService> = EngineService::class.java): String {
        val replies = LinkedBlockingQueue<String>()
        val json = request.toString()
        lateinit var connection: EngineConnection
        fun reply(value: String) {
            replies.add(if (Looper.myLooper() == Looper.getMainLooper()) value else "回调不在主线程")
        }
        instrumentation.runOnMainSync {
            connection = EngineConnection(context, { connection.send(json) }, ::reply, ::reply, service)
        }
        try {
            return replies.poll(30, TimeUnit.SECONDS) ?: error("等待引擎超时")
        } finally {
            instrumentation.runOnMainSync { connection.close() }
        }
    }

    @Test
    fun roundTripAndRebind() {
        val text = "中文🙂\r\n".repeat(100_000)
        assertTrue(text.toByteArray().size > 1024 * 1024)
        val result = JSONObject(exchange(JSONObject().put("kind", "write").put("text", text)))
        check(!result.has("error")) { result.getString("error") }
        val pageSize = Os.sysconf(OsConstants._SC_PAGESIZE)
        Log.i("opi-test", "API=${Build.VERSION.SDK_INT} page=$pageSize ABI=${result.getString("arch")} Node=${result.getString("node")}")
        assertNotEquals(Process.myPid(), result.getInt("pid"))
        assertEquals("arm64", result.getString("arch"))
        assertEquals(42, result.getInt("worker"))
        assertEquals(42, result.getInt("wasm"))
        assertEquals(text, result.getString("text"))

        val root = context.noBackupFilesDir
        assertEquals(root.resolve("home").path, result.getString("home"))
        assertEquals(root.resolve("home/workspace").canonicalPath, result.getString("cwd"))
        assertEquals("随包资源\n", result.getString("resource"))
        assertEquals(context.cacheDir.path, result.getString("tmp"))
        assertEquals("配置", root.resolve("home/.pi/agent/验证.txt").readText())
        assertEquals("临时", context.cacheDir.resolve("验证.txt").readText())
        assertEquals(text, root.resolve("home/workspace/验证.txt").readText())

        val saved = JSONObject(exchange(JSONObject().put("kind", "read")))
        assertEquals(text, saved.getString("text"))
        assertEquals("配置", saved.getString("agent"))
    }

    @Test
    fun missingLibraryReturnsStartupError() {
        val error = exchange(JSONObject(), MissingRuntimeService::class.java)
        assertTrue(error, error.contains("Node 启动失败") && error.contains("opi_intentionally_missing"))
    }
}
