package com.audiobookshelf.app.managers

import android.content.Context
import android.util.Log
import com.audiobookshelf.app.data.*
import com.audiobookshelf.app.models.DownloadItem
import com.audiobookshelf.app.plugins.AbsLog
import com.audiobookshelf.app.plugins.AbsLogger
import io.paperdb.Paper
import java.io.File

class DbManager {
  val tag = "DbManager"

  companion object {
    private var isDbInitialized = false

    fun initialize(ctx: Context) {
      if (isDbInitialized) return
      Paper.init(ctx)
      isDbInitialized = true
      Log.i("DbManager", "Initialized Paper db")
    }
  }

  fun getDeviceData(): DeviceData {
    return LocalStore.read("device", "data")
            ?: DeviceData(mutableListOf(), null, DeviceSettings.default(), null)
  }
  fun saveDeviceData(deviceData: DeviceData) {
    LocalStore.writeIfPossible("device", "data", deviceData)
  }

  fun getLocalLibraryItems(mediaType: String? = null): MutableList<LocalLibraryItem> {
    val localLibraryItems: MutableList<LocalLibraryItem> = mutableListOf()
    LocalStore.readAll<LocalLibraryItem>("localLibraryItems").forEach { localLibraryItem ->
      if (mediaType.isNullOrEmpty() || mediaType == localLibraryItem.mediaType) {
        localLibraryItems.add(localLibraryItem)
      }
    }
    return localLibraryItems
  }

  fun getLocalLibraryItemsInFolder(folderId: String): List<LocalLibraryItem> {
    val localLibraryItems = getLocalLibraryItems()
    return localLibraryItems.filter { it.folderId == folderId }
  }

  fun getLocalLibraryItemByLId(libraryItemId: String): LocalLibraryItem? {
    return getLocalLibraryItems().find { it.libraryItemId == libraryItemId }
  }

  fun getLocalLibraryItem(localLibraryItemId: String): LocalLibraryItem? {
    return LocalStore.read("localLibraryItems", localLibraryItemId)
  }

  fun getLocalLibraryItemWithEpisode(podcastEpisodeId: String): LibraryItemWithEpisode? {
    var podcastEpisode: PodcastEpisode? = null
    val localLibraryItem =
            getLocalLibraryItems("podcast").find { localLibraryItem ->
              val podcast = localLibraryItem.media as Podcast
              podcastEpisode = podcast.episodes?.find { it.id == podcastEpisodeId }
              podcastEpisode != null
            }
    return if (localLibraryItem != null) {
      LibraryItemWithEpisode(localLibraryItem, podcastEpisode!!)
    } else {
      null
    }
  }

  fun removeLocalLibraryItem(localLibraryItemId: String) {
    LocalStore.delete("localLibraryItems", localLibraryItemId)
  }

  fun saveLocalLibraryItems(localLibraryItems: List<LocalLibraryItem>) {
    localLibraryItems.map { LocalStore.write("localLibraryItems", it.id, it) }
  }

  fun saveLocalLibraryItem(localLibraryItem: LocalLibraryItem) {
    LocalStore.write("localLibraryItems", localLibraryItem.id, localLibraryItem)
  }

  /** For a change to an item that is already saved: the app goes on when it cannot be saved. */
  fun updateLocalLibraryItem(localLibraryItem: LocalLibraryItem) {
    LocalStore.writeIfPossible("localLibraryItems", localLibraryItem.id, localLibraryItem)
  }

  fun saveLocalFolder(localFolder: LocalFolder) {
    LocalStore.write("localFolders", localFolder.id, localFolder)
  }

  fun getLocalFolder(folderId: String): LocalFolder? {
    return LocalStore.read("localFolders", folderId)
  }

  fun getAllLocalFolders(): List<LocalFolder> {
    return LocalStore.readAll("localFolders")
  }

  fun removeLocalFolder(folderId: String) {
    val localLibraryItems = getLocalLibraryItemsInFolder(folderId)
    localLibraryItems.forEach { LocalStore.delete("localLibraryItems", it.id) }
    LocalStore.delete("localFolders", folderId)
  }

  fun saveDownloadItem(downloadItem: DownloadItem) {
    LocalStore.write("downloadItems", downloadItem.id, downloadItem)
  }

  fun removeDownloadItem(downloadItemId: String) {
    LocalStore.delete("downloadItems", downloadItemId)
  }

  fun getDownloadItems(): List<DownloadItem> {
    return LocalStore.readAll("downloadItems")
  }

