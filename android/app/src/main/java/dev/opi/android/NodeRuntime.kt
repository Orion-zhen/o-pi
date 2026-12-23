package dev.opi.android

import android.content.Context
import android.content.res.AssetManager
import android.os.ParcelFileDescriptor
import android.os.Process
import android.system.Os
import java.io.File
import java.io.OutputStream

internal object NodeRuntime {
    fun launch(context: Context, library: String): OutputStream {
        System.loadLibrary(library)
        val root = context.noBackupFilesDir
        val home = root.resolve("home")
        val agent = home.resolve(".pi/agent")
        val workspace = home.resolve("workspace")
        val runtime = root.resolve("runtime")
        check(agent.mkdirs() || agent.isDirectory) { "无法创建配置目录 $agent" }
        check(workspace.mkdirs() || workspace.isDirectory) { "无法创建工作区 $workspace" }
        check(runtime.deleteRecursively()) { "无法替换引擎目录 $runtime" }
        context.assets.unpack("bridge.mjs", runtime)
        context.assets.unpack("app", runtime)
        Os.setenv("HOME", home.path, true)
        Os.setenv("PI_CODING_AGENT_DIR", agent.path, true)
        Os.setenv("TMPDIR", context.cacheDir.path, true)
        Os.setenv("PI_OPI_RESOURCE_DIR", runtime.resolve("app/resources").path, true)
        check(changeDirectory(workspace.path)) { "无法进入工作区 $workspace" }

        val (read, write) = ParcelFileDescriptor.createPipe()
        Thread(null, {
            try {
                start(runtime.resolve("bridge.mjs").path, read.detachFd())
            } finally {
                // node::Start 返回后不能在原进程再次启动。
                Process.killProcess(Process.myPid())
            }
        }, "opi-node", 8L * 1024 * 1024).start()
        return ParcelFileDescriptor.AutoCloseOutputStream(write)
    }

    private fun AssetManager.unpack(path: String, root: File) {
        val target = root.resolve(path)
        val children = list(path).orEmpty()
        if (children.isEmpty()) {
            target.parentFile?.mkdirs()
            open(path).use { input -> target.outputStream().use { input.copyTo(it) } }
        } else {
            for (name in children) unpack("$path/$name", root)
        }
    }

    private external fun changeDirectory(path: String): Boolean
    private external fun start(script: String, control: Int): Int
}
