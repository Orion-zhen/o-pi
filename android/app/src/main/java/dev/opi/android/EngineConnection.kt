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
import android.system.Os
import android.system.OsConstants
import java.io.Closeable
import java.io.EOFException
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.Executors
import kotlin.concurrent.thread

private const val ENGINE_EXITED = "引擎进程已退出，未完成的任务已中断"

// 在主线程创建、发送和关闭。回调也在主线程执行，消息编解码和流读写在后台执行。
class EngineConnection(
    private val context: Context,
    private val onReady: () -> Unit,
    private val onMessage: (String) -> Unit,
    private val onError: (String) -> Unit,
    service: Class<out EngineService> = EngineService::class.java,
) : ServiceConnection, Closeable {
    private val main = Handler(Looper.getMainLooper())
    private val writer = Executors.newSingleThreadExecutor()
    private var socket: ParcelFileDescriptor? = null
    private lateinit var peer: IBinder
    private var output: FileOutputStream? = null
    @Volatile private var closed = false
    private val bound = context.bindService(Intent(context, service), this, Context.BIND_AUTO_CREATE)

    init {
        if (!bound) fail("无法绑定引擎服务")
    }

    override fun onServiceConnected(name: ComponentName, binder: IBinder) {
        // 系统可能自动重绑。旧通道只负责报告断开，用户重连才创建新通道。
        if (closed || socket != null) return
        val (local, remote) = try {
            ParcelFileDescriptor.createSocketPair()
        } catch (error: IOException) {
            return fail("无法创建引擎通道: ${error.message}")
        }
        socket = local
        peer = binder
        thread(name = "opi-receive") {
            try {
                remote.use {
                    if (closed) return@thread
                    Messenger(binder).send(Message.obtain(null, 0, it))
                }
                val input = FileInputStream(local.fileDescriptor).bufferedReader()
                // 首行为空表示就绪，否则是启动错误。之后每行是一条紧凑 JSON。
                val status = input.readLine() ?: throw EOFException("引擎启动时断开")
                if (status.isNotEmpty()) return@thread fail(status)
                main.post {
                    if (!closed) {
                        output = FileOutputStream(local.fileDescriptor)
                        onReady()
                    }
                }
                while (true) {
                    val json = input.readLine() ?: throw EOFException("引擎连接已关闭")
                    main.post { if (!closed) onMessage(json) }
                }
            } catch (error: Exception) {
                channelFailed(error)
            }
        }
    }

    fun send(json: String) {
        val stream = checkNotNull(output) { "引擎未连接" }
        writer.execute {
            try {
                stream.write("$json\n".toByteArray())
            } catch (error: IOException) {
                channelFailed(error)
            }
        }
    }

    // 读写失败可能早于系统的断开回调。只在 I/O 线程确认服务是否仍在运行。
    private fun channelFailed(error: Exception) {
        if (!closed) fail(if (peer.pingBinder()) "引擎通道已断开: ${error.message}" else ENGINE_EXITED)
    }

    override fun onServiceDisconnected(name: ComponentName) = fail(ENGINE_EXITED)
    override fun onBindingDied(name: ComponentName) = fail("引擎服务绑定已失效")

    private fun fail(message: String) {
        main.post {
            if (!closed) {
                close()
                onError(message)
            }
        }
    }

    override fun close() {
        if (closed) return
        closed = true
        output = null
        writer.shutdownNow()
        if (bound) context.unbindService(this)
        // close 本身不能唤醒另一个线程中正在阻塞的读写。
        socket?.use { Os.shutdown(it.fileDescriptor, OsConstants.SHUT_RDWR) }
    }
}