  @Synchronized
  fun saveLocalMediaProgress(mediaProgress: LocalMediaProgress) {
    LocalStore.writeIfPossible("localMediaProgress", mediaProgress.id, mediaProgress)
  }
  // For books this will just be the localLibraryItemId for podcast episodes this will be
  // "{localLibraryItemId}-{episodeId}"
  fun getLocalMediaProgress(localMediaProgressId: String): LocalMediaProgress? {
    return LocalStore.read("localMediaProgress", localMediaProgressId)
  }
  fun getAllLocalMediaProgress(): List<LocalMediaProgress> {
    return LocalStore.readAll("localMediaProgress")
  }
  @Synchronized
  fun removeLocalMediaProgress(localMediaProgressId: String) {
    LocalStore.delete("localMediaProgress", localMediaProgressId)
  }

  private fun getWaitingMark(mark: LocalMediaProgress): LocalMediaProgress? {
    return getLocalMediaProgress(mark.id)?.takeIf { it.finishedNotSent && it.lastUpdate == mark.lastUpdate }
  }

  /** Whether this finished mark still waits to be sent, and was not changed since it was read. */
  fun isMarkWaiting(mark: LocalMediaProgress) = getWaitingMark(mark) != null

  /** The server has this finished mark now. One that was set since then goes on waiting. */
  @Synchronized
  fun endWaitingOfMark(mark: LocalMediaProgress) {
    val saved = getWaitingMark(mark) ?: return
    saved.finishedNotSent = false
    saveLocalMediaProgress(saved)
  }

  fun removeAllLocalMediaProgress() {
    LocalStore.deleteAll("localMediaProgress")
  }

  /**
   * Whether the storage of an item is there: a card or drive can be out, or not ready yet when the app
   * starts. If the entry of the chosen folder is lost, the item's own folder has to answer for it.
   */
  private fun isStorageThere(lli: LocalLibraryItem): Boolean {
    if (lli.folderId.startsWith("internal-")) return true
    return File(getLocalFolder(lli.folderId)?.absolutePath ?: lli.absolutePath).exists()
  }

  // Make sure all local file ids still exist
  fun cleanLocalLibraryItems() {
    val localLibraryItems = getLocalLibraryItems()

    localLibraryItems.forEach { lli ->
      if (!isStorageThere(lli)) {
        Log.i(tag, "cleanLocalLibraryItems: The storage of library item ${lli.media.metadata.title} is not there - leaving it as it is")
        return@forEach
      }
      var hasUpdates = false

      // Check local files
      lli.localFiles =
              lli.localFiles.filter { localFile ->
                val file = File(localFile.absolutePath)
                if (!file.exists()) {
                  Log.d(
                          tag,
                          "cleanLocalLibraryItems: Local file ${localFile.absolutePath} was removed from library item ${lli.media.metadata.title}"
                  )
                  hasUpdates = true
                }
                file.exists()
              } as
                      MutableList<LocalFile>

      // Check audio tracks and episodes
      if (lli.isPodcast) {
        val podcast = lli.media as Podcast
        podcast.episodes =
                podcast.episodes?.filter { ep ->
                  if (lli.localFiles.find { lf -> lf.id == ep.audioTrack?.localFileId } == null) {
                    Log.d(
                            tag,
                            "cleanLocalLibraryItems: Podcast episode ${ep.title} was removed from library item ${lli.media.metadata.title}"
                    )
                    hasUpdates = true
                  }
                  ep.audioTrack != null &&
                          lli.localFiles.find { lf -> lf.id == ep.audioTrack?.localFileId } != null
                } as
                        MutableList<PodcastEpisode>
      } else {
        val book = lli.media as Book
        book.tracks =
                book.tracks?.filter { track ->
                  if (lli.localFiles.find { lf -> lf.id == track.localFileId } == null) {
                    Log.d(
                            tag,
                            "cleanLocalLibraryItems: Audio track ${track.title} was removed from library item ${lli.media.metadata.title}"
                    )
                    hasUpdates = true
                  }
                  lli.localFiles.find { lf -> lf.id == track.localFileId } != null
                } as
                        MutableList<AudioTrack>
      }

      // Check cover still there
      lli.coverAbsolutePath?.let {
        val coverFile = File(it)

        if (!coverFile.exists()) {
          Log.d(
                  tag,
                  "cleanLocalLibraryItems: Cover $it was removed from library item ${lli.media.metadata.title}"
          )
          lli.coverAbsolutePath = null
          lli.coverContentUrl = null
          hasUpdates = true
        }
      }

      if (lli.serverConnectionConfigId == null) {
        // Local-only item support was removed in app version 0.9.67, remove any remaining local
        // only items beginning in 0.9.80
        Log.d(tag, "cleanLocalLibraryItems: Local only item ${lli.id} - removing from ABS")
        LocalStore.delete("localLibraryItems", lli.id)
      } else if (hasUpdates && isStorageThere(lli)) { // Asked again, it may have gone during the checks
        Log.d(tag, "cleanLocalLibraryItems: Saving local library item ${lli.id}")
        LocalStore.writeIfPossible("localLibraryItems", lli.id, lli)
      }
    }
  }

