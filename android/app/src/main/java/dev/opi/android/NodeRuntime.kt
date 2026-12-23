package dev.opi.android

import android.content.Context
import android.content.res.AssetManager
import android.os.ParcelFileDescriptor
import android.os.Process
import android.system.Os
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.nio.file.Files
import kotlin.concurrent.thread

internal object NodeRuntime {
    private lateinit var control: OutputStream

    fun send(json: String) = control.write("$json\n".toByteArray())

    fun launch(context: Context, home: String, onEvent: (String) -> Unit) {
        if (::control.isInitialized) return
        System.loadLibrary("opi")
        val runtime = context.noBackupFilesDir.resolve("runtime")
        // 调试包可用相同的 versionCode 覆盖安装。解包完成后才标记本次安装。
        val installed = context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime
        val marker = runtime.resolve(".installed-$installed")
        if (!marker.exists()) {
            if (!runtime.deleteRecursively()) throw IOException("无法替换引擎目录 $runtime")
            Files.createDirectory(runtime.toPath())
            context.assets.unpack("bridge.mjs", runtime)
            context.assets.unpack("app", runtime)
            marker.createNewFile()
        }
        Os.setenv("HOME", home, true)
        Os.setenv("TMPDIR", context.cacheDir.path, true)

        val (node, service) = ParcelFileDescriptor.createSocketPair()
        val input = ParcelFileDescriptor.AutoCloseInputStream(service.dup()).bufferedReader()
        thread(name = "opi-events") { input.useLines { it.forEach(onEvent) } }
        Thread(null, {
            try {
                start(runtime.resolve("bridge.mjs").path, node.detachFd())
            } finally {
                // node::Start 返回后不能在原进程再次启动。
                Process.killProcess(Process.myPid())
            }
        }, "opi-node", 8L * 1024 * 1024).start()
        control = ParcelFileDescriptor.AutoCloseOutputStream(service)
    }

    private fun AssetManager.unpack(path: String, root: File) {
        val target = root.resolve(path).toPath()
        val children = list(path) ?: throw IOException("无法列出资源 $path")
        if (children.isEmpty()) {
            open(path).use { Files.copy(it, target) }
        } else {
            Files.createDirectory(target)
            for (name in children) unpack("$path/$name", root)
        }
    }

    private external fun start(script: String, control: Int)
}
