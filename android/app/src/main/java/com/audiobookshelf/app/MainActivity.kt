package com.audiobookshelf.app

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.util.Log
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.WebView
import androidx.core.app.ActivityCompat
import androidx.core.view.updateLayoutParams
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.anggrayudi.storage.SimpleStorage
import com.anggrayudi.storage.SimpleStorageHelper
import com.audiobookshelf.app.device.DeviceManager
import com.audiobookshelf.app.managers.DbManager
import com.audiobookshelf.app.managers.DownloadItemManager
import com.audiobookshelf.app.player.PlayerListener
import com.audiobookshelf.app.player.PlayerNotificationService
import com.audiobookshelf.app.plugins.AbsAudioPlayer
import com.audiobookshelf.app.plugins.AbsDatabase
import com.audiobookshelf.app.plugins.AbsDownloader
import com.audiobookshelf.app.plugins.AbsFileSystem
import com.audiobookshelf.app.plugins.AbsLogger
import com.getcapacitor.BridgeActivity
import com.getcapacitor.WebViewListener


class MainActivity : BridgeActivity() {
  companion object {
    // Process-wide on purpose: a download can outlive the activity that started it.
    private var startedActivities = 0

    // True from when the app opens another activity (sign-in browser, folder picker)
    // until this one is back in front.
    private var isWaitingOnOpenedActivity = false

    // The activity in use, null once it is destroyed
    private var current: MainActivity? = null

    /**
     * On Android TV audio plays only while the app is open. In the background, where it stays for a
     * download or a screen it opened, audio is paused. Phones and tablets may always play.
     */
    fun mayPlay(context: Context): Boolean = startedActivities > 0 || !DeviceManager.isAndroidTV(context)

    /** Closes the app on Android TV if it only stayed open to finish its downloads. */
    fun onDownloadsFinished(context: Context) {
      if (!DeviceManager.isAndroidTV(context) || startedActivities > 0 || isWaitingOnOpenedActivity) return
      if (DownloadItemManager.hasPendingDownloads) return // One was added just now
      val activity = current
      if (activity != null) {
        activity.closeApp()
      } else {
        // Already left with Back, onStop saved the position
        android.os.Process.killProcess(android.os.Process.myPid())
      }
    }
  }

  private val tag = "MainActivity"

  private var mBounded = false
  lateinit var foregroundService : PlayerNotificationService
  private lateinit var mConnection : ServiceConnection

  lateinit var pluginCallback : () -> Unit

  val storageHelper = SimpleStorageHelper(this)
  val storage = SimpleStorage(this)

  val REQUEST_PERMISSIONS = 1
  var PERMISSIONS_ALL = arrayOf(
    Manifest.permission.READ_EXTERNAL_STORAGE
  )

  public override fun onCreate(savedInstanceState: Bundle?) {
    current = this
    DbManager.initialize(applicationContext)

    registerPlugin(AbsAudioPlayer::class.java)
    registerPlugin(AbsDownloader::class.java)
    registerPlugin(AbsFileSystem::class.java)
    registerPlugin(AbsDatabase::class.java)
    registerPlugin(AbsLogger::class.java)

    super.onCreate(savedInstanceState)
    Log.d(tag, "onCreate")

    // Update the margins to handle edge-to-edge enforced in SDK 35
    // See: https://developer.android.com/develop/ui/views/layout/edge-to-edge
    val webView: WebView = findViewById(R.id.webview)
    webView.setOnApplyWindowInsetsListener { v, insets ->
      val (left, top, right, bottom) = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val sysInsets = insets.getInsets(WindowInsets.Type.systemBars())
        Log.d(tag, "safe sysInsets: $sysInsets")
        arrayOf(sysInsets.left, sysInsets.top, sysInsets.right, sysInsets.bottom)
      } else {
        arrayOf(
          insets.systemWindowInsetLeft,
          insets.systemWindowInsetTop,
          insets.systemWindowInsetRight,
          insets.systemWindowInsetBottom
        )
      }

      // Inject as CSS variables
      // NOTE: Possibly able to use in the future to support edge-to-edge better.
       val js = """
       document.documentElement.style.setProperty('--safe-area-inset-top', '${top}px');
       document.documentElement.style.setProperty('--safe-area-inset-bottom', '${bottom}px');
       document.documentElement.style.setProperty('--safe-area-inset-left', '${left}px');
       document.documentElement.style.setProperty('--safe-area-inset-right', '${right}px');
      """.trimIndent()
      webView.evaluateJavascript(js, null)

      // Set margins
      v.updateLayoutParams<ViewGroup.MarginLayoutParams> {
        leftMargin = left
        bottomMargin = bottom
        rightMargin = right
        topMargin = top
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        WindowInsets.CONSUMED
      } else {
        insets
      }
    }