  // Remove any local media progress where the local media item is not found. If the entry of the item
  // was damaged, its progress is kept for the time when it is downloaded again.
  fun cleanLocalMediaProgress() {
    val localMediaProgress = getAllLocalMediaProgress()
    val localLibraryItems = getLocalLibraryItems()
    localMediaProgress.forEach {
      val matchingLLI = localLibraryItems.find { lli -> lli.id == it.localLibraryItemId }
      if (!it.id.startsWith("local")) {
        // A bug on the server when syncing local media progress was replacing the media progress id
        // causing duplicate progress. Remove them.
        Log.d(
                tag,
                "cleanLocalMediaProgress: Invalid local media progress does not start with 'local' (fixed on server 2.0.24)"
        )
        LocalStore.delete("localMediaProgress", it.id)
      } else if (matchingLLI == null && LocalStore.isPutAside("localLibraryItems", it.localLibraryItemId)) {
        Log.d(tag, "cleanLocalMediaProgress: Local library item of ${it.id} was damaged - keeping")
      } else if (matchingLLI == null) {
        Log.d(
                tag,
                "cleanLocalMediaProgress: No matching local library item for local media progress ${it.id} - removing"
        )
        LocalStore.delete("localMediaProgress", it.id)
      } else if (matchingLLI.isPodcast) {
        if (it.localEpisodeId.isNullOrEmpty()) {
          Log.d(tag, "cleanLocalMediaProgress: Podcast media progress has no episode id - removing")
          LocalStore.delete("localMediaProgress", it.id)
        } else {
          val podcast = matchingLLI.media as Podcast
          val matchingLEp = podcast.episodes?.find { ep -> ep.id == it.localEpisodeId }
          if (matchingLEp == null && !LocalStore.isPutAside("localLibraryItems", it.localLibraryItemId)) {
            Log.d(
                    tag,
                    "cleanLocalMediaProgress: Podcast media progress for episode ${it.localEpisodeId} not found - removing"
            )
            LocalStore.delete("localMediaProgress", it.id)
          }
        }
      }
    }
  }

  fun saveMediaItemHistory(mediaItemHistory: MediaItemHistory) {
    LocalStore.writeIfPossible("mediaItemHistory", mediaItemHistory.id, mediaItemHistory)
  }
  fun getMediaItemHistory(id: String): MediaItemHistory? {
    return LocalStore.read("mediaItemHistory", id)
  }

  // Every save of a playback session gets the next number. A session saved by an earlier run of the
  // app has none.
  @get:Synchronized
  var lastPlaybackSessionSave: Long = 0
    private set
  private val playbackSessionSaves = mutableMapOf<String, Long>() // session id to its last save

  /** Returns the number of this save, for [removePlaybackSession]. */
  @Synchronized
  fun savePlaybackSession(playbackSession: PlaybackSession): Long {
    LocalStore.writeIfPossible("playbackSession", playbackSession.id, playbackSession)
    lastPlaybackSessionSave++
    playbackSessionSaves[playbackSession.id] = lastPlaybackSessionSave
    return lastPlaybackSessionSave
  }

  /**
   * Removes a session that the server has now, as it was at the save [savedAs]. If it was saved
   * again since then, it stays: the server does not have the newer position yet.
   */
  @Synchronized
  fun removePlaybackSession(playbackSessionId: String, savedAs: Long) {
    if ((playbackSessionSaves[playbackSessionId] ?: 0L) > savedAs) return
    LocalStore.delete("playbackSession", playbackSessionId)
    playbackSessionSaves.remove(playbackSessionId)
  }
  fun getPlaybackSessions(): List<PlaybackSession> {
    return LocalStore.readAll("playbackSession")
  }

  fun saveLog(log:AbsLog) {
    LocalStore.writeIfPossible("log", log.id, log)
  }
  fun getAllLogs() : List<AbsLog> {
    return LocalStore.readAll<AbsLog>("log").sortedBy { it.timestamp }
  }
  fun removeAllLogs() {
    LocalStore.deleteAll("log")
  }
  fun cleanLogs() {
    val numberOfHoursToKeep = 48
    val keepLogCutoff = System.currentTimeMillis() - (3600000 * numberOfHoursToKeep)
    val allLogs = getAllLogs()
    var logsRemoved = 0
    allLogs.forEach {
      if (it.timestamp < keepLogCutoff) {
        LocalStore.delete("log", it.id)
        logsRemoved++
      }
    }
    if (logsRemoved > 0) {
      AbsLogger.info("DbManager", "cleanLogs: Removed $logsRemoved logs older than $numberOfHoursToKeep hours")
    }
  }
}
