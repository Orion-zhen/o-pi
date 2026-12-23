package dev.opi.android

import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.MimeTypeMap
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.OpenDocument
import androidx.activity.result.contract.ActivityResultContracts.OpenDocumentTree
import androidx.activity.result.contract.ActivityResultContracts.OpenMultipleDocuments
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.TakePicture
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException

internal fun Context.fileUri(file: File): Uri = FileProvider.getUriForFile(this, "$packageName.files", file)

internal class FileActions(private val activity: ComponentActivity, private val bridge: () -> AndroidBridge?) : WebChromeClient() {
    private val directory = activity.registerForActivityResult(OpenDocumentTree()) { bridge()?.directorySelected(it) }
    private val documents = activity.registerForActivityResult(OpenMultipleDocuments()) { bridge()?.share(it) }
    private val photos = activity.registerForActivityResult(PickMultipleVisualMedia()) { bridge()?.share(it) }
    private val camera = activity.registerForActivityResult(TakePicture()) { success ->
        val file = capture ?: return@registerForActivityResult
        capture = null
        val target = bridge()
        if (success && target != null) target.sharePhoto(file) else file.delete()
    }
    var capture: File? = null

    // 导入会话使用网页的单文件输入框，附件使用下方的原生菜单。
    private var upload: ValueCallback<Array<Uri>>? = null
    private val document = activity.registerForActivityResult(OpenDocument()) { uri ->
        finishUpload(uri?.let { arrayOf(it) })
    }

    private fun finishUpload(value: Array<Uri>?) {
        val callback = upload
        upload = null
        callback?.onReceiveValue(value)
    }

    override fun onShowFileChooser(webView: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
        finishUpload(null)
        upload = callback
        document.launch(arrayOf("*/*"))
        return true
    }

    fun close() = finishUpload(null)

    fun chooseDirectory() = directory.launch(storageRootUri)

    fun choose() {
        AlertDialog.Builder(activity).setItems(arrayOf("选择文件", "从相册选择", "拍照")) { _, choice ->
            try {
                when (choice) {
                    0 -> documents.launch(arrayOf("*/*"))
                    1 -> photos.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly))
                    2 -> {
                        val cache = activity.cacheDir.resolve("camera").apply { mkdirs() }
                        val file = File.createTempFile("opi-", ".jpg", cache)
                        capture = file
                        camera.launch(activity.fileUri(file))
                    }
                }
            } catch (_: ActivityNotFoundException) {
                capture?.delete()
                capture = null
                Toast.makeText(activity, "没有可处理此操作的应用", Toast.LENGTH_SHORT).show()
            } catch (error: IOException) {
                Toast.makeText(activity, error.message, Toast.LENGTH_SHORT).show()
            }
        }.show()
    }
}

internal fun Context.fileMenu(file: File) {
    AlertDialog.Builder(this).setTitle(file.name).setItems(arrayOf("分享", "用其他应用打开", "用其他应用编辑")) { _, choice ->
        val action = when (choice) {
            0 -> Intent.ACTION_SEND
            1 -> Intent.ACTION_VIEW
            else -> Intent.ACTION_EDIT
        }
        val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase())
            ?: if (action == Intent.ACTION_EDIT) "text/plain" else "application/octet-stream"
        val uri = try {
            fileUri(file)
        } catch (_: IllegalArgumentException) {
            return@setItems Toast.makeText(this, "此文件不在共享存储中", Toast.LENGTH_SHORT).show()
        }
        val intent = Intent(action).apply {
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (action == Intent.ACTION_EDIT) addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            if (action == Intent.ACTION_SEND) {
                type = mime
                putExtra(Intent.EXTRA_STREAM, uri)
                clipData = ClipData.newRawUri(file.name, uri)
            } else setDataAndType(uri, mime)
        }
        startActivity(Intent.createChooser(intent, null).putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS,
            arrayOf(android.content.ComponentName(this, MainActivity::class.java))))
    }.show()
}
