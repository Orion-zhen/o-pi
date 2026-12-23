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

// 在主线程创建、发送和关闭。回调也在主线程执行，消息编解码和流读写在后台执行。
class EngineConnection(
    private val context: Context,
    private val onReady: () -> Unit,
    private val onMessage: (String) -> Unit,
    private val onError: (String) -> Unit,
) : ServiceConnection, Closeable {
    private val main = Handler(Looper.getMainLooper())
    private val writer = Executors.newSingleThreadExecutor()
    private var socket: ParcelFileDescriptor? = null
    private var write: ((String) -> Unit)? = null
    @Volatile private var closed = false

    init {
        if (!context.bindService(Intent(context, EngineService::class.java), this, Context.BIND_AUTO_CREATE)) fail("无法绑定引擎服务")
    }

    override fun onServiceConnected(name: ComponentName, binder: IBinder) {
        // 系统可能自动重绑。旧通道只负责报告断开，用户重连才创建新通道。
        if (socket != null) return
        try {
            val (local, remote) = ParcelFileDescriptor.createSocketPair()
            socket = local
            // 按主线程的连接顺序移交描述符，不让后台读线程竞争发送。
            remote.use { Messenger(binder).send(Message.obtain(null, 0, it)) }
            startChannel(binder, local.fileDescriptor)
        } catch (_: RemoteException) {
            fail(ENGINE_EXITED)
        } catch (error: IOException) {
            fail("无法创建引擎通道: ${error.message}")
        }
    }

    private fun startChannel(peer: IBinder, fd: FileDescriptor) {
        // 读写失败可能早于系统的断开回调。只在 I/O 线程确认服务是否仍在运行。
        fun io(block: () -> Unit) {
            try {
                block()
            } catch (error: IOException) {
                if (!closed) fail(if (peer.pingBinder()) "引擎通道已断开: ${error.message}" else ENGINE_EXITED)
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
                    write = { json -> io { output.write("$json\n".toByteArray()) } }
                    onReady()
                }
                while (true) {
                    val json = input.readLine()
                    post { onMessage(json) }
                }
            }
        }
    }

    fun sendIfReady(json: String) {
        val send = write ?: return
        writer.execute { send(json) }
    }

    override fun onServiceDisconnected(name: ComponentName) = fail(ENGINE_EXITED)
    override fun onBindingDied(name: ComponentName) = fail("引擎服务绑定已失效")

    private fun post(action: () -> Unit) {
        main.post { if (!closed) action() }
    }

    private fun fail(message: String) = post {
        close()
        onError(message)
    }

    override fun close() {
        if (closed) return
        closed = true
        write = null
        writer.shutdownNow()
        context.unbindService(this)
        // close 本身不能唤醒另一个线程中正在阻塞的读写。
        socket?.use { Os.shutdown(it.fileDescriptor, OsConstants.SHUT_RDWR) }
    }
}
