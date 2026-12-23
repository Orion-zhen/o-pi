package dev.opi.android

import android.os.Bundle
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.webkit.WebViewFeature

class MainActivity : ComponentActivity() {
    private var workspace: WorkspaceView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            setContentView(TextView(this).apply { text = "请更新 Android 系统 WebView 后再打开工作区。" })
            return
        }
        enableEdgeToEdge()
        val view = WorkspaceView(this)
        workspace = view
        setContentView(view)
        view.openWorkspace()
        onBackPressedDispatcher.addCallback(this) { view.back { moveTaskToBack(true) } }
    }

    override fun onResume() {
        super.onResume()
        workspace?.page?.onResume()
    }

    override fun onPause() {
        workspace?.page?.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        workspace?.destroy()
        super.onDestroy()
    }
}
