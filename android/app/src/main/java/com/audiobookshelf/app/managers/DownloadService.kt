package com.audiobookshelf.app.managers

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.audiobookshelf.app.MainActivity
import com.audiobookshelf.app.R

/**
 * Tells Android that the app is busy while downloads are pending. Without it Android stops the app
 * soon after the user has opened others. It does not download anything itself.
 */
class DownloadService : Service() {
  companion object {
    private const val TAG = "DownloadService"
    private const val CHANNEL_ID = "downloads"
    private const val NOTIFICATION_ID = 20 // The player has 10

    /**
     * Starts or ends the service, whichever fits the pending downloads. Call it when they change, and
     * when the app comes to the front, because Android can have refused or ended it until then.
     */
    @Synchronized
    fun update(context: Context) {
      val intent = Intent(context, DownloadService::class.java)
      try {
        // Not startForegroundService: Android closes an app that ends such a service too early, and a
        // download can fail at once. This one needs the app in front, as it is when the user asks for a download
        if (DownloadItemManager.hasPendingDownloads) context.startService(intent) else context.stopService(intent)
      } catch (e: Exception) {
        Log.w(TAG, "Android refused the service, the downloads go on without it", e)
      }
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    try {
      ServiceCompat.startForeground(this, NOTIFICATION_ID, createNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      Log.i(TAG, "Running in the foreground")
    } catch (e: Exception) {
      Log.w(TAG, "Android refused the foreground, the downloads go on without it", e)
      stopSelf()
    }
    // The pending downloads are gone when Android ends the app
    return START_NOT_STICKY
  }

  // Android 15 allows six hours a day, and closes an app whose service goes on. Once the service has
  // ended, Android cuts the connections of an app that is not in front, so its downloads fail
  override fun onTimeout(startId: Int, fgsType: Int) {
    Log.w(TAG, "Time limit reached, type=$fgsType. The service ends, downloads only go on with the app in front")
    stopSelf()
  }

  override fun onDestroy() {
    Log.i(TAG, "Ended")
    super.onDestroy()
  }

  private fun createNotification() =
          NotificationCompat.Builder(this, CHANNEL_ID.also { createChannel() })
                  .setSmallIcon(R.drawable.icon_monochrome)
                  .setContentTitle(getString(R.string.downloading))
                  .setContentIntent(
                          PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
                  )
                  .setPriority(NotificationCompat.PRIORITY_LOW)
                  .setSilent(true)
                  .setOngoing(true)
                  .build()

  private fun createChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val channel = NotificationChannel(CHANNEL_ID, getString(R.string.downloads), NotificationManager.IMPORTANCE_LOW)
    getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
  }
}
