package dev.opi.android

import android.app.Service
import android.content.Intent
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.os.Messenger
import android.os.ParcelFileDescriptor
import org.json.JSONObject

internal const val CONNECT_PAGE = 0
internal const val OPEN_FILE = 1
internal const val STOP_ACTION = "opi.stop."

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

    override fun onStartCommand(intent: Intent, flags: Int, startId: Int): Int {
        val stop = intent.action?.removePrefix(STOP_ACTION)
        if (stop != null && tasks.active(stop)) dispatcher.post { NodeRuntime.stop(stop) }
        if (!tasks.running) stopSelf(startId)
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent): IBinder {
        return Messenger(Handler(dispatcher.looper) { message ->
            val peer = message.obj as ParcelFileDescriptor
            when (message.what) {
                CONNECT_PAGE -> NodeRuntime.connectPage(applicationContext, peer, ::onEvent)
                OPEN_FILE -> NodeRuntime.openFile(peer, checkNotNull(message.data.getString("file")))
            }
            true
        }).binder
    }

    private companion object {
        // Service 可在同一进程内重建。连接线程串行启动和移交，每个进程只启动一次 Node。
        val dispatcher = Handler(HandlerThread("opi-connect").apply { start() }.looper)
        val main = Handler(Looper.getMainLooper())
        var current: EngineService? = null
        fun onEvent(event: JSONObject) {
            main.post { current?.tasks?.receive(event) }
        }
    }
}