    // If running on Android TV, inject a CSS class for TV-specific styling.
    // Primary path: WebViewClient.onPageStarted runs synchronously before the
    // page's scripts (incl. the Nuxt tv plugin) execute, so the class is
    // present before TV-mode init checks for it — fixes the CSS-injection race
    // (I2). super.onCreate() above started the (async) page load, so this
    // listener is registered before the first onPageStarted dispatches.
    // Backup path: the original webView.post injection is retained — classList
    // .add is idempotent, so a redundant late add is harmless and covers any
    // first-load edge on flaky TV WebViews.
    if (DeviceManager.isAndroidTV(this)) {
      Log.d(tag, "Android TV detected, injecting tv mode class")
      val tvClassJs = "if(document.documentElement)document.documentElement.classList.add('android-tv');"
      // Most reliable path: a document-start script runs inside every new
      // document before the page's own scripts. evaluateJavascript from
      // onPageStarted can still execute against the previous (blank) document,
      // which left TV mode off on some cold starts.
      if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
        try {
          WebViewCompat.addDocumentStartJavaScript(bridge.webView, tvClassJs, setOf("*"))
        } catch (e: Exception) {
          Log.w(tag, "addDocumentStartJavaScript failed: ${e.message}")
        }
      }
      bridge.addWebViewListener(object : WebViewListener() {
        override fun onPageStarted(webView: WebView) {
          webView.evaluateJavascript(tvClassJs, null)
        }

        override fun onPageLoaded(webView: WebView) {
          webView.evaluateJavascript(tvClassJs, null)
        }
      })
      webView.post {
        webView.evaluateJavascript(tvClassJs, null)
      }
    }

    val permission = ActivityCompat.checkSelfPermission(this, Manifest.permission.READ_EXTERNAL_STORAGE)
    if (permission != PackageManager.PERMISSION_GRANTED) {
      ActivityCompat.requestPermissions(this,
        PERMISSIONS_ALL,
        REQUEST_PERMISSIONS)
    }
  }

  override fun onStart() {
    super.onStart()
    startedActivities++
  }

  override fun onResume() {
    super.onResume()
    isWaitingOnOpenedActivity = false
  }

  // startActivity, Capacitor's Browser and the folder picker all come through here. Permission
  // dialogs do not, but they only pause this activity.
  override fun startActivityForResult(intent: Intent, requestCode: Int, options: Bundle?) {
    super.startActivityForResult(intent, requestCode, options)
    isWaitingOnOpenedActivity = true
  }

  override fun onStop() {
    super.onStop()
    startedActivities--
    // On Android TV, fully terminate when the user leaves (Home button, etc.)
    // so the app always starts fresh. The WebView/JS state goes stale when
    // resumed from memory, breaking TV navigation. Mobile is unaffected.
    // Audio always stops — tester feedback indicates background audio on TV
    // is not desired and causes confusion.
    if (DeviceManager.isAndroidTV(this) && !isChangingConfigurations) {
      if (isWaitingOnOpenedActivity || DownloadItemManager.hasPendingDownloads) {
        // Closing now would lose the sign-in, the chosen folder or the download.
        Log.i(tag, "Staying open: waiting on an opened activity or a download")
        if (isPlayerNotificationServiceInitialized()) {
          // This activity may be gone by the time the app closes, so save now. Before the pause,
          // because that saves nothing if the last sync was less than a second ago.
          val syncer = foregroundService.mediaProgressSyncer
          syncer.saveBeforeExit()
          foregroundService.pause()
          if (syncer.listeningTimerRunning) PlayerListener.onPausedWhileBuffering(foregroundService)
        }
      } else {
        closeApp()
      }
    }
  }

  private fun closeApp() {
    if (isPlayerNotificationServiceInitialized()) {
      foregroundService.mediaProgressSyncer.saveBeforeExit()
    }
    finishAndRemoveTask()
    android.os.Process.killProcess(android.os.Process.myPid())
  }

  override fun onDestroy() {
    super.onDestroy()
    if (current === this) current = null
  }

  override fun onPostCreate(savedInstanceState: Bundle?) {
    super.onPostCreate(savedInstanceState)
    Log.d(tag, "onPostCreate MainActivity")

    mConnection = object : ServiceConnection {
      override fun onServiceDisconnected(name: ComponentName) {
        Log.w(tag, "Service Disconnected $name")
        mBounded = false
      }

      override fun onServiceConnected(name: ComponentName, service: IBinder) {
        Log.d(tag, "Service Connected $name")

        mBounded = true
        val mLocalBinder = service as PlayerNotificationService.LocalBinder
        foregroundService = mLocalBinder.getService()

        // Let NativeAudio know foreground service is ready and setup event listener
        pluginCallback()
      }
    }

    Intent(this, PlayerNotificationService::class.java).also { intent ->
      Log.d(tag, "Binding PlayerNotificationService")
      bindService(intent, mConnection, Context.BIND_AUTO_CREATE)
    }
  }

  fun isPlayerNotificationServiceInitialized():Boolean {
    return ::foregroundService.isInitialized
  }

  fun stopMyService() {
    if (mBounded) {
      mConnection.let { unbindService(it) };
      mBounded = false;
    }
    val stopIntent = Intent(this, PlayerNotificationService::class.java)
    stopService(stopIntent)
  }

  override fun onSaveInstanceState(outState: Bundle) {
    storageHelper.onSaveInstanceState(outState)
    super.onSaveInstanceState(outState)
    outState.clear()
  }

  override fun onRestoreInstanceState(savedInstanceState: Bundle) {
    super.onRestoreInstanceState(savedInstanceState)
    storageHelper.onRestoreInstanceState(savedInstanceState)
  }

  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    // Mandatory for Activity, but not for Fragment & ComponentActivity
    storageHelper.storage.onActivityResult(requestCode, resultCode, data)
  }

  override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    Log.d(tag, "onRequestPermissionResult $requestCode")
    permissions.forEach { Log.d(tag, "PERMISSION $it") }
    grantResults.forEach { Log.d(tag, "GRANTREUSLTS $it") }
    // Mandatory for Activity, but not for Fragment & ComponentActivity
    storageHelper.onRequestPermissionsResult(requestCode, permissions, grantResults)
  }
}
