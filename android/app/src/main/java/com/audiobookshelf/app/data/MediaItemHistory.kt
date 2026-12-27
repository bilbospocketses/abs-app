package com.audiobookshelf.app.data

import com.fasterxml.jackson.annotation.JsonIgnoreProperties
import java.util.Calendar
import java.util.GregorianCalendar

@JsonIgnoreProperties(ignoreUnknown = true)
class MediaItemHistory(
        var id: String, // media id
        var mediaDisplayTitle: String,
        var libraryItemId: String,
        var episodeId: String?,
        var isLocal: Boolean,
        var serverConnectionConfigId: String?,
        var serverAddress: String?,
        var serverUserId: String?,
        var createdAt: Long,
        var events: MutableList<MediaItemEvent>,
) {
  /**
   * A Save event comes every 15 seconds, and the history page shows those in a row as one line: the
   * newest, with their number. So only that is kept, also of events saved by earlier versions.
   */
  fun addEvent(event: MediaItemEvent) {
    events.add(event)

    val merged = mutableSetOf<MediaItemEvent>()
    var newer: MediaItemEvent? = null
    // The order of the page
    for (older in events.sortedByDescending { it.timestamp }) {
      val kept = newer
      if (kept != null && isSameLine(kept, older)) {
        kept.saveCount = (kept.saveCount ?: 1) + (older.saveCount ?: 1)
        merged.add(older)
      } else {
        newer = older
      }
    }
    if (merged.isNotEmpty()) events.removeAll { it in merged }
  }

  // As in groupedMediaEvents of pages/media/_id/history.vue
  private fun isSameLine(a: MediaItemEvent, b: MediaItemEvent): Boolean {
    return a.name == "Save" &&
            b.name == "Save" &&
            a.serverSyncAttempted == b.serverSyncAttempted &&
            a.serverSyncSuccess == b.serverSyncSuccess &&
            dayOf(a) == dayOf(b)
  }

  private fun dayOf(event: MediaItemEvent): Pair<Int, Int> {
    val time = GregorianCalendar().apply { timeInMillis = event.timestamp }
    return Pair(time.get(Calendar.YEAR), time.get(Calendar.DAY_OF_YEAR))
  }
}
