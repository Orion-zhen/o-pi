package dev.opi.android

import android.content.Context
import android.content.res.AssetManager
import android.os.ParcelFileDescriptor
import android.os.Process
import android.system.ErrnoException
import android.system.Os
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.OutputStream
import java.nio.file.Files
import kotlin.concurrent.thread

internal object NodeRuntime {
    private lateinit var control: OutputStream

    fun connectPage(context: Context, peer: ParcelFileDescriptor, onEvent: (JSONObject) -> Unit) {
        try {
            if (!::control.isInitialized) launch(context, onEvent)
        } catch (error: UnsatisfiedLinkError) {
            return reject(peer, error)
        } catch (error: IOException) {
            return reject(peer, error)
        } catch (error: ErrnoException) {
            return reject(peer, error)
        }
        transfer(peer, null)
    }

    fun openFile(peer: ParcelFileDescriptor, file: String) = transfer(peer, file)

    fun stop(sessionId: String) {
        try {
            send(JSONObject().put("stop", sessionId).toString())
        } catch (_: IOException) {
            // 引擎已退出，运行时会结束本进程。
        }
    }

    private fun send(json: String) = control.write("$json\n".toByteArray())

    private fun transfer(peer: ParcelFileDescriptor, file: String?) {
        // 移交成功后只有 Node 负责关闭描述符。预览通道不能写入页面启动错误。
        val fd = peer.detachFd()
        try {
            send(if (file == null) """{"fd":$fd}""" else """{"fd":$fd,"file":$file}""")
        } catch (error: IOException) {
            val returned = ParcelFileDescriptor.adoptFd(fd)
            if (file == null) reject(returned, error) else returned.close()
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

    private fun launch(context: Context, onEvent: (JSONObject) -> Unit) {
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
        Os.setenv("HOME", context.engineHome.path, true)
        Os.setenv("TMPDIR", context.cacheDir.path, true)

        val (node, service) = ParcelFileDescriptor.createSocketPair()
        // 控制流随进程持有描述符，事件线程只借用读端。
        control = ParcelFileDescriptor.AutoCloseOutputStream(service)
        thread(name = "opi-events") {
            FileInputStream(service.fileDescriptor).bufferedReader().useLines { lines ->
                for (line in lines) onEvent(JSONObject(line))
            }
        }
        Thread(null, {
            try {
                start(runtime.resolve("bridge.mjs").path, node.detachFd())
            } finally {
                // node::Start 返回后不能在原进程再次启动。
                Process.killProcess(Process.myPid())
            }
        }, "opi-node", 8L * 1024 * 1024).start()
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
