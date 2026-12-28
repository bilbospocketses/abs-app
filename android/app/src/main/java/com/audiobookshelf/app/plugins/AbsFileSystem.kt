package com.audiobookshelf.app.plugins

import android.app.AlertDialog
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.documentfile.provider.DocumentFile
import com.anggrayudi.storage.SimpleStorage
import com.anggrayudi.storage.callback.FolderPickerCallback
import com.anggrayudi.storage.callback.StorageAccessCallback
import com.anggrayudi.storage.file.*
import com.audiobookshelf.app.MainActivity
import com.audiobookshelf.app.data.LocalFolder
import com.audiobookshelf.app.data.LocalLibraryItem
import com.audiobookshelf.app.device.DeviceManager
import com.fasterxml.jackson.core.json.JsonReadFeature
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.getcapacitor.*
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.io.IOException

@CapacitorPlugin(name = "AbsFileSystem")
class AbsFileSystem : Plugin() {
  private val TAG = "AbsFileSystem"
  private val tag = "AbsFileSystem"
  private var jacksonMapper = jacksonObjectMapper().enable(JsonReadFeature.ALLOW_UNESCAPED_CONTROL_CHARS.mappedFeature())

  lateinit var mainActivity: MainActivity

  override fun load() {
    mainActivity = (activity as MainActivity)

    mainActivity.storage.storageAccessCallback = object : StorageAccessCallback {
      override fun onRootPathNotSelected(
        requestCode: Int,
        rootPath: String,
        uri: Uri,
        selectedStorageType: StorageType,
        expectedStorageType: StorageType
      ) {
        Log.d(TAG, "STORAGE ACCESS CALLBACK")
      }

      override fun onCanceledByUser(requestCode: Int) {
        Log.d(TAG, "STORAGE ACCESS CALLBACK")
      }

      override fun onExpectedStorageNotSelected(requestCode: Int, selectedFolder: DocumentFile, selectedStorageType: StorageType, expectedBasePath: String, expectedStorageType: StorageType) {
        Log.d(TAG, "STORAGE ACCESS CALLBACK")
      }

      override fun onStoragePermissionDenied(requestCode: Int) {
        Log.d(TAG, "STORAGE ACCESS CALLBACK")
      }

      override fun onRootPathPermissionGranted(requestCode: Int, root: DocumentFile) {
        Log.d(TAG, "STORAGE ACCESS CALLBACK")
      }
    }
  }

  @PluginMethod
  fun selectFolder(call: PluginCall) {
    val mediaType = call.data.getString("mediaType", "book").toString()
    val REQUEST_CODE_SELECT_FOLDER = 6
    val REQUEST_CODE_SDCARD_ACCESS = 7

    mainActivity.storage.folderPickerCallback = object : FolderPickerCallback {
      override fun onFolderSelected(requestCode: Int, folder: DocumentFile) {
        Log.d(TAG, "ON FOLDER SELECTED ${folder.uri} ${folder.name}")
        val absolutePath = folder.getAbsolutePath(activity)
        val storageType = folder.getStorageType(activity)
        val simplePath = folder.getSimplePath(activity)
        val basePath = folder.getBasePath(activity)
        val folderId = android.util.Base64.encodeToString(folder.id.toByteArray(), android.util.Base64.DEFAULT)

        val localFolder = LocalFolder(folderId, folder.name ?: "", folder.uri.toString(),basePath,absolutePath, simplePath, storageType.toString(), mediaType)

        try {
          DeviceManager.dbManager.saveLocalFolder(localFolder)
        } catch (e: Exception) {
          Log.e(TAG, "Folder ${folder.name} could not be saved", e)
          return call.resolve(JSObject().put("error", "Folder could not be saved"))
        }
        call.resolve(JSObject(jacksonMapper.writeValueAsString(localFolder)))
      }

      override fun onStorageAccessDenied(
        requestCode: Int,
        folder: DocumentFile?,
        storageType: StorageType,
        storageId: String
      ) {
        Log.e(tag, "Storage Access Denied ${folder?.getAbsolutePath(mainActivity)}")

        val jsobj = JSObject()
        if (requestCode == REQUEST_CODE_SELECT_FOLDER) {

          val builder: AlertDialog.Builder = AlertDialog.Builder(mainActivity)
          builder.setMessage(
            "You have no write access to this storage, thus selecting this folder is useless." +
              "\nWould you like to grant access to this folder?")
          builder.setNegativeButton("Dont Allow") { _, _ ->
            run {
              jsobj.put("error", "User Canceled, Access Denied")
              call.resolve(jsobj)
            }
          }
          builder.setPositiveButton("Allow.") { _, _ -> mainActivity.storageHelper.requestStorageAccess(REQUEST_CODE_SDCARD_ACCESS, initialPath = FileFullPath(mainActivity, storageId, "")) }
          builder.show()
        } else {
          Log.d(TAG, "STORAGE ACCESS DENIED $requestCode")
          jsobj.put("error", "Access Denied")
          call.resolve(jsobj)
        }
      }


      override fun onStoragePermissionDenied(requestCode: Int) {
        Log.d(TAG, "STORAGE PERMISSION DENIED $requestCode")
        val jsobj = JSObject()
        jsobj.put("error", "Permission Denied")
        call.resolve(jsobj)
      }

    }

    mainActivity.storage.openFolderPicker(REQUEST_CODE_SELECT_FOLDER)
  }

