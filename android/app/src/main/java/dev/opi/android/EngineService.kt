package dev.opi.android

import android.app.Service
import android.content.Intent
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.os.Messenger
import android.os.ParcelFileDescriptor
import android.system.ErrnoException
import org.json.JSONObject
import java.io.IOException

internal const val CONNECT_PAGE = 0
internal const val OPEN_FILE = 1

class EngineService : Service() {
    private lateinit var tasks: TaskNotifications

    override fun onCreate() {
        super.onCreate()
        tasks = TaskNotifications(this)
        current = this
    }

    override fun onDestroy() {
        current = null
        tasks.close()
        super.onDestroy()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val stop = intent?.getStringExtra("stop")
        if (stop != null && tasks.active(stop)) dispatcher.post {
            try {
                NodeRuntime.send(JSONObject().put("stop", stop).toString())
            } catch (_: IOException) {
                // 引擎已退出，运行时会结束本进程。
            }
        }
        if (!tasks.running) stopSelf(startId)
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent): IBinder {
        val home = checkNotNull(intent.getStringExtra("home"))
        return Messenger(Handler(dispatcher.looper) { message ->
            val peer = message.obj as ParcelFileDescriptor
            when (message.what) {
                CONNECT_PAGE -> connectPage(peer, home)
                OPEN_FILE -> openFile(peer, checkNotNull(message.data.getString("file")))
            }
            true
        }).binder
    }

    private fun connectPage(peer: ParcelFileDescriptor, home: String) {
        try {
            NodeRuntime.launch(applicationContext, home, ::onEvent)
        } catch (error: UnsatisfiedLinkError) {
            return reject(peer, error)
        } catch (error: IOException) {
            return reject(peer, error)
        } catch (error: ErrnoException) {
            return reject(peer, error)
        }
        // Binder 已把描述符复制到本进程。移交后只有 JS 负责关闭它。
        val fd = peer.detachFd()
        try {
            NodeRuntime.send("""{"fd":$fd}""")
        } catch (error: IOException) {
            reject(ParcelFileDescriptor.adoptFd(fd), error)
        }
    }

    private fun openFile(peer: ParcelFileDescriptor, file: String) {
        // 只有页面握手成功后才接受预览请求。失败时关闭流，不写入页面启动信息。
        val fd = peer.detachFd()
        try {
            NodeRuntime.send("""{"fd":$fd,"file":$file}""")
        } catch (_: IOException) {
            ParcelFileDescriptor.adoptFd(fd).close()
        }
    }

    private fun reject(peer: ParcelFileDescriptor, error: Throwable) {
        try {
            ParcelFileDescriptor.AutoCloseOutputStream(peer).use {
                it.write("Node 启动失败: ${error.message}\n".toByteArray())
            }
        } catch (_: IOException) {
            // 等待启动的调用方已断开。
        }
    }

    private companion object {
        // Service 可在同一进程内重建。连接线程串行启动和移交，每个进程只启动一次 Node。
        val dispatcher = Handler(HandlerThread("opi-connect").apply { start() }.looper)
        val main = Handler(Looper.getMainLooper())
        var current: EngineService? = null
        fun onEvent(line: String) {
            val event = JSONObject(line)
            main.post { current?.tasks?.receive(event) }
        }
    }
}
