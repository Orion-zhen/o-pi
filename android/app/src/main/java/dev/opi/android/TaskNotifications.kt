package dev.opi.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.PendingIntent.FLAG_IMMUTABLE
import android.app.PendingIntent.FLAG_UPDATE_CURRENT
import android.app.Service
import android.content.Intent
import android.os.PowerManager
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

private const val RUNNING = "tasks"
private const val ALERTS = "alerts"
private const val QUIET = "quiet"
private const val APPROVAL = 1
private const val COMPLETED = 2

internal class TaskNotifications(private val service: EngineService) {
    private val manager = service.getSystemService(NotificationManager::class.java)
    private val power = service.getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "opi:task").apply { setReferenceCounted(false) }
    private var foreground: Int? = null
    private var sequence = 10
    private var numbers = emptyMap<String, Int>()
    val running get() = numbers.isNotEmpty()
    fun active(sessionId: String) = sessionId in numbers

    init {
        manager.createNotificationChannels(listOf(
            NotificationChannel(RUNNING, "运行中的任务", NotificationManager.IMPORTANCE_LOW),
            NotificationChannel(ALERTS, "会话提醒", NotificationManager.IMPORTANCE_DEFAULT),
            NotificationChannel(QUIET, "静默提醒", NotificationManager.IMPORTANCE_LOW),
        ))
    }

    fun receive(event: JSONObject) {
        when (val kind = event.getString("kind")) {
            "tasks" -> update(event.getJSONArray("tasks"), event.getBoolean("awake"))
            "approval", "completed" -> {
                val id = event.getString("sessionId")
                val body = event.getString("body")
                val channel = if (event.getBoolean("silent")) QUIET else ALERTS
                val notice = notification(channel, id, event.getString("path"))
                    .setContentTitle(event.getString("title")).setContentText(body)
                    .setStyle(Notification.BigTextStyle().bigText(body)).setAutoCancel(true)
                manager.notify(id, if (kind == "approval") APPROVAL else COMPLETED, notice.build())
            }
        }
    }

    private fun notification(channel: String, id: String, path: String): Notification.Builder {
        val intent = Intent(service, MainActivity::class.java).setAction("$SESSION_ACTION$id").putExtra("path", path)
        val open = PendingIntent.getActivity(service, 0, intent, FLAG_UPDATE_CURRENT or FLAG_IMMUTABLE)
        return Notification.Builder(service, channel).setSmallIcon(R.drawable.ic_opi).setContentIntent(open)
    }

    private fun taskNotification(id: String, item: JSONObject, waiting: Boolean): Notification {
        val stop = Intent(service, EngineService::class.java).setAction("$STOP_ACTION$id")
        val action = PendingIntent.getService(service, 0, stop, FLAG_IMMUTABLE)
        return notification(RUNNING, id, item.getString("path"))
            .setContentTitle(if (waiting) "opi 等待回复" else "opi 正在执行")
            .setContentText(item.getString("title")).setOngoing(true).setOnlyAlertOnce(true)
            .addAction(Notification.Action.Builder(null, "停止", action).build()).build()
    }

    private fun update(items: JSONArray, awake: Boolean) {
        // 先把前台服务交给当前首个任务，再撤销已结束的任务通知。
        val next = mutableMapOf<String, Int>()
        for (index in 0 until items.length()) {
            val item = items.getJSONObject(index)
            val id = item.getString("sessionId")
            val number = numbers[id] ?: ++sequence
            next[id] = number
            val waiting = item.getString("state") == "waiting"
            if (!waiting) manager.cancel(id, APPROVAL)
            val notice = taskNotification(id, item, waiting)
            if (index == 0 && foreground != number) promote(number, notice)
            else manager.notify(number, notice)
        }
        if (next.isEmpty() && foreground != null) stopForeground()
        for ((id, number) in numbers) if (id !in next) {
            manager.cancel(number)
            manager.cancel(id, APPROVAL)
        }
        numbers = next
        if (awake && foreground != null) power.acquire(TimeUnit.HOURS.toMillis(6))
        else if (power.isHeld) power.release()
    }

    private fun stopForeground() {
        if (foreground != null) service.stopForeground(Service.STOP_FOREGROUND_REMOVE)
        foreground = null
        service.stopSelf()
    }

    private fun promote(number: Int, notice: Notification) {
        try {
            if (foreground == null) service.startService(Intent(service, EngineService::class.java))
            service.startForeground(number, notice)
            foreground = number
        } catch (error: IllegalStateException) {
            // 系统不允许从后台启动时，保留页面的绑定，不中断会话。
            Log.w("opi", "系统拒绝启动前台服务", error)
            stopForeground()
        }
    }

    fun close() {
        if (power.isHeld) power.release()
        for (number in numbers.values) manager.cancel(number)
    }
}
