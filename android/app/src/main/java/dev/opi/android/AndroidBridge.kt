package dev.opi.android

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.provider.Settings
import androidx.core.content.IntentCompat
import androidx.webkit.JavaScriptReplyProxy
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

internal const val SESSION_ACTION = "opi.session."

internal class AndroidBridge(
    private val context: Context,
    private val attach: () -> Unit,
    private val chooseDirectory: () -> Unit,
    private val bars: (Boolean, Int) -> Unit,
) {
    val incoming = IncomingFiles(context)
    private val pending = mutableListOf<String>()
    private var page: JavaScriptReplyProxy? = null
    private var directoryReply: JavaScriptReplyProxy? = null

    private fun post(event: JSONObject) {
        val json = event.toString()
        page?.postMessage(json) ?: pending.add(json)
    }

    fun share(uris: List<Uri>, text: String = "") = postShare(uris.mapNotNull(incoming::register), text)

    fun sharePhoto(file: File) = postShare(listOf(incoming.registerPhoto(file)), "")

    private fun postShare(ids: List<Int>, text: String) {
        if (ids.isEmpty() && text.isEmpty()) return
        post(JSONObject().put("kind", "share").put("text", text).put("files", JSONArray(ids)))
    }

    fun accept(intent: Intent) {
        when (val action = intent.action ?: return) {
            Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> {
                val streams = if (action == Intent.ACTION_SEND_MULTIPLE) {
                    IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
                } else listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
                val clips = intent.clipData
                val items = if (clips == null) emptyList() else List(clips.itemCount, clips::getItemAt)
                val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() ?: items.mapNotNull { it.text }.joinToString("\n")
                share(streams.ifEmpty { items.mapNotNull { it.uri } }, text)
            }
            Intent.ACTION_VIEW -> {
                val id = intent.data?.let(incoming::register) ?: return
                post(JSONObject().put("kind", "view").put("id", id))
            }
            NEW_SESSION -> post(JSONObject().put("kind", "new"))
            WORKSPACE -> intent.getStringExtra("path")?.let { post(JSONObject().put("kind", "workspace").put("path", it)) }
            else -> {
                if (!action.startsWith(SESSION_ACTION)) return
                val id = action.removePrefix(SESSION_ACTION).takeIf { it.isNotBlank() } ?: return
                val path = intent.getStringExtra("path")?.takeIf { it.isNotBlank() } ?: return
                post(JSONObject().put("kind", "session").put("id", id).put("path", path))
            }
        }
    }

    fun receive(message: JSONObject, reply: JavaScriptReplyProxy) {
        when (message.getString("kind")) {
            "ready" -> {
                page = reply
                pending.forEach { reply.postMessage(it) }
                pending.clear()
            }
            "pause" -> page = null
            "attach" -> attach()
            "external" -> context.openExternal(Uri.parse(message.getString("url")))
            "directory" -> {
                directoryReply = reply
                chooseDirectory()
            }
            "resolve" -> incoming.resolve(message.getInt("id"), message.getString("cwd")) { reply.postMessage(it.toString()) }
            "release" -> incoming.release(message.getInt("id"))
            "menu" -> context.fileMenu(File(message.getString("cwd")).resolve(message.getString("path")))
            "pin" -> context.pinWorkspace(message.getString("path"))
            "appearance" -> bars(message.getBoolean("dark"), Color.parseColor(message.getString("background")))
            "notifications" -> context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
        }
    }

    fun directorySelected(tree: Uri?) {
        val reply = directoryReply ?: return
        directoryReply = null
        val path = tree?.let(context::directoryPath)
        val result = JSONObject().put("kind", "path")
        if (tree != null && path == null) result.put("error", "无法获取本地路径，请从手机存储中选择文件夹。")
        else result.put("path", path ?: JSONObject.NULL)
        reply.postMessage(result.toString())
    }

    fun close() {
        page = null
        directoryReply = null
        incoming.close()
    }
}
