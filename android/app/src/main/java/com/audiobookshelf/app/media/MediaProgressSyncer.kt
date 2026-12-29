package com.audiobookshelf.app.media

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import com.audiobookshelf.app.data.LocalMediaProgress
import com.audiobookshelf.app.data.MediaProgress
import com.audiobookshelf.app.data.PlaybackSession
import com.audiobookshelf.app.device.DeviceManager
import com.audiobookshelf.app.player.PlayerNotificationService
import com.audiobookshelf.app.plugins.AbsLogger
import com.audiobookshelf.app.server.ApiHandler
import java.util.*
import kotlin.concurrent.schedule

data class MediaProgressSyncData(
        var timeListened: Long, // seconds
        var duration: Double, // seconds
        var currentTime: Double // seconds
)

data class SyncResult(
        var serverSyncAttempted: Boolean,
        var serverSyncSuccess: Boolean?,
        var serverSyncMessage: String?
)

class MediaProgressSyncer(
        val playerNotificationService: PlayerNotificationService,
        private val apiHandler: ApiHandler
) {
  private val tag = "MediaProgressSync"
  private val METERED_CONNECTION_SYNC_INTERVAL = 60000

  private var listeningTimerTask: TimerTask? = null
  var listeningTimerRunning: Boolean = false

  // Both on SystemClock.elapsedRealtime(). The system may set the wall clock while playing.
  private var lastSyncTime: Long = 0
  private var failedSyncs: Int = 0
  private var lastCountedTime: Long = 0 // listening up to here is in uncountedTime, 0 while nothing plays
  private var uncountedTime: Long = 0 // listening that is not in currentPlaybackSession yet, in ms
  private var countedSessionId: String = "" // whose listening that is, also while there is no session here
  private var unsavedSeekTime: Long = 0 // when the user seeked while paused, 0 once saved
  private var playbackRun: Int = 0 // counts the starts, see ifStillRun

  /** Listening time of a streamed session that the server has not confirmed, in seconds. */
  private class Unconfirmed {
    var seconds: Long = 0
    var onTheWay: Long = 0 // the part that was sent, unless the server surely did not count it
  }
  private val unconfirmed = mutableMapOf<String, Unconfirmed>() // by session id, a late answer may be for an older one

  var currentPlaybackSession: PlaybackSession? = null // copy of pb session currently syncing
  var currentLocalMediaProgress: LocalMediaProgress? = null

  private val currentDisplayTitle
    get() = currentPlaybackSession?.displayTitle ?: "Unset"
  val currentIsLocal
    get() = currentPlaybackSession?.isLocal == true
  val currentSessionId
    get() = currentPlaybackSession?.id ?: ""
  private val currentPlaybackDuration
    get() = currentPlaybackSession?.duration ?: 0.0

  /**
   * Changes the state for the answer to a sync, unless playback has started again since the sync was
   * sent. Then the state belongs to that playback, and the answer comes too late to change it.
   */
  private inline fun ifStillRun(run: Int, change: () -> Unit) {
    synchronized(this) { if (run == playbackRun) change() }
  }

  fun start(playbackSession: PlaybackSession) {
    if (listeningTimerRunning) {
      Log.d(tag, "start: Timer already running for $currentDisplayTitle")
      if (playbackSession.id != currentSessionId) {
        Log.d(tag, "Playback session changed, reset timer")
        currentLocalMediaProgress = null
        listeningTimerTask?.cancel()
        lastSyncTime = 0L
        Log.d(tag, "start: Set last sync time 0 $lastSyncTime")
        failedSyncs = 0
      } else {
        return
      }
    } else if (playbackSession.id != currentSessionId) {
      currentLocalMediaProgress = null
    }

    listeningTimerRunning = true
    unsavedSeekTime = 0L
    synchronized(this) {
      playbackRun++
      lastSyncTime = SystemClock.elapsedRealtime()
      if (playbackSession.id == countedSessionId) {
        // It may have played on while the server was asked for another book
        countListening(true)
      } else {
        lastCountedTime = lastSyncTime
        uncountedTime = 0L
        countedSessionId = playbackSession.id
      }
      currentPlaybackSession = playbackSession.clone()
    }
    Log.d(
            tag,
            "start: init last sync time $lastSyncTime with playback session id=${currentPlaybackSession?.id}"
    )

    listeningTimerTask =
            Timer("ListeningTimer", false).schedule(15000L, 15000L) {
              Handler(Looper.getMainLooper()).post() {
                if (playerNotificationService.currentPlayer.isPlaying) {
                  // Set auto sleep timer if enabled and within start/end time
                  playerNotificationService.sleepTimerManager.checkAutoSleepTimer()

                  // Only sync with server on unmetered connection every 15s OR sync with server if
                  // last sync time is >= 60s
                  val shouldSyncServer =
                          PlayerNotificationService.isUnmeteredNetwork ||
                                  SystemClock.elapsedRealtime() - lastSyncTime >=
                                          METERED_CONNECTION_SYNC_INTERVAL

                  val currentTime = playerNotificationService.getCurrentTimeSeconds()
                  if (currentTime > 0) {
                    sync(shouldSyncServer, currentTime) { syncResult ->
                      Log.d(tag, "Sync complete")

                      currentPlaybackSession?.let { playbackSession ->
                        MediaEventManager.saveEvent(playbackSession, syncResult)
                      }
                    }
                  }
                }
              }
            }
  }

  fun play(playbackSession: PlaybackSession) {
    Log.d(tag, "play ${playbackSession.displayTitle}")
    MediaEventManager.playEvent(playbackSession)

    start(playbackSession)
  }

  fun stop(shouldSync: Boolean? = true, cb: () -> Unit) {
    if (!listeningTimerRunning) {
      reset()
      return cb()
    }

    listeningTimerTask?.cancel()
    listeningTimerTask = null
    listeningTimerRunning = false
    Log.d(tag, "stop: Stopping listening for $currentDisplayTitle")

    val currentTime =
            if (shouldSync == true) playerNotificationService.getCurrentTimeSeconds() else 0.0
    if (currentTime > 0) { // Current time should always be > 0 on stop
      val run = playbackRun
      sync(true, currentTime) { syncResult ->
        ifStillRun(run) {
          currentPlaybackSession?.let { playbackSession ->
            MediaEventManager.stopEvent(playbackSession, syncResult)
          }

          reset()
        }
        cb()
      }
    } else {
      currentPlaybackSession?.let { playbackSession ->
        MediaEventManager.stopEvent(playbackSession, null)
      }

      reset()
      cb()
    }
  }

  fun pause(cb: () -> Unit) {
    if (!listeningTimerRunning) return

    listeningTimerTask?.cancel()
    listeningTimerTask = null
    listeningTimerRunning = false
    Log.d(tag, "pause: Pausing progress syncer for $currentDisplayTitle")
    Log.d(tag, "pause: Last sync time $lastSyncTime")

    val currentTime = playerNotificationService.getCurrentTimeSeconds()
    if (currentTime > 0) { // Current time should always be > 0 on pause
      val run = playbackRun
      val pausedSession = currentPlaybackSession
      sync(true, currentTime) { syncResult ->
        ifStillRun(run) {
          lastSyncTime = 0L
          Log.d(tag, "pause: Set last sync time 0 $lastSyncTime")
          failedSyncs = 0
        }

        pausedSession?.let { playbackSession ->
          MediaEventManager.pauseEvent(playbackSession, syncResult)
        }

        cb()
      }
    } else {
      lastSyncTime = 0L
      Log.d(tag, "pause: Set last sync time 0 $lastSyncTime (current time < 0)")
      failedSyncs = 0

      currentPlaybackSession?.let { playbackSession ->
        MediaEventManager.pauseEvent(playbackSession, null)
      }

      cb()
    }
  }

  fun finished(cb: () -> Unit) {
    if (!listeningTimerRunning) return

    listeningTimerTask?.cancel()
    listeningTimerTask = null
    listeningTimerRunning = false
    Log.d(tag, "finished: Stopping listening for $currentDisplayTitle")

    val run = playbackRun
    sync(true, currentPlaybackSession?.duration ?: 0.0) { syncResult ->
      ifStillRun(run) {
        reset()

        currentPlaybackSession?.let { playbackSession ->
          MediaEventManager.finishedEvent(playbackSession, syncResult)
        }
      }

      cb()
    }
  }

  fun seek() {
    currentPlaybackSession?.currentTime = playerNotificationService.getCurrentTimeSeconds()
    Log.d(tag, "seek: $currentDisplayTitle, currentTime=${currentPlaybackSession?.currentTime}")

    if (currentPlaybackSession == null) {
      Log.e(tag, "seek: Playback session not set")
      return
    }

    if (!listeningTimerRunning) unsavedSeekTime = System.currentTimeMillis()

    MediaEventManager.seekEvent(currentPlaybackSession!!, null)
  }

  /**
   * Only a player that plays counts as listening. Called whenever that changes, also where
   * PlayerListener ignores it: the timer goes on while a book loads, and the user may pause then.
   */
  fun countListening(isPlaying: Boolean) {
    val now = SystemClock.elapsedRealtime()
    if (lastCountedTime > 0) uncountedTime += (now - lastCountedTime).coerceAtLeast(0L)
    lastCountedTime = if (isPlaying) now else 0L
  }

  /** Whole seconds listened since the last call; the remainder counts next time. */
  private fun takeUncountedSeconds(): Long {
    countListening(lastCountedTime > 0)
    val seconds = uncountedTime / 1000L
    uncountedTime -= seconds * 1000L
    synchronized(unconfirmed) {
      if (!currentIsLocal) unconfirmed.getOrPut(currentSessionId) { Unconfirmed() }.seconds += seconds
    }
    return seconds
  }

  /** The seconds to send: what the server does not have, except what is on its way already. */
  private fun takeUnsentSeconds(sessionId: String): Long = synchronized(unconfirmed) {
    val session = unconfirmed.getOrPut(sessionId) { Unconfirmed() }
    val seconds = session.seconds - session.onTheWay
    session.onTheWay += seconds
    seconds
  }

  /**
   * The answer to a sync, however late. Seconds that the server surely did not count go out with the
   * next sync of that session. If that is unknown they are never sent again, they could count twice:
   * the saved session has them, and stays until it is sent as a whole.
   * @return whether the server has all of the session's listening time
   */
  private fun confirmSeconds(sessionId: String, seconds: Long, success: Boolean, notReceived: Boolean): Boolean = synchronized(unconfirmed) {
    if (!success && !notReceived) return false
    val session = unconfirmed[sessionId] ?: return true
    session.onTheWay -= seconds
    if (success) session.seconds -= seconds
    if (session.seconds == 0L) unconfirmed.remove(sessionId)
    session.seconds == 0L
  }

  /**
   * Notes who listens, before the session is saved. If another user has signed in at the same server
   * since the last save, the listening from there on becomes a session of its own. The one before
   * stays on the device as it was saved.
   */
  private fun noteListener() {
    val session = currentPlaybackSession ?: return
    val userId = DeviceManager.getSignedInUserId(session.serverConnectionConfigId) ?: return
    if (DeviceManager.areDifferentUsers(session.listenerId, userId)) {
      if (!session.isLocal) return // The server keeps it for the user who opened it
      val newId = UUID.randomUUID().toString()
      // The book may be played on from the service's own session, see reset()
      listOfNotNull(playerNotificationService.currentPlaybackSession?.takeIf { it.id == session.id }, session).forEach {
        it.id = newId
        it.startedAt = System.currentTimeMillis()
        it.timeListening = 0L
      }
      countedSessionId = newId
    }
    session.listenerId = userId
  }

  /**
   * Saves the current position on the device only, before the process is killed or after an error of
   * the player. A saved session is sent to the server the next time the app connects.
   */
  fun saveOnDevice() {
    val session = currentPlaybackSession ?: return
    val currentTime = playerNotificationService.getCurrentTimeSeconds()

    if (listeningTimerRunning && currentTime > 0) {
      noteListener()
      session.syncData(MediaProgressSyncData(takeUncountedSeconds(), currentPlaybackDuration, currentTime))
    } else if (unsavedSeekTime > 0) {
      // The time of the seek, not of this save, so newer progress from another device still wins
      session.updatedAt = unsavedSeekTime
    } else {
      return
    }
    if (session.progress.isNaN()) return

    DeviceManager.dbManager.savePlaybackSession(session)
    unsavedSeekTime = 0L
    if (currentIsLocal) saveLocalProgress(session)
    Log.i(tag, "saveOnDevice: Saved $currentDisplayTitle at ${session.currentTime}")
  }

  // Currently unused
  fun syncFromServerProgress(mediaProgress: MediaProgress) {
    currentPlaybackSession?.let {
      it.updatedAt = mediaProgress.lastUpdate
      it.currentTime = mediaProgress.currentTime

      MediaEventManager.syncEvent(
              mediaProgress,
              "Received from server get media progress request while playback session open"
      )
      saveLocalProgress(it)
    }
  }

  fun sync(shouldSyncServer: Boolean, currentTime: Double, cb: (SyncResult?) -> Unit) {
    if (lastSyncTime <= 0) {
      Log.e(tag, "Last sync time is not set $lastSyncTime")
      return cb(null)
    }

    val diffSinceLastSync = SystemClock.elapsedRealtime() - lastSyncTime
    if (diffSinceLastSync < 1000L) {
      return cb(null)
    }

    noteListener()
    val syncData = MediaProgressSyncData(takeUncountedSeconds(), currentPlaybackDuration, currentTime)
    currentPlaybackSession?.syncData(syncData)

    if (currentPlaybackSession?.progress?.isNaN() == true) {
      Log.e(
              tag,
              "Current Playback Session invalid progress ${currentPlaybackSession?.progress} | Current Time: ${currentPlaybackSession?.currentTime} | Duration: ${currentPlaybackSession?.getTotalDuration()}"
      )
      return cb(null)
    }

    val hasNetworkConnection = DeviceManager.checkConnectivity(playerNotificationService)

    // Save playback session to db (server linked sessions only)
    //   Sessions are removed once successfully synced with the server
    val savedAs = currentPlaybackSession?.let { DeviceManager.dbManager.savePlaybackSession(it) } ?: 0L

    if (currentIsLocal) {
      // Save local progress sync
      currentPlaybackSession?.let {
        saveLocalProgress(it)
        lastSyncTime = SystemClock.elapsedRealtime()

        Log.d(
                tag,
                "Sync local device current serverConnectionConfigId=${DeviceManager.serverConnectionConfig?.id}"
        )
        AbsLogger.info("MediaProgressSyncer", "sync: Saved local progress (title: \"$currentDisplayTitle\") (currentTime: $currentTime) (session id: ${it.id})")

        // Local library item is linked to a server library item
        // Send sync to server also if connected to this server and local item belongs to this
        // server
        val isConnectedToSameServer = it.serverConnectionConfigId != null && DeviceManager.serverConnectionConfig?.id == it.serverConnectionConfigId
        if (hasNetworkConnection &&
                        shouldSyncServer &&
                        !it.libraryItemId.isNullOrEmpty() &&
                        isConnectedToSameServer
        ) {
          apiHandler.sendLocalProgressSync(it) { syncSuccess, errorMsg ->
            if (syncSuccess) {
              failedSyncs = 0
              playerNotificationService.alertSyncSuccess()
              DeviceManager.dbManager.removePlaybackSession(it.id, savedAs) // Remove session from db
              AbsLogger.info("MediaProgressSyncer", "sync: Successfully synced local progress (title: \"$currentDisplayTitle\") (currentTime: $currentTime) (session id: ${it.id})")
            } else {
              failedSyncs++
              if (failedSyncs == 2) {
                playerNotificationService.alertSyncFailing() // Show alert in client
                failedSyncs = 0
              }
              AbsLogger.error("MediaProgressSyncer", "sync: Local progress sync failed (count: $failedSyncs) (title: \"$currentDisplayTitle\") (currentTime: $currentTime) (session id: ${it.id}) (${DeviceManager.serverConnectionConfigName})")
            }

            cb(SyncResult(true, syncSuccess, errorMsg))
          }
        } else {
          AbsLogger.info("MediaProgressSyncer", "sync: Not sending local progress to server (title: \"$currentDisplayTitle\") (currentTime: $currentTime) (session id: ${it.id}) (hasNetworkConnection: $hasNetworkConnection) (isConnectedToSameServer: $isConnectedToSameServer)")
          cb(SyncResult(false, null, null))
        }
      }
    } else if (hasNetworkConnection && shouldSyncServer) {
      AbsLogger.info("MediaProgressSyncer", "sync: Sending progress sync to server (title: \"$currentDisplayTitle\") (currentTime: $currentTime) (session id: ${currentSessionId}) (${DeviceManager.serverConnectionConfigName})")

      val run = playbackRun
      val sessionId = currentSessionId
      // The server adds up what it gets
      val sentSeconds = takeUnsentSeconds(sessionId)
      val sentAt = SystemClock.elapsedRealtime()
      apiHandler.sendProgressSync(sessionId, syncData.copy(timeListened = sentSeconds)) { syncSuccess, errorMsg, notReceived ->
        val serverHasAll = confirmSeconds(sessionId, sentSeconds, syncSuccess, notReceived)
        if (syncSuccess) {
          AbsLogger.info("MediaProgressSyncer", "sync: Successfully synced progress (title: \"$currentDisplayTitle\") (currentTime: $currentTime) (session id: $sessionId) (${DeviceManager.serverConnectionConfigName})")

          playerNotificationService.alertSyncSuccess()
          ifStillRun(run) {
            failedSyncs = 0
            // Not the time of the answer: what played since then is not synced. An older answer may come last
            lastSyncTime = maxOf(lastSyncTime, sentAt)
          }
          // Remove session from db, unless the server may lack seconds of an earlier sync
          if (serverHasAll) DeviceManager.dbManager.removePlaybackSession(sessionId, savedAs)
        } else {
          failedSyncs++
          if (failedSyncs == 2) {
            playerNotificationService.alertSyncFailing() // Show alert in client
            failedSyncs = 0
          }
          AbsLogger.error("MediaProgressSyncer", "sync: Progress sync failed (count: $failedSyncs) (title: \"$currentDisplayTitle\") (currentTime: $currentTime) (session id: $sessionId) (${DeviceManager.serverConnectionConfigName})")
        }
        cb(SyncResult(true, syncSuccess, errorMsg))
      }
    } else {
      AbsLogger.info("MediaProgressSyncer", "sync: Not sending progress to server (title: \"$currentDisplayTitle\") (currentTime: $currentTime) (session id: $currentSessionId) (${DeviceManager.serverConnectionConfigName}) (hasNetworkConnection: $hasNetworkConnection)")
      cb(SyncResult(false, null, null))
    }
  }

  private fun saveLocalProgress(playbackSession: PlaybackSession) {
    if (currentLocalMediaProgress == null) {
      val mediaProgress =
              DeviceManager.dbManager.getLocalMediaProgress(playbackSession.localMediaProgressId)
      if (mediaProgress == null) {
        currentLocalMediaProgress = playbackSession.getNewLocalMediaProgress()
      } else {
        currentLocalMediaProgress = mediaProgress
        currentLocalMediaProgress?.updateFromPlaybackSession(playbackSession)
      }
    } else {
      currentLocalMediaProgress?.updateFromPlaybackSession(playbackSession)
    }

    currentLocalMediaProgress?.let {
      if (it.progress.isNaN()) {
        Log.e(tag, "Invalid progress on local media progress")
      } else {
        DeviceManager.dbManager.saveLocalMediaProgress(it)
        playerNotificationService.clientEventEmitter?.onLocalMediaProgressUpdate(it)
        Log.d(
                tag,
                "Saved Local Progress Current Time: ID ${it.id} | ${it.currentTime} | Duration ${it.duration} | Progress ${it.progressPercent}%"
        )
      }
    }
  }

  /**
   * Lets go of the session without a sync, because another one is made ready. Main thread only, like
   * start(). reset() must not do this: it also runs for the answer to a sync, on a network thread.
   */
  fun drop() {
    listeningTimerTask?.cancel()
    listeningTimerTask = null
    listeningTimerRunning = false
    synchronized(this) {
      playbackRun++ // a late answer no longer changes anything
      reset()
    }
  }

  fun reset() {
    // The book may be played on from the service's own session, which is from before it played
    currentPlaybackSession?.let { session ->
      playerNotificationService.currentPlaybackSession?.takeIf { it.id == session.id }?.let {
        it.currentTime = session.currentTime
        it.timeListening = session.timeListening
        it.listenerId = session.listenerId
      }
    }
    unsavedSeekTime = 0L
    currentPlaybackSession = null
    currentLocalMediaProgress = null
    lastSyncTime = 0L
    Log.d(tag, "reset: Set last sync time 0 $lastSyncTime")
    failedSyncs = 0
  }
}
