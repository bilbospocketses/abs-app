// The one test for "a book is open", used by the Back button (plugins/init.client.js)
// and the TV remote (plugins/tv/pageHandlers/readerNav.js).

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
