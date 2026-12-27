// What covers the page: an open book, or the fullscreen player on top of it. The Back
// button (plugins/init.client.js) and the TV remote (plugins/tv/*) must agree on both.

/** @returns {Element | null} the element Reader.vue renders while a book is open */
export function findReader() {
  return document.querySelector('[data-tv-overlay="reader"]')
}

/**
 * The store flag alone is not enough: only the default layout has a Reader, so without
 * one on the page nothing could show the book or answer `close-ebook`.
 */
export function isReaderOpen(store) {
  return store.state.showReader && !!findReader()
}

/** The player is only there while something is loaded in it, whatever the flag says. */
export function isPlayerFullscreen(store) {
  return store.state.playerIsFullscreen && !!store.state.currentPlaybackSession
}
