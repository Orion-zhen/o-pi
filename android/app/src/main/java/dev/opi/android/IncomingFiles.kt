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
import java.io.InputStream
import java.io.InterruptedIOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

private fun File.isReadableFile() = isFile && canRead()

// 页面只持有临时编号。只有预览和二进制引用才要求引擎能打开的路径。
internal class IncomingFiles(private val context: Context) {
    private sealed interface Source {
        val name: String
        fun open(): InputStream
        fun localFile(): File?
    }

    private class Local(val file: File, val temporary: Boolean = false) : Source {
        override val name = file.name
        override fun open() = file.inputStream()
        override fun localFile(): File? {
            // 相机缓存会在释放时删除，不能作为持久引用返回。
            if (temporary) return null
            if (!file.isReadableFile()) throw IOException("无法读取本地文件 $file")
            return file
        }
    }

    private inner class Content(private val uri: Uri) : Source {
        override val name by lazy {
            query(uri, OpenableColumns.DISPLAY_NAME)?.let { File(it).name }
                ?.takeUnless { it.isBlank() || it == "." || it == ".." } ?: "附件"
        }
        override fun open() = context.contentResolver.openInputStream(uri) ?: throw IOException("无法读取文件")
        override fun localFile() = contentPath(uri)?.let(::File)?.takeIf(File::isReadableFile)
    }

    private val sources = ConcurrentHashMap<Int, Source>()
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var sequence = 0

    fun register(uri: Uri): Int? {
        if (uri.scheme == "content") return register(Content(uri))
        if (uri.scheme != "file") return null
        val file = File(uri.path ?: return null)
        if (!file.isAbsolute) return null
        return register(Local(file))
    }

    fun registerPhoto(file: File) = register(Local(file, temporary = true))

    private fun register(source: Source): Int {
        val id = ++sequence
        sources[id] = source
        return id
    }

    fun release(id: Int) {
        val source = sources.remove(id)
        if (source is Local && source.temporary) source.file.delete()
    }

    fun close() {
        worker.shutdownNow()
        for (id in sources.keys) release(id)
    }

    fun response(id: Int): WebResourceResponse? {
        val source = sources[id] ?: return null
        return try {
            val headers = mapOf("Cache-Control" to "no-store", "X-Name" to Uri.encode(source.name))
            WebResourceResponse("application/octet-stream", null, 200, "OK", headers, source.open())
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
                val file = source.localFile() ?: save(id, source, File(cwd, "attachments"))
                result.put("path", file.path)
            } catch (error: Exception) {
                result.put("error", "无法打开文件：${error.message}")
            }
            main.post { if (sources.containsKey(id)) reply(result) }
        }
    }

    private fun contentPath(uri: Uri): String? {
        if (uri.authority == MediaStore.AUTHORITY) return query(uri, MediaStore.MediaColumns.DATA)
        if (!DocumentsContract.isDocumentUri(context, uri)) return null
        val id = DocumentsContract.getDocumentId(uri)
        if (uri.authority != "com.android.providers.media.documents") return context.storagePath(uri, id)
        val number = id.substringAfter(':').toLongOrNull() ?: return null
        val media = ContentUris.withAppendedId(MediaStore.Files.getContentUri("external"), number)
        return query(media, MediaStore.MediaColumns.DATA)
    }

    private fun query(uri: Uri, column: String): String? {
        return context.contentResolver.query(uri, arrayOf(column), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }
    }

    private fun save(id: Int, source: Source, folder: File): File {
        val name = source.name
        folder.mkdirs()
        var target = folder.resolve(name)
        val base = target.nameWithoutExtension
        val suffix = name.removePrefix(base)
        var count = 1
        while (!target.createNewFile()) target = folder.resolve("$base (${count++})$suffix")
        try {
            source.open().use { input ->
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
