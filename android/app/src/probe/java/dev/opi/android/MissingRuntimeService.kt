package dev.opi.android

import android.os.Looper

class MissingRuntimeService : EngineService() {
    override val library: String
        get() {
            check(Looper.myLooper() != Looper.getMainLooper()) { "在服务主线程加载运行时" }
            return "opi_intentionally_missing"
        }
}