  @RequiresApi(Build.VERSION_CODES.R)
  @PluginMethod
  fun requestStoragePermission(call: PluginCall) {
    Log.d(TAG, "Request Storage Permissions")
    mainActivity.storageHelper.requestStorageAccess()
    call.resolve()
  }

  @PluginMethod
  fun checkStoragePermission(call: PluginCall) {
    val res: Boolean
    if (Build.VERSION.SDK_INT <= android.os.Build.VERSION_CODES.P) {
      res = SimpleStorage.hasStoragePermission(context)
      Log.d(TAG, "checkStoragePermission: Check Storage Access $res")
    } else {
      Log.d(TAG, "checkStoragePermission: Has permission on Android 10 or up")
      res = true
    }

    val jsobj = JSObject()
    jsobj.put("value", res)
    call.resolve(jsobj)
  }

  @PluginMethod
  fun checkFolderPermissions(call: PluginCall) {
    val folderUrl = call.data.getString("folderUrl", "").toString()
    Log.d(TAG, "Check Folder Permissions for $folderUrl")

    val hasAccess = SimpleStorage.hasStorageAccess(context,folderUrl,true)

    val jsobj = JSObject()
    jsobj.put("value", hasAccess)
    call.resolve(jsobj)
  }

  @PluginMethod
  fun getSDKVersion(call: PluginCall) {
    val jsObject = JSObject()
    jsObject.put("version", Build.VERSION.SDK_INT)
    call.resolve(jsObject)
  }

  @PluginMethod
  fun removeFolder(call: PluginCall) {
    val folderId = call.data.getString("folderId", "").toString()
    DeviceManager.dbManager.removeLocalFolder(folderId)
    call.resolve()
  }

  @PluginMethod
  fun removeLocalLibraryItem(call: PluginCall) {
    val localLibraryItemId = call.data.getString("localLibraryItemId", "").toString()
    DeviceManager.dbManager.removeLocalLibraryItem(localLibraryItemId)
    call.resolve()
  }

