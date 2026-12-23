package dev.opi.android

import android.content.ContentUris
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.webkit.WebResourceResponse
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

// 页面只持有临时编号。只有预览和二进制引用才要求引擎能打开的路径。
internal class IncomingFiles(private val context: Context) {
    private data class Source(val uri: Uri, val camera: File?)
    private val sources = ConcurrentHashMap<Int, Source>()
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var sequence = 0

    fun register(uri: Uri, camera: File? = null): Int? {
        if (uri.scheme != "content" && uri.scheme != "file") return null
        val id = ++sequence
        sources[id] = Source(uri, camera)
        return id
    }

    fun release(id: Int) { sources.remove(id)?.camera?.delete() }

    fun close() {
        worker.shutdownNow()
        for (id in sources.keys) release(id)
    }

    private fun name(uri: Uri): String {
        if (uri.scheme == "file") return File(checkNotNull(uri.path)).name
        val display = context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }
        return display?.let { File(it).name }?.takeUnless { it.isBlank() || it == "." || it == ".." } ?: "附件"
    }

    private fun open(uri: Uri) = context.contentResolver.openInputStream(uri) ?: throw IOException("无法读取文件")

    fun response(id: Int): WebResourceResponse? {
        val uri = sources[id]?.uri ?: return null
        return try {
            val headers = mapOf("Cache-Control" to "no-store", "X-Name" to Uri.encode(name(uri)))
            WebResourceResponse("application/octet-stream", null, 200, "OK", headers, open(uri))
        } catch (_: IOException) {
            null
        } catch (_: SecurityException) {
            null
        }
    }

    fun resolve(id: Int, cwd: String, reply: (JSONObject) -> Unit) {
        worker.execute {
            val source = sources[id] ?: return@execute
            val result = JSONObject().put("kind", "path").put("id", id)
            try {
                val file = localFile(source.uri) ?: save(id, source.uri, File(cwd, "attachments"))
                result.put("path", file.path)
            } catch (error: Exception) {
                result.put("error", "无法打开文件：${error.message}")
            }
            main.post { if (sources.containsKey(id)) reply(result) }
        }
    }

    private fun localFile(uri: Uri): File? {
        val path = when {
            uri.scheme == "file" -> uri.path
            uri.authority == MediaStore.AUTHORITY -> mediaPath(uri)
            DocumentsContract.isDocumentUri(context, uri) -> {
                val id = DocumentsContract.getDocumentId(uri)
                if (uri.authority == "com.android.providers.media.documents") {
                    val number = id.substringAfter(':').toLongOrNull() ?: return null
                    mediaPath(ContentUris.withAppendedId(MediaStore.Files.getContentUri("external"), number))
                } else context.storagePath(uri, id)
            }
            else -> null
        }
        return path?.let(::File)?.takeIf { it.isFile && it.canRead() }
    }

    private fun mediaPath(uri: Uri): String? {
        val column = MediaStore.MediaColumns.DATA
        return context.contentResolver.query(uri, arrayOf(column), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }
    }

    private fun save(id: Int, uri: Uri, folder: File): File {
        val name = name(uri)
        folder.mkdirs()
        var target = folder.resolve(name)
        val base = target.nameWithoutExtension
        val suffix = name.removePrefix(base)
        var count = 1
        while (!target.createNewFile()) target = folder.resolve("$base (${count++})$suffix")
        try {
            open(uri).use { input ->
                target.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val count = input.read(buffer)
                        if (!sources.containsKey(id)) throw InterruptedIOException()
                        if (count < 0) break
                        output.write(buffer, 0, count)
                    }
                }
            }
            return target
        } catch (error: Exception) {
            target.delete()
            throw error
        }
    }
}
