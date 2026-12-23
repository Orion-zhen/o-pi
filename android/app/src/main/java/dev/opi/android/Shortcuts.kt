package dev.opi.android

import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import kotlin.concurrent.thread
import java.io.File

internal const val NEW_SESSION = "dev.opi.android.NEW"
internal const val WORKSPACE = "dev.opi.android.WORKSPACE"

private fun Context.shortcut(id: String, label: String, intent: Intent) = ShortcutInfo.Builder(this, id)
    .setShortLabel(label).setIntent(intent).setIcon(Icon.createWithResource(this, R.drawable.ic_launcher)).build()

internal fun Context.installShortcuts() = with(applicationContext) {
    thread(name = "opi-shortcuts") {
        val manager = getSystemService(ShortcutManager::class.java)
        if (manager.dynamicShortcuts.isEmpty()) manager.dynamicShortcuts = listOf(
            shortcut("new", "新建会话", Intent(this, MainActivity::class.java).setAction(NEW_SESSION))
        )
    }
}

internal fun Context.pinWorkspace(path: String) = with(applicationContext) {
    thread(name = "opi-pin") {
        val manager = getSystemService(ShortcutManager::class.java)
        val label = if (path == storageRoot().path) "手机存储" else File(path).name
        val intent = Intent(this, MainActivity::class.java).setAction(WORKSPACE).putExtra("path", path)
        if (!manager.isRequestPinShortcutSupported || !manager.requestPinShortcut(shortcut("workspace:$path", label, intent), null)) {
            Handler(Looper.getMainLooper()).post { Toast.makeText(this, "当前桌面不支持固定快捷方式", Toast.LENGTH_SHORT).show() }
        }
    }
}
