package dev.opi.android

import android.os.Bundle
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.webkit.WebViewFeature

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            setContentView(TextView(this).apply { text = "请更新 Android 系统 WebView 后再打开工作区。" })
            return
        }
        enableEdgeToEdge()
        val view = WorkspaceView(this)
        setContentView(view)
        lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onResume(owner: LifecycleOwner) = view.page.onResume()
            override fun onPause(owner: LifecycleOwner) = view.page.onPause()
            override fun onDestroy(owner: LifecycleOwner) = view.destroy()
        })
        onBackPressedDispatcher.addCallback(this) { view.back { moveTaskToBack(true) } }
    }
}
