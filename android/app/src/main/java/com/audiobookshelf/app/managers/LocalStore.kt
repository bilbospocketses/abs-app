package com.audiobookshelf.app.managers

import android.util.Log
import io.paperdb.Paper
import java.io.File
import java.io.IOException

/** What the user has to know about the data saved on this device. */
enum class StorageProblem {
  SAVE_FAILED,
  DATA_DAMAGED
}

/** Keeps a problem until somebody can show it. Each kind is told once while the app runs. */
object StorageProblems {
  private val reported = mutableSetOf<StorageProblem>()
  private val waiting = mutableListOf<StorageProblem>()
  private var listener: ((StorageProblem) -> Unit)? = null

  @Synchronized
  fun report(problem: StorageProblem) {
    if (!reported.add(problem)) return
    listener?.invoke(problem) ?: waiting.add(problem)
  }

  @Synchronized
  fun listen(newListener: (StorageProblem) -> Unit) {
    listener = newListener
    waiting.forEach(newListener)
    waiting.clear()
  }
}

/** Reads and writes of the Paper database that do not end the app when the disk is full or a file is damaged. */
object LocalStore {
  private const val TAG = "LocalStore"
  private const val DAMAGED_FOLDER = "damaged-data"

  // Every change of an entry holds the lock of its key, so that no entry is put aside that another
  // thread has just saved. Keys can share a lock.
  private val locks = List(16) { Any() }

  private fun lockOf(book: String, key: String) = locks["$book/$key".hashCode().mod(locks.size)]

  /** A damaged entry is put aside and counts as not there. */
  inline fun <reified T : Any> read(book: String, key: String): T? = read(book, key, T::class.java)

  fun <T : Any> read(book: String, key: String, kind: Class<T>): T? {
    try {
      val value: Any? = Paper.book(book).read(key)
      if (kind.isInstance(value)) return kind.cast(value)
    } catch (e: Exception) {
      // The read below decides what it is
    }
    synchronized(lockOf(book, key)) {
      try {
        val value: Any? = Paper.book(book).read(key)
        if (kind.isInstance(value)) return kind.cast(value)
        if (value == null && !Paper.book(book).contains(key)) return null
        // The app never saves an empty entry. A power cut can leave a file of zeros, which reads like one.
        // Other damage can read like a value of another kind.
        Log.e(TAG, "Entry $key of $book is ${if (value == null) "empty" else "damaged: it holds a ${value.javaClass.name}"}")
      } catch (e: Exception) {
        // The file may be good when the system could not open or read it
        if (generateSequence<Throwable>(e) { it.cause }.any { it is IOException }) throw e
        if (hasNoFolder(book)) return null
        Log.e(TAG, "Entry $key of $book is damaged", e)
      }
      putAside(book, key)
    }
    // Without the lock, because this calls the listener. Lost log entries are not worth a message.
    if (book != "log") StorageProblems.report(StorageProblem.DATA_DAMAGED)
    return null
  }

  /** All entries of a book, also those that an interrupted write left in their backup file only. */
  inline fun <reified T : Any> readAll(book: String): List<T> = readAll(book, T::class.java)

  fun <T : Any> readAll(book: String, kind: Class<T>): List<T> {
    val keys = try {
      Paper.book(book).allKeys
    } catch (e: Exception) {
      if (hasNoFolder(book)) return emptyList()
      throw e
    }
    val backups = File(Paper.book(book).path).list { _, name -> name.endsWith(".pt.bak") }.orEmpty()
    return (keys + backups.map { it.removeSuffix(".pt.bak") }).distinct().mapNotNull { read(book, it, kind) }
  }

  /** Paper makes the folder of a book at its first use and fails when the disk is full. Such a book has no entries. */
  private fun hasNoFolder(book: String) = !File(Paper.book(book).path).isDirectory

  /** Throws when the entry cannot be saved. The entry saved before is still there then. */
  fun write(book: String, key: String, value: Any) {
    synchronized(lockOf(book, key)) {
      try {
        Paper.book(book).write(key, value)
      } catch (e: Exception) {
        restore(book, key)
        throw e
      }
    }
  }

  fun delete(book: String, key: String) {
    synchronized(lockOf(book, key)) { Paper.book(book).delete(key) }
  }

  fun deleteAll(book: String) = withLocks(locks) { Paper.book(book).destroy() }

  private fun withLocks(locks: List<Any>, action: () -> Unit) {
    if (locks.isEmpty()) action() else synchronized(locks.first()) { withLocks(locks.drop(1), action) }
  }

  /** For data the app can go on without. The user is told when it cannot be saved. */
  fun writeIfPossible(book: String, key: String, value: Any): Boolean {
    try {
      write(book, key, value)
      return true
    } catch (e: Exception) {
      Log.e(TAG, "Entry $key of $book could not be saved", e)
      StorageProblems.report(StorageProblem.SAVE_FAILED)
      return false
    }
  }

  // After a failed write Paper has the old entry in a backup file only, which allKeys leaves out.
  // The next read of the key brings it back.
  private fun restore(book: String, key: String) {
    try {
      Paper.book(book).read<Any>(key)
    } catch (e: Exception) {
      Log.e(TAG, "Entry $key of $book could not be read after a failed write", e)
    }
  }

  /** Whether a damaged file of this entry was put aside, now or in an earlier run of the app. */
  fun isPutAside(book: String, key: String) = damagedFile(book, key).exists()

  // Outside the folder of the book, because Paper takes every file in there for an entry. Only the
  // last damaged file of a key is kept.
  private fun damagedFile(book: String, key: String): File {
    val folder = File(File(Paper.book(book).path).parentFile, DAMAGED_FOLDER)
    return File(folder, "$book-${File(Paper.book(book).getPath(key)).name}")
  }

  private fun putAside(book: String, key: String) {
    val file = File(Paper.book(book).getPath(key))
    if (book != "log") {
      val target = damagedFile(book, key)
      target.parentFile?.mkdirs()
      target.delete()
      if (file.renameTo(target)) return
    }
    if (!file.delete()) Log.e(TAG, "Damaged file $file could not be removed")
  }
}
