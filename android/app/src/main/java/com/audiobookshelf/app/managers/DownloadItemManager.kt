package com.audiobookshelf.app.managers

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.util.Log
import androidx.documentfile.provider.DocumentFile
import com.anggrayudi.storage.callback.FileCallback
import com.anggrayudi.storage.file.CreateMode
import com.anggrayudi.storage.file.DocumentFileCompat
import com.anggrayudi.storage.file.MimeType
import com.anggrayudi.storage.file.child
import com.anggrayudi.storage.file.id
import com.anggrayudi.storage.file.makeFolder
import com.anggrayudi.storage.file.moveFileTo
import com.anggrayudi.storage.media.FileDescription
import com.audiobookshelf.app.MainActivity
import com.audiobookshelf.app.data.ServerConnectionConfig
import com.audiobookshelf.app.device.DeviceManager
import com.audiobookshelf.app.device.FolderScanner
import com.audiobookshelf.app.models.DownloadItem
import com.audiobookshelf.app.models.DownloadItemPart
import com.audiobookshelf.app.server.ApiHandler
import com.fasterxml.jackson.core.json.JsonReadFeature
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.getcapacitor.JSObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.GlobalScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.job
import kotlinx.coroutines.launch

/** Manages download items and their parts. */
class DownloadItemManager(
        var downloadManager: DownloadManager,
        private var folderScanner: FolderScanner,
        private val context: Context
) {
  val tag = "DownloadItemManager"
  private val maxSimultaneousDownloads = 3
  private var jacksonMapper =
          jacksonObjectMapper()
                  .enable(JsonReadFeature.ALLOW_UNESCAPED_CONTROL_CHARS.mappedFeature())

  enum class DownloadCheckStatus {
    InProgress,
    Successful,
    Failed
  }

  // Several threads use the queue, the current parts and isDownloading, so only touch them while
  // holding this lock. File work, scans and callbacks stay outside it.
  private val lock = Any()
  private val downloadItemQueue: MutableList<DownloadItem> =
          mutableListOf() // All pending and downloading items
  private val currentDownloadItemParts: MutableList<DownloadItemPart> =
          mutableListOf() // Item parts currently being downloaded
  private var isDownloading: Boolean = false // True while the watcher runs
  // Downloads the user asked for, until the server has sent the item. Each with the job that ends it
  // if no answer comes at all.
  private val requests = mutableMapOf<String, Job>()
  private val isIdle
    get() = downloadItemQueue.isEmpty() && requests.isEmpty()
  private val renewingLogins = mutableSetOf<String>() // Servers whose login is being renewed
  private val refusedLogins = mutableMapOf<String, String>() // Server to the login it does not renew

  private val apiHandler by lazy { ApiHandler(context) }

  /** Set by the activity in use, null while there is none. */
  @Volatile var clientEventEmitter: DownloadEventEmitter? = null

  interface DownloadEventEmitter {
    fun onDownloadItem(downloadItem: DownloadItem)
    fun onDownloadItemPartUpdate(downloadItemPart: DownloadItemPart)
    fun onDownloadItemComplete(jsobj: JSObject)
  }

  interface InternalProgressCallback {
    fun onProgress(totalBytesWritten: Long, progress: Long)
    fun onComplete(failed: Boolean)
    /** The server refused the login. Called instead of onComplete. */
    fun onAuthError()
  }

  companion object {
    private const val REQUEST_LIMIT_MS = 120_000L
    private const val LOGIN_WAIT_MS = 10_000L

    // One for the whole process, because a download can outlive the activity that started it. It
    // holds the application context only, never an activity.
    private var instance: DownloadItemManager? = null

    @Synchronized
    fun getInstance(context: Context): DownloadItemManager {
      instance?.let { return it }
      val appContext = context.applicationContext
      val downloadManager = appContext.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
      return DownloadItemManager(downloadManager, FolderScanner(appContext), appContext).also { instance = it }
    }

    /** True while any item is requested, queued, downloading, moving or being scanned. */
    val hasPendingDownloads
      get() = instance?.let { synchronized(it.lock) { !it.isIdle } } ?: false
  }

  /**
   * Counts a download from the moment the user asks for it, so that the app does not close before
   * the server has sent the item. [endRequest] must follow, with the returned request. Null if it is
   * already requested or queued.
   */
  fun startRequest(downloadItemId: String): Job? {
    val request =
            synchronized(lock) {
              if (downloadItemId in requests || downloadItemQueue.any { it.id == downloadItemId }) {
                return null
              }
              GlobalScope.launch(Dispatchers.IO) {
                        delay(REQUEST_LIMIT_MS)
                        endRequest(downloadItemId, coroutineContext.job)
                      }
                      .also { requests[downloadItemId] = it }
            }
    DownloadService.update(context)
    return request
  }

  /** False once the request has ended, also when a later one for the same item runs. */
  fun isRequested(downloadItemId: String, request: Job): Boolean =
          synchronized(lock) { requests[downloadItemId] === request }

  /**
   * The request was answered or has failed. From here on only an item in the queue counts. A request
   * that has already ended does not end a later one for the same item.
   */
  fun endRequest(downloadItemId: String, request: Job) {
    val wasLast =
            synchronized(lock) {
              if (requests[downloadItemId] !== request) return
              requests.remove(downloadItemId)
              request.cancel()
              isIdle
            }
    if (wasLast) {
      DownloadService.update(context)
      GlobalScope.launch(Dispatchers.Main) { MainActivity.onDownloadsFinished(context) }
    }
  }

  /** Runs a step that may fail without ending the download. */
  private inline fun attempt(step: String, action: () -> Unit) {
    try {
      action()
    } catch (e: Exception) {
      Log.e(tag, "$step failed", e)
    }
  }

  /** Runs a step of one part. If it throws, that part fails and the others go on. */
  private inline fun orFailPart(downloadItemPart: DownloadItemPart, step: () -> Unit) {
    try {
      step()
    } catch (e: Exception) {
      Log.e(tag, "Download of ${downloadItemPart.filename} failed", e)
      if (!downloadItemPart.isInternalStorage) {
        attempt("Canceling the download") {
          downloadItemPart.downloadId?.let { downloadManager.remove(it) }
        }
      }
      finishPart(downloadItemPart, true)
    }
  }

  /** Adds a download item to the queue and starts processing the queue. */
  fun addDownloadItem(downloadItem: DownloadItem) {
    attempt("Saving the download item") { DeviceManager.dbManager.saveDownloadItem(downloadItem) }
    Log.i(tag, "Add download item ${downloadItem.media.metadata.title}")

    val isWatching =
            synchronized(lock) {
              if (downloadItemQueue.any { it.id == downloadItem.id }) return // Asked for twice
              downloadItemQueue.add(downloadItem)
              isDownloading.also { isDownloading = true }
            }
    attempt("Sending the event") { clientEventEmitter?.onDownloadItem(downloadItem) }
    if (!isWatching) startWatchingDownloads()
  }

  /**
   * Starts the next parts, on the watcher only. When nothing is left it ends the watch and returns
   * false; an item added after that starts a new one.
   */
  private fun checkUpdateDownloadQueue(): Boolean {
    val nextDownloadItemParts = mutableListOf<DownloadItemPart>()
    synchronized(lock) {
      for (downloadItem in downloadItemQueue) {
        val numPartsToGet = maxSimultaneousDownloads - currentDownloadItemParts.size
        val itemParts = downloadItem.getNextDownloadItemParts(numPartsToGet)
        nextDownloadItemParts.addAll(itemParts)
        currentDownloadItemParts.addAll(itemParts)

        if (currentDownloadItemParts.size >= maxSimultaneousDownloads) {
          break
        }
      }
      isDownloading = currentDownloadItemParts.isNotEmpty()
      if (!isDownloading) return false
    }

    processDownloadItemParts(nextDownloadItemParts)
    return true
  }

  /** Processes the download item parts. */
  private fun processDownloadItemParts(nextDownloadItemParts: List<DownloadItemPart>) {
    nextDownloadItemParts.forEach {
      orFailPart(it) { startDownload(it) }
    }
  }

  private fun startDownload(downloadItemPart: DownloadItemPart) {
    if (downloadItemPart.isInternalStorage) {
      startInternalDownload(downloadItemPart)
    } else {
      startExternalDownload(downloadItemPart)
    }
  }

  /** The login saved for the server of a part, whichever server the app is connected to. */
  private fun getServerConfig(downloadItemPart: DownloadItemPart): ServerConnectionConfig {
    val downloadItem =
            synchronized(lock) {
              downloadItemQueue.first { it.id == downloadItemPart.downloadItemId }
            }
    return DeviceManager.getServerConnectionConfig(downloadItem.serverConnectionConfigId)
            ?.takeIf { it.address == downloadItem.serverAddress }
            ?: throw IOException("No saved login for the server of this download")
  }

  /**
   * The address of a part with the login of its server. Made when the part starts, because a login
   * lasts an hour and is then replaced.
   */
  private fun getServerUrl(downloadItemPart: DownloadItemPart): String {
    val serverConfig = getServerConfig(downloadItemPart)
    downloadItemPart.usedToken = serverConfig.token
    return downloadItemPart.getServerUrl(serverConfig)
  }

  /**
   * A part whose login the server refused starts again once, as soon as a newer login is saved.
   * Until then it stays a current part, so the watcher comes back to it.
   */
  private fun handleRefusedPart(downloadItemPart: DownloadItemPart) {
    if (!downloadItemPart.canStartAgain) {
      Log.e(tag, "Download of ${downloadItemPart.filename} failed, the server refuses the login")
      return finishPart(downloadItemPart, true)
    }

    val serverConfig = getServerConfig(downloadItemPart)
    if (serverConfig.token == downloadItemPart.usedToken) return renewLogin(serverConfig, downloadItemPart)

    Log.i(tag, "Starting ${downloadItemPart.filename} again with a newer login")
    downloadItemPart.canStartAgain = false
    downloadItemPart.isRefused = false
    if (!downloadItemPart.isInternalStorage) {
      attempt("Removing the refused download") {
        downloadItemPart.downloadId?.let { downloadManager.remove(it) }
      }
    }
    startDownload(downloadItemPart)
  }

  /** Renews the login of a server once for all parts that wait for it. */
  private fun renewLogin(serverConfig: ServerConnectionConfig, downloadItemPart: DownloadItemPart) {
    val serverConnectionConfigId = serverConfig.id
    synchronized(lock) {
      // A renewal that ended just now has already decided about this part
      if (!downloadItemPart.canStartAgain || serverConfig.token != downloadItemPart.usedToken) return
      if (refusedLogins[serverConnectionConfigId] == serverConfig.token) {
        downloadItemPart.canStartAgain = false
        return
      }
      if (!renewingLogins.add(serverConnectionConfigId)) return // Wait for the one that runs
    }
    try {
      val usedToken = downloadItemPart.usedToken
      // If the login is really over, the next request of the page signs out, not a download
      apiHandler.refreshAuthTokens(serverConnectionConfigId, signOutIfRefused = false) { result ->
        val isOldLogin = result is ApiHandler.RefreshResult.Success && result.accessToken == usedToken
        if (result is ApiHandler.RefreshResult.Rejected || isOldLogin) {
          // The page may have renewed the login at the same moment. A server can take a refresh token
          // only once, so it refuses this one, and the page is about to save the new login. It saves
          // the refresh token first. If only that is there yet, the result is the old login.
          GlobalScope.launch(Dispatchers.IO) {
            delay(LOGIN_WAIT_MS)
            endRenewal(serverConnectionConfigId, true)
          }
        } else {
          endRenewal(serverConnectionConfigId, false)
        }
      }
    } catch (e: Exception) {
      synchronized(lock) { renewingLogins.remove(serverConnectionConfigId) }
      throw e
    }
  }

  /** Without a newer login by now, the parts that were refused with the saved one fail. */
  private fun endRenewal(serverConnectionConfigId: String, isRefused: Boolean) {
    synchronized(lock) {
      renewingLogins.remove(serverConnectionConfigId)
      val token = DeviceManager.getServerConnectionConfig(serverConnectionConfigId)?.token ?: return
      val refusedParts = currentDownloadItemParts.filter { it.isRefused && it.usedToken == token }
      refusedParts.forEach { it.canStartAgain = false }
      // Later parts with this login then fail at once
      if (isRefused && refusedParts.isNotEmpty()) refusedLogins[serverConnectionConfigId] = token
    }
  }

  /** Starts an internal download. */
  private fun startInternalDownload(downloadItemPart: DownloadItemPart) {
    val serverUrl = getServerUrl(downloadItemPart)
    // Only a complete file gets to the final destination, where it replaces an earlier copy
    val file = File(downloadItemPart.destinationUri.path!!)
    val finalFile = File(downloadItemPart.finalDestinationPath)
    file.parentFile?.mkdirs()
    finalFile.parentFile?.mkdirs()

    val fileOutputStream = FileOutputStream(file)
    val internalProgressCallback =
            object : InternalProgressCallback {
              override fun onProgress(totalBytesWritten: Long, progress: Long) {
                downloadItemPart.bytesDownloaded = totalBytesWritten
                downloadItemPart.progress = progress
              }

              override fun onComplete(failed: Boolean) {
                val saved = !failed && file.renameTo(finalFile)
                if (!saved) file.delete()
                synchronized(lock) {
                  downloadItemPart.failed = !saved
                  downloadItemPart.completed = true
                }
              }

              override fun onAuthError() {
                file.delete()
                synchronized(lock) { downloadItemPart.isRefused = true }
              }
            }

    Log.d(
            tag,
            "Start internal download to destination path ${downloadItemPart.finalDestinationPath} from ${serverUrl.substringBefore("?")}"
    )
    downloadItemPart.downloadId = 1
    InternalDownloadManager(fileOutputStream, internalProgressCallback)
            .download(serverUrl)
  }

  /** Starts an external download. */
  private fun startExternalDownload(downloadItemPart: DownloadItemPart) {
    val file = File(downloadItemPart.destinationUri.path!!)
    file.parentFile?.mkdirs()
    file.delete() // Left over from an earlier download
    val dlRequest = downloadItemPart.getDownloadRequest(getServerUrl(downloadItemPart))
    val downloadId = downloadManager.enqueue(dlRequest)
    downloadItemPart.downloadId = downloadId
    Log.d(tag, "checkUpdateDownloadQueue: Starting download item part, downloadId=$downloadId")
  }

  /** Starts watching the downloads. Only for the caller that set isDownloading. */
  private fun startWatchingDownloads() {
    GlobalScope.launch(Dispatchers.IO) {
      Log.d(tag, "Starting watching downloads")

      while (checkUpdateDownloadQueue()) {
        val itemParts = synchronized(lock) { currentDownloadItemParts.filter { !it.isMoving } }
        for (downloadItemPart in itemParts) {
          orFailPart(downloadItemPart) {
            if (downloadItemPart.isRefused) {
              handleRefusedPart(downloadItemPart)
            } else if (downloadItemPart.isInternalStorage) {
              handleInternalDownloadPart(downloadItemPart)
            } else {
              handleExternalDownloadPart(downloadItemPart)
            }
          }
        }

        delay(500)
      }

      Log.d(tag, "Finished watching downloads")
    }
  }

  /** Handles an internal download part. */
  private fun handleInternalDownloadPart(downloadItemPart: DownloadItemPart) {
    attempt("Sending the event") { clientEventEmitter?.onDownloadItemPartUpdate(downloadItemPart) }

    if (downloadItemPart.completed) finishPart(downloadItemPart)
  }

  /** Handles an external download part. */
  private fun handleExternalDownloadPart(downloadItemPart: DownloadItemPart) {
    val downloadCheckStatus = checkDownloadItemPart(downloadItemPart)
    attempt("Sending the event") { clientEventEmitter?.onDownloadItemPartUpdate(downloadItemPart) }

    // Will move to final destination, remove current item parts, and check if download item is
    // finished
    handleDownloadItemPartCheck(downloadCheckStatus, downloadItemPart)
  }

  /** Checks the status of a download item part. */
  private fun checkDownloadItemPart(downloadItemPart: DownloadItemPart): DownloadCheckStatus {
    val downloadId = downloadItemPart.downloadId ?: return DownloadCheckStatus.Failed

    val query = DownloadManager.Query().setFilterById(downloadId)
    val cursor = downloadManager.query(query) ?: throw IOException("No answer from dlmanager")
    cursor.use {
      if (it.moveToFirst()) {
        val bytesColumnIndex = it.getColumnIndex(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)
        val statusColumnIndex = it.getColumnIndex(DownloadManager.COLUMN_STATUS)
        val bytesDownloadedColumnIndex =
                it.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)

        val totalBytes = if (bytesColumnIndex >= 0) it.getInt(bytesColumnIndex) else 0
        val downloadStatus = if (statusColumnIndex >= 0) it.getInt(statusColumnIndex) else 0
        val bytesDownloadedSoFar =
                if (bytesDownloadedColumnIndex >= 0) it.getLong(bytesDownloadedColumnIndex) else 0
        Log.d(
                tag,
                "checkDownloads Download ${downloadItemPart.filename} bytes $totalBytes | bytes dled $bytesDownloadedSoFar | downloadStatus $downloadStatus"
        )

        // The sign-in page of a hotel network also counts as a successful download
        val typeColumnIndex = it.getColumnIndex(DownloadManager.COLUMN_MEDIA_TYPE)
        val mediaType = if (typeColumnIndex >= 0) it.getString(typeColumnIndex).orEmpty() else ""
        val isPage =
                mediaType.startsWith("text/html", ignoreCase = true) &&
                        File(downloadItemPart.filename).extension.lowercase() !in listOf("htm", "html")
        if (downloadStatus == DownloadManager.STATUS_SUCCESSFUL && isPage) {
          Log.e(tag, "Got a web page instead of ${downloadItemPart.filename}")
          downloadItemPart.completed = true
          downloadItemPart.failed = true
          return DownloadCheckStatus.Failed
        }

        return when (downloadStatus) {
          DownloadManager.STATUS_SUCCESSFUL -> {
            Log.d(tag, "checkDownloads Download ${downloadItemPart.filename} Successful")
            downloadItemPart.completed = true
            downloadItemPart.progress = 1
            downloadItemPart.bytesDownloaded = bytesDownloadedSoFar

            DownloadCheckStatus.Successful
          }
          DownloadManager.STATUS_FAILED -> {
            val reasonColumnIndex = it.getColumnIndex(DownloadManager.COLUMN_REASON)
            val reason = if (reasonColumnIndex >= 0) it.getInt(reasonColumnIndex) else 0
            Log.d(tag, "checkDownloads Download ${downloadItemPart.filename} Failed, reason $reason")
            if (reason == 401) { // The HTTP status: the server refused the login
              downloadItemPart.isRefused = true
              return DownloadCheckStatus.InProgress
            }
            downloadItemPart.completed = true
            downloadItemPart.failed = true

            DownloadCheckStatus.Failed
          }
          else -> {
            val percentProgress =
                    if (totalBytes > 0) ((bytesDownloadedSoFar * 100L) / totalBytes) else 0
            Log.d(
                    tag,
                    "checkDownloads Download ${downloadItemPart.filename} Progress = $percentProgress%"
            )
            downloadItemPart.progress = percentProgress
            downloadItemPart.bytesDownloaded = bytesDownloadedSoFar

            DownloadCheckStatus.InProgress
          }
        }
      } else {
        Log.d(tag, "Download ${downloadItemPart.filename} not found in dlmanager")
        downloadItemPart.completed = true
        downloadItemPart.failed = true
        return DownloadCheckStatus.Failed
      }
    }
  }

  /** Handles the result of a download item part check. */
  private fun handleDownloadItemPartCheck(
          downloadCheckStatus: DownloadCheckStatus,
          downloadItemPart: DownloadItemPart
  ) {
    if (downloadCheckStatus == DownloadCheckStatus.Successful) {
      moveDownloadedFile(downloadItemPart)
    } else if (downloadCheckStatus != DownloadCheckStatus.InProgress) {
      finishPart(downloadItemPart, true)
    }
  }

  /** Moves the downloaded file to its final destination. */
  private fun moveDownloadedFile(downloadItemPart: DownloadItemPart) {
    val file = DocumentFileCompat.fromUri(context, downloadItemPart.destinationUri)
    Log.d(tag, "DOWNLOAD: DESTINATION URI ${downloadItemPart.destinationUri}")

    val localFolderFile =
            DocumentFileCompat.fromUri(context, Uri.parse(downloadItemPart.localFolderUrl))
    if (localFolderFile == null || file == null) {
      // Failed
      Log.e(tag, "Cannot move ${downloadItemPart.filename}: folder found=${localFolderFile != null}, downloaded file found=${file != null}")
      finishPart(downloadItemPart, true)
      return
    }

    val itemFolder = getItemFolder(localFolderFile, downloadItemPart.finalDestinationSubfolder)
    if (itemFolder == null) {
      Log.e(tag, "Cannot move ${downloadItemPart.filename}: its folder cannot be made")
      attempt("Deleting the downloaded file") { file.delete() }
      finishPart(downloadItemPart, true)
      return
    }

    // Android can hide an earlier copy from File while the access to the chosen folder still reaches it
    val replacer =
            FileReplacer(
                    downloadItemPart.filename,
                    find = { name -> itemFolder.child(context, name) },
                    create = { name -> itemFolder.createFile(MimeType.BINARY_FILE, name) }
            )

    val fcb =
            object : FileCallback() {
              override fun onPrepare() {
                Log.d(tag, "DOWNLOAD: PREPARING MOVE FILE")
              }

              override fun onFailed(errorCode: ErrorCode) {
                Log.e(tag, "DOWNLOAD: FAILED TO MOVE FILE $errorCode")
                attempt("Deleting the downloaded file") { file.delete() }
                attempt("Deleting the incomplete file") { replacer.discard() }
                finishPart(downloadItemPart, true)
              }

              override fun onCompleted(result: Any) {
                Log.d(tag, "DOWNLOAD: FILE MOVE COMPLETED")
                attempt("Naming the moved file") {
                  downloadItemPart.moved = replacer.replaceWith(result as DocumentFile)
                }
                if (!downloadItemPart.moved) Log.e(tag, "DOWNLOAD: ${downloadItemPart.filename} could not get its name")
                finishPart(downloadItemPart, !downloadItemPart.moved)
              }
            }

    synchronized(lock) { downloadItemPart.isMoving = true }
    replacer.prepare()
    // Without a type, the library leaves a name without an ending as it is. With BINARY_FILE it adds ".bin".
    val fileDescription =
            FileDescription(
                    replacer.partName,
                    "",
                    null
            )
    file.moveFileTo(context, itemFolder, fileDescription, fcb)
  }

  /**
   * Finds or makes the folder of an item. An SD card drops a dot at the end of a folder's name. The library compares
   * names, so it would not find that folder again and make another one for each file. So the storage is asked too.
   */
  private fun getItemFolder(chosenFolder: DocumentFile, subfolder: String): DocumentFile? =
          subfolder.split('/').filter { it.isNotBlank() }.fold(chosenFolder) { folder, name ->
            folder.child(context, name)
                    ?: findByPath(folder, name)
                    ?: folder.makeFolder(context, name, CreateMode.REUSE)
                    ?: return null
          }

  private fun findByPath(folder: DocumentFile, name: String): DocumentFile? {
    if (!DocumentsContract.isTreeUri(folder.uri)) return null
    val uri = DocumentsContract.buildDocumentUriUsingTree(folder.uri, "${folder.id}/$name")
    return DocumentFile.fromTreeUri(context, uri)?.takeIf { it.isDirectory }
  }

  /**
   * Takes a part that is done or failed off the current parts. The last part of an item to come off
   * finishes the item, so that happens once, however its parts end.
   */
  private fun finishPart(downloadItemPart: DownloadItemPart, failed: Boolean = false) {
    val downloadItem =
            synchronized(lock) {
              if (!currentDownloadItemParts.remove(downloadItemPart)) return // Already finished
              if (failed) downloadItemPart.failed = true
              downloadItemPart.completed = true
              downloadItemPart.isMoving = false

              downloadItemQueue.find { it.id == downloadItemPart.downloadItemId }?.takeIf { item ->
                item.isDownloadFinished &&
                        currentDownloadItemParts.none { it.downloadItemId == item.id }
              }
            }
    downloadItem?.let { finishDownloadItem(it) }
  }

  /** Scans a finished download item and takes it off the queue, whether or not the scan works. */
  private fun finishDownloadItem(downloadItem: DownloadItem) {
    Log.i(tag, "Download Item finished ${downloadItem.media.metadata.title}")

    GlobalScope.launch(Dispatchers.IO) {
      val jsobj =
              JSObject().apply {
                put("libraryItemId", downloadItem.id)
                put("localFolderId", downloadItem.localFolder.id)
              }

      attempt("Scan of ${downloadItem.itemTitle}") {
        folderScanner.scanDownloadItem(downloadItem) { downloadItemScanResult ->
          Log.d(
                  tag,
                  "Item download complete ${downloadItem.itemTitle} | local library item id: ${downloadItemScanResult?.localLibraryItem?.id}"
          )

          downloadItemScanResult?.localLibraryItem?.let { localLibraryItem ->
            jsobj.put(
                    "localLibraryItem",
                    JSObject(jacksonMapper.writeValueAsString(localLibraryItem))
            )
          }
          downloadItemScanResult?.localMediaProgress?.let { localMediaProgress ->
            jsobj.put(
                    "localMediaProgress",
                    JSObject(jacksonMapper.writeValueAsString(localMediaProgress))
            )
          }
        }
      }

      attempt("Removing the temp folder") {
        // What is still there belongs to a part that failed. Only an empty folder can be deleted.
        val tempFiles = downloadItem.downloadItemParts.map { File(it.destinationUri.path!!) }
        tempFiles.forEach { it.delete() }
        tempFiles.map { it.parentFile }.distinct().forEach { it?.delete() }
      }

      launch(Dispatchers.Main) {
        attempt("Sending the event") { clientEventEmitter?.onDownloadItemComplete(jsobj) }
        attempt("Removing the download item") {
          DeviceManager.dbManager.removeDownloadItem(downloadItem.id)
        }
        val wasLast =
                synchronized(lock) {
                  downloadItemQueue.remove(downloadItem) && isIdle
                }
        if (wasLast) {
          DownloadService.update(context)
          MainActivity.onDownloadsFinished(context)
        }
      }
    }
  }
}
