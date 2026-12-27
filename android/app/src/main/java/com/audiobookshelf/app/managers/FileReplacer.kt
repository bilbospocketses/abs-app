package com.audiobookshelf.app.managers

import androidx.documentfile.provider.DocumentFile
import java.security.MessageDigest

/**
 * Puts a new file in the place of an earlier copy, which is there until the new one has its name.
 * Some folders cannot rename a file. There the earlier copy is deleted first, as it holds the name.
 *
 * @param name of the file, for a new file that is complete but still has another name
 * @param find looks up a file of the folder by its name
 */
class FileReplacer(private val name: String, private val find: (String) -> DocumentFile?) {
  // Short, because the name itself can be as long as the file system allows. Not from hashCode, which
  // is the same for names like Aa.mp3 and BB.mp3: one would delete the spare copy of the other.
  private val id = MessageDigest.getInstance("SHA-256").digest(name.toByteArray())
    .take(8).joinToString("") { "%02x".format(it) }
  private val spareName = "abs-$id.old"

  private val sparePartName = "abs-$id.part"

  /** The name to write the new file under. It is only final after [prepare]. */
  var partName = name
    private set

  private var oldFile: DocumentFile? = null

  /** Call before the new file is made. It can take a while in a folder with many files. */
  fun prepare() {
    find(sparePartName)?.delete()
    oldFile = find(name)
    // Left over if the app was ended while it replaced the file
    find(spareName)?.let { spare ->
      if (oldFile != null) spare.delete() else if (spare.renameTo(name)) oldFile = spare
    }

    val old = oldFile ?: return
    // Trying it is the only sure way to know, and now nothing is lost if it does not work
    if (old.renameTo(spareName)) {
      old.renameTo(name)
      partName = sparePartName
    } else {
      old.delete()
      oldFile = null
    }
  }

  /** Returns false if the new file cannot get its name. Then it is deleted, and the earlier copy is still there. */
  fun replaceWith(newFile: DocumentFile): Boolean {
    val old = oldFile
    val isFree = old == null || old.name == spareName || old.renameTo(spareName)
    if (isFree && (newFile.name == name || newFile.renameTo(name)) && newFile.name == name) {
      old?.delete()
      return true
    }
    newFile.delete()
    if (isFree) old?.renameTo(name)
    return false
  }

  /** Deletes what there is of a new file that could not be written. */
  fun discard() {
    find(partName)?.delete()
  }
}
