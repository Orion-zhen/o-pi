package dev.opi.android

import android.app.Service
import android.content.Intent
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Messenger
import android.os.ParcelFileDescriptor
import android.system.ErrnoException
import java.io.IOException
import java.io.OutputStream

class EngineService : Service() {
    override fun onBind(intent: Intent): IBinder = Messenger(Handler(dispatcher.looper) { message ->
        connect(message.obj as ParcelFileDescriptor)
        true
    }).binder

    private fun connect(peer: ParcelFileDescriptor) {
        val pipe = try {
            control ?: NodeRuntime.launch(this).also { control = it }
        } catch (error: UnsatisfiedLinkError) {
            return reject(peer, error)
        } catch (error: IOException) {
            return reject(peer, error)
        } catch (error: ErrnoException) {
            return reject(peer, error)
        }
        // Binder 已把描述符复制到本进程。移交后只有 JS 负责关闭它。
        val fd = peer.detachFd()
        try {
            pipe.write("$fd\n".toByteArray())
        } catch (error: IOException) {
            reject(ParcelFileDescriptor.adoptFd(fd), error)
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

    private companion object {
        // Service 可在同一进程内重建。连接线程串行启动和移交，每个进程只启动一次 Node。
        val dispatcher = HandlerThread("opi-connect").apply { start() }
        var control: OutputStream? = null
    }
}
