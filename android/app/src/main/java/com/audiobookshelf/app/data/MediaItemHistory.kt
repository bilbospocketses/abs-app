package com.audiobookshelf.app.data

import com.fasterxml.jackson.annotation.JsonIgnoreProperties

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
  companion object {
    // Midnight falls between two quarters of an hour in every time zone, so the page can still put each
    // save on its day after the user has moved to another zone
    private const val QUARTER_HOUR = 15 * 60 * 1000L
  }

  /**
   * A Save event comes every 15 seconds, and the history page shows those in a row as one line: the
   * newest, with their number. Of each quarter of an hour only the first and the last one are kept, and
   * the last one counts those between. This also merges the events saved by earlier versions.
   */
  fun addEvent(event: MediaItemEvent) {
    events.add(event)

    val ordered = events.sortedByDescending { it.timestamp } // The order of the page
    // An event with the same time as the newest one can still come between the saves
    val current = quarterOf(ordered.first())
    val merged = mutableSetOf<MediaItemEvent>()
    var last = ordered.first()
    for (i in 1 until ordered.size) {
      val save = ordered[i]
      if (!isSameRun(ordered[i - 1], save)) {
        last = save
      } else if (i < ordered.lastIndex && isSameRun(save, ordered[i + 1]) && quarterOf(save) != current) {
        last.saveCount = (last.saveCount ?: 1) + (save.saveCount ?: 1)
        merged.add(save)
      }
    }
    if (merged.isNotEmpty()) events.removeAll { it in merged }
  }

  // One line on the page, as in groupedMediaEvents of pages/media/_id/history.vue, and one quarter of an hour
  private fun isSameRun(a: MediaItemEvent, b: MediaItemEvent): Boolean {
    return a.name == "Save" &&
            b.name == "Save" &&
            a.serverSyncAttempted == b.serverSyncAttempted &&
            a.serverSyncSuccess == b.serverSyncSuccess &&
            quarterOf(a) == quarterOf(b)
  }

  private fun quarterOf(event: MediaItemEvent) = Math.floorDiv(event.timestamp, QUARTER_HOUR)
}
