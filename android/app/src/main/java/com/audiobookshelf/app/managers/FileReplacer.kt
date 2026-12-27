package com.audiobookshelf.app.managers

import androidx.documentfile.provider.DocumentFile

/**
 * Puts a new file in the place of an earlier copy, which is there until the new one has its name.
 *
 * @param name of the file, for a new file that is complete but still has another name
 * @param find looks up a file of the folder by its name
 */
class FileReplacer(private val name: String, private val find: (String) -> DocumentFile?) {
  // Short, because the name itself can be as long as the file system allows
  private val id = Integer.toHexString(name.hashCode())
  private val spareName = "abs-$id.old"

  /** The name of the new file until it is complete. */
  val partName = "abs-$id.part"

  private var oldFile: DocumentFile? = null

  /** Call before the new file is made. It can take a while in a folder with many files. */
  fun prepare() {
    find(partName)?.delete()
    oldFile = find(name)
    // Left over if the app was ended while it replaced the file
    val spare = find(spareName) ?: return
    if (oldFile != null) spare.delete() else if (spare.renameTo(name)) oldFile = spare
  }

  /** Returns false if the new file cannot get its name. Then it is deleted, and the earlier copy is still there. */
  fun replaceWith(newFile: DocumentFile): Boolean {
    val old = oldFile
    val isFree = old == null || old.renameTo(spareName)
    if (isFree && newFile.renameTo(name) && newFile.name == name) {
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
