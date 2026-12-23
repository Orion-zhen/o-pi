package dev.opi.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.FrameLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.core.view.WindowCompat
import androidx.webkit.WebViewFeature
import java.io.File

class MainActivity : ComponentActivity() {
    private var workspace: WorkspaceView? = null
    private val settings = registerForActivityResult(StartActivityForResult()) { checkStorage() }
    private val permission = registerForActivityResult(RequestPermission()) { checkStorage() }
    private val notifications = registerForActivityResult(RequestPermission()) {}
    private val files = FileActions(this) { workspace?.bridge }

    override fun onCreate(savedInstanceState: Bundle?) {
        if (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES) {
            setTheme(android.R.style.Theme_Material_NoActionBar)
        }
        super.onCreate(savedInstanceState)
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            setContentView(TextView(this).apply { text = "请更新 Android 系统 WebView 后再打开工作区。" })
            return
        }
        enableEdgeToEdge()
        installShortcuts()
        files.capture = savedInstanceState?.getString("capture")?.let(::File)
        checkStorage(requestIfMissing = savedInstanceState == null)
        if (workspace == null) {
            val retry = Button(this).apply {
                text = "允许 opi 访问手机存储"
                setOnClickListener { checkStorage(requestIfMissing = true) }
            }
            setContentView(retry, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER))
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("capture", files.capture?.path)
        super.onSaveInstanceState(outState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        deliverIntent()
    }

    private fun deliverIntent() {
        val view = workspace ?: return
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) view.bridge.accept(intent)
        setIntent(Intent(Intent.ACTION_MAIN))
    }

    private fun checkStorage(requestIfMissing: Boolean = false) {
        if (workspace != null) return
        if (hasStorageAccess()) return openWorkspace()
        if (!requestIfMissing) return
        if (Build.VERSION.SDK_INT >= 30) {
            settings.launch(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:$packageName")))
        } else permission.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)
    }

    private fun openWorkspace() {
        val view = WorkspaceView(this, files::choose, ::setBars, files::chooseDirectory)
        workspace = view
        view.page.webChromeClient = files
        setContentView(view)
        onBackPressedDispatcher.addCallback(this) { view.back { moveTaskToBack(true) } }
        deliverIntent()
        requestNotifications()
    }

    private fun setBars(dark: Boolean) {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = !dark
        controller.isAppearanceLightNavigationBars = !dark
    }

    private fun requestNotifications() {
        if (Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        val prefs = getPreferences(MODE_PRIVATE)
        if (prefs.getBoolean("askedNotifications", false)) return
        prefs.edit().putBoolean("askedNotifications", true).apply()
        notifications.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    override fun onResume() {
        super.onResume()
        val view = workspace ?: return
        if (hasStorageAccess()) view.page.onResume() else recreate()
    }

    override fun onPause() {
        workspace?.page?.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        files.close()
        workspace?.destroy()
        super.onDestroy()
    }
}
