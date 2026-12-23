package dev.opi.android

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.ParcelFileDescriptor
import android.os.RemoteException
import android.system.Os
import android.system.OsConstants
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import androidx.webkit.JavaScriptReplyProxy
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.EOFException
import java.io.FileDescriptor
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.InputStreamReader
import java.util.concurrent.Executors
import kotlin.concurrent.thread

private const val ENGINE_EXITED = "引擎进程已退出，未完成的任务已中断"

// 通道只接受换行结束的帧。在 readLine 把 EOF 当作行尾之前中断读取。
private fun engineFrames(input: InputStream) = object : InputStreamReader(input, Charsets.UTF_8) {
    override fun read(buffer: CharArray, offset: Int, length: Int): Int {
        val count = super.read(buffer, offset, length)
        if (count < 0) throw EOFException("引擎连接已关闭")
        return count
    }
}.buffered()

// 每条连接只向创建它的页面回复。主线程负责生命周期，后台线程负责流读写。
internal class EngineConnection(
    private val context: Context,
    val id: Int,
    private val page: JavaScriptReplyProxy,
) : ServiceConnection, Closeable {
    private class Channel(val service: Messenger, val write: (String) -> Unit)

    private val main = Handler(Looper.getMainLooper())
    private val writer = Executors.newSingleThreadExecutor()
    private var socket: ParcelFileDescriptor? = null
    @Volatile private var channel: Channel? = null
    @Volatile private var closed = false

    init {
        val intent = Intent(context, EngineService::class.java)
        if (!context.bindService(intent, this, Context.BIND_AUTO_CREATE)) fail("无法绑定引擎服务")
    }

    override fun onServiceConnected(name: ComponentName, binder: IBinder) {
        // 系统可能自动重绑。旧通道只负责报告断开，用户重连才创建新通道。
        if (socket != null) return
        try {
            val (local, remote) = ParcelFileDescriptor.createSocketPair()
            socket = local
            // 按主线程的连接顺序移交描述符，不让后台读线程竞争发送。
            val sender = Messenger(binder)
            remote.use { sender.send(Message.obtain(null, CONNECT_PAGE, it)) }
            startChannel(sender, local.fileDescriptor)
        } catch (_: RemoteException) {
            fail(ENGINE_EXITED)
        } catch (error: IOException) {
            fail("无法创建引擎通道: ${error.message}")
        }
    }

    private fun startChannel(peer: Messenger, fd: FileDescriptor) {
        // 读写失败可能早于系统的断开回调。只在 I/O 线程确认服务是否仍在运行。
        fun io(block: () -> Unit) {
            try {
                block()
            } catch (error: IOException) {
                if (!closed) fail(if (peer.binder.pingBinder()) "引擎通道已断开: ${error.message}" else ENGINE_EXITED)
            }
        }
        thread(name = "opi-receive") {
            io {
                val input = engineFrames(FileInputStream(fd))
                // 首行为空表示就绪，否则是启动错误。之后每行是一条紧凑 JSON。
                val status = input.readLine()
                if (status.isNotEmpty()) return@io fail(status)
                val output = FileOutputStream(fd)
                post {
                    channel = Channel(peer) { json -> io { output.write("$json\n".toByteArray()) } }
                    reply("""{"kind":"ready"}""")
                }
                while (true) {
                    val json = input.readLine()
                    post { reply(json) }
                }
            }
        }
    }

    // 由 WebView 的资源线程调用，只有握手成功后才能打开预览。
    fun file(request: WebResourceRequest): WebResourceResponse? {
        val sender = channel?.service ?: return null
        return try {
            sender.openPreview(request)
        } catch (_: IOException) {
            null
        } catch (_: RemoteException) {
            null
        }
    }

    fun sendIfReady(json: String) {
        val send = channel?.write ?: return
        writer.execute { send(json) }
    }

    override fun onServiceDisconnected(name: ComponentName) = fail(ENGINE_EXITED)
    override fun onBindingDied(name: ComponentName) = fail("引擎服务绑定已失效")

    private fun post(action: () -> Unit) {
        main.post { if (!closed) action() }
    }

    private fun reply(json: String) = page.postMessage("""{"channel":$id,"message":$json}""")

    private fun fail(message: String) = post {
        close()
        reply(JSONObject().put("kind", "disconnected").put("message", message).toString())
    }

    override fun close() {
        if (closed) return
        closed = true
        channel = null
        writer.shutdownNow()
        context.unbindService(this)
        // close 本身不能唤醒另一个线程中正在阻塞的读写。
        socket?.use { Os.shutdown(it.fileDescriptor, OsConstants.SHUT_RDWR) }
    }
}

private fun Messenger.openPreview(request: WebResourceRequest): WebResourceResponse {
    val range = request.requestHeaders.entries.find { it.key.equals("range", true) }?.value
    val file = JSONObject().put("url", request.url.toString()).put("method", request.method).put("range", range)
    val (local, remote) = ParcelFileDescriptor.createSocketPair()
    try {
        remote.use {
            val message = Message.obtain(null, OPEN_FILE, it)
            message.data.putString("file", file.toString())
            send(message)
        }
        return readPreview(ParcelFileDescriptor.AutoCloseInputStream(local).buffered())
    } catch (error: Exception) {
        local.close()
        throw error
    }
}

// 只读取首行元数据，后续二进制内容和流的关闭都交给 WebView。
private fun readPreview(input: InputStream): WebResourceResponse {
    val line = ByteArrayOutputStream()
    while (true) {
        val byte = input.read()
        if (byte < 0) throw EOFException("预览通道已关闭")
        if (byte == 10) break
        line.write(byte)
    }
    val response = JSONObject(line.toString("UTF-8"))
    val status = response.getInt("status")
    val fields = response.getJSONObject("headers")
    val headers = fields.keys().asSequence().associateWith { fields.getString(it) }
    return WebResourceResponse(headers["content-type"], null, status, status.toString(), headers, input)
}
