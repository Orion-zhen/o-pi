package dev.opi.android

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.storage.StorageManager
import android.provider.DocumentsContract
import java.io.File

internal fun Context.hasStorageAccess(): Boolean = if (Build.VERSION.SDK_INT >= 30) {
    Environment.isExternalStorageManager()
} else {
    checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
}

private const val STORAGE_PROVIDER = "com.android.externalstorage.documents"
internal val storageRootUri: Uri = DocumentsContract.buildRootUri(STORAGE_PROVIDER, "primary")

@Suppress("DEPRECATION")
internal fun storageRoot(): File = Environment.getExternalStorageDirectory()

// 只有系统存储提供方的树 ID 才表示卷和相对路径。Node 使用真实路径，不持有 URI 授权。
internal fun Context.directoryPath(tree: Uri): String? = storagePath(tree, DocumentsContract.getTreeDocumentId(tree))

internal fun Context.storagePath(uri: Uri, id: String): String? {
    if (uri.authority == "com.android.providers.downloads.documents" && id.startsWith("raw:/")) {
        return id.removePrefix("raw:")
    }
    if (uri.authority != STORAGE_PROVIDER || ':' !in id) return null
    val volume = id.substringBefore(':')
    val base = when {
        volume == "primary" -> storageRoot()
        volume == "home" -> storageRoot().resolve(Environment.DIRECTORY_DOCUMENTS)
        Build.VERSION.SDK_INT >= 30 -> getSystemService(StorageManager::class.java).storageVolumes
            .find { it.uuid.equals(volume, ignoreCase = true) }?.directory ?: return null
        else -> return null
    }
    return base.resolve(id.substringAfter(':')).path
}