  @PluginMethod
  fun deleteItem(call: PluginCall) {
    val localLibraryItemId = call.data.getString("id", "").toString()
    val absolutePath = call.data.getString("absolutePath", "").toString()
    val contentUrl = call.data.getString("contentUrl", "").toString()
    Log.d(tag, "deleteItem $absolutePath | $contentUrl")

    // Check if should delete subfolder
    val localLibraryItem = DeviceManager.dbManager.getLocalLibraryItem(localLibraryItemId)

    val success: Boolean

    // If internal library item use File to delete
    if (localLibraryItem?.folderId?.startsWith("internal-") == true) {
      Log.d(tag, "Deleting internal library item at absolutePath $absolutePath")
      val file = File(absolutePath)
      success = if (file.exists()) {
        file.deleteRecursively()
      } else {
        true
      }
    } else {
      var subfolderPathToDelete = ""
      localLibraryItem?.folderId?.let { folderId ->
        val folder = DeviceManager.dbManager.getLocalFolder(folderId)
        folder?.absolutePath?.let { folderPath ->
          val fullSubDir = getSubfolderPath(absolutePath, folderPath)
          if (fullSubDir != null) {
            val subdirHasAnItem = DeviceManager.dbManager.getLocalLibraryItems().any { _localLibraryItem ->
              if (_localLibraryItem.id == localLibraryItemId) {
                false
              } else {
                _localLibraryItem.absolutePath.startsWith(fullSubDir)
              }
            }
            subfolderPathToDelete = if (subdirHasAnItem) "" else fullSubDir
          }
        }
      }

      val docfile = DocumentFileCompat.fromUri(mainActivity, Uri.parse(contentUrl))
      if (docfile?.exists() == true) {
        success = docfile.delete() == true
      } else {
        success = isSurelyGone(Uri.parse(contentUrl), localLibraryItem)
        Log.d(tag, "Folder $contentUrl ${if (success) "doesn't exist" else "is not answered for"}")
      }

      if (success && subfolderPathToDelete != "") {
        val deleted = deleteFolderIfEmpty(subfolderPathToDelete)
        Log.d(tag, "Subfolder $subfolderPathToDelete ${if (deleted) "was empty and is deleted" else "stays"}")
      }
    }

    if (success) {
      DeviceManager.dbManager.removeLocalLibraryItem(localLibraryItemId)
    }
    call.resolve(JSObject("{\"success\":$success}"))
  }

  /**
   * The folder that holds the item, or null when it must stay: only a folder below the one the user chose
   * may go, and none that the user chose. The same folder can be written in several ways, so this compares
   * canonical paths. Android's shared storage does not tell upper and lower case apart.
   */
  private fun getSubfolderPath(itemPath: String, chosenPath: String): String? {
    return try {
      val subfolder = File(itemPath).canonicalFile.parent ?: return null
      val isBelowChosen = subfolder.startsWith(File(chosenPath).canonicalPath + "/")
      val isChosen = DeviceManager.dbManager.getAllLocalFolders().any {
        File(it.absolutePath).canonicalPath.equals(subfolder, ignoreCase = true)
      }
      if (isBelowChosen && !isChosen) subfolder else null
    } catch (e: IOException) {
      Log.e(tag, "Path of $itemPath or of a chosen folder cannot be resolved", e)
      null
    }
  }

  private fun deleteFolderIfEmpty(path: String): Boolean {
    val folder = DocumentFileCompat.fromFullPath(mainActivity, path) ?: return false
    // The library can return something else: a file, another folder, or the folder as Android 10's Downloads
    // provider sees it, which does not list every file in it
    if (!folder.isDirectory || folder.getAbsolutePath(mainActivity) != path) return false
    // File.delete() fails when the folder holds anything. DocumentFile.delete() deletes the content too.
    if (folder.isRawFile) return File(path).delete()
    return isSurelyEmpty(folder) && folder.delete()
  }

  private fun isSurelyEmpty(folder: DocumentFile) = getChildren(folder.uri, folder.id)?.isEmpty() == true

  /**
   * For a missing item the provider answers with null or an exception, as it does when it has no answer. So the
   * listing of the folder above has to show it, or, if that one is gone too, the listing of a folder further up.
   */
  private fun isSurelyGone(uri: Uri, item: LocalLibraryItem?): Boolean {
    if (!DocumentsContract.isTreeUri(uri)) return true // A path, which the file system itself has answered for
    val chosenId = DocumentsContract.getTreeDocumentId(uri)
    var id = DocumentsContract.getDocumentId(uri)
    // In Downloads, the ID of a folder can be a number, which does not tell the folder above
    if (!id.startsWith(if (chosenId.endsWith(":")) chosenId else "$chosenId/")) return isSurelyGoneByName(uri, chosenId, item)
    while (id != chosenId) {
      val parentId = id.substringBeforeLast('/', chosenId)
      getChildren(uri, parentId)?.let { return id !in it }
      id = parentId
    }
    return false
  }

  // Goes down from the chosen folder. Each listing has to answer, up to the one in which the next name is missing
  private fun isSurelyGoneByName(treeUri: Uri, chosenId: String, item: LocalLibraryItem?): Boolean {
    var folderId = chosenId
    for (name in getNamesBelowChosen(item) ?: return false) {
      val children = getChildren(treeUri, folderId) ?: return false
      folderId = children.entries.find { it.value.equals(name, ignoreCase = true) }?.key ?: return true
    }
    return false
  }

  /** The names of the folders from the chosen one down to the item, or null if its path does not lead through the chosen one. */
  private fun getNamesBelowChosen(item: LocalLibraryItem?): List<String>? {
    val folder = DeviceManager.dbManager.getLocalFolder(item?.folderId ?: return null) ?: return null
    // On Android 10, the paths in Downloads itself have the name that the user sees, and not that of the folder
    val shownPath = folder.absolutePath.substringBeforeLast('/') + "/" + folder.name
    val start = listOf(folder.absolutePath, shownPath).map { it.trimEnd('/') + "/" }.find { item.absolutePath.startsWith(it) }
    return if (folder.name == "" || start == null) null else item.absolutePath.removePrefix(start).split('/')
  }

  // Asks the provider itself, because listFiles() and isEmpty() also answer "empty" when the query failed.
  // The names by their IDs, or null if there is no answer, or not a whole one
  private fun getChildren(treeUri: Uri, folderId: String): Map<String, String?>? {
    return try {
      val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, folderId)
      val columns = arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME)
      mainActivity.contentResolver.query(childrenUri, columns, null, null, null)?.use {
        if (it.extras.getBoolean(DocumentsContract.EXTRA_LOADING) || it.extras.containsKey(DocumentsContract.EXTRA_ERROR)) return null
        generateSequence { if (it.moveToNext()) it.getString(0) to it.getString(1) else null }.toMap()
      }
    } catch (e: Exception) {
      Log.e(tag, "Folder $folderId cannot be listed", e)
      null
    }
  }

  @PluginMethod
  fun deleteTrackFromItem(call: PluginCall) {
    val localLibraryItemId = call.data.getString("id", "").toString()
    val trackLocalFileId = call.data.getString("trackLocalFileId", "").toString()
    val contentUrl = call.data.getString("trackContentUrl", "").toString()
    Log.d(tag, "deleteTrackFromItem $contentUrl")

    val localLibraryItem = DeviceManager.dbManager.getLocalLibraryItem(localLibraryItemId)
    if (localLibraryItem == null) {
      Log.e(tag, "deleteTrackFromItem: LLI does not exist $localLibraryItemId")
      return call.resolve(JSObject("{\"success\":false}"))
    }

    val docfile = DocumentFileCompat.fromUri(mainActivity, Uri.parse(contentUrl))
    val success = docfile?.delete() == true
    if (success) {
      localLibraryItem.media.removeAudioTrack(trackLocalFileId)
      localLibraryItem.removeLocalFile(trackLocalFileId)
      DeviceManager.dbManager.updateLocalLibraryItem(localLibraryItem)
      call.resolve(JSObject(jacksonMapper.writeValueAsString(localLibraryItem)))
    } else {
      call.resolve(JSObject("{\"success\":false}"))
    }
  }
}
