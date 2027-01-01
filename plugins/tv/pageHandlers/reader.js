/**
 * An open book (components/readers/*.vue) D-pad handler.
 *
 * While a book is open every key goes here (index.js), and only the layer on top may have the focus: a window of the
 * reader, else its toolbar, else the book itself. The page behind it gets neither. The reader belongs to upstream and
 * has no hooks for this, so its parts are known by their markup (selectors.js), and callReader() is the one place that
 * reaches into it.
 */

import { tvContext } from '../context.js'
import { focusFirstContentElement, refocusAfterContentChange } from '../focusEntry.js'
import { getElementFingerprint, restoreFromFingerprint } from '../focusMemory.js'
import { handleOverlayNavigation, isReaderOpen, isReading, makeOptionsFocusable } from '../overlayFocus.js'
import { getScrollBehavior } from '../scrollHelpers.js'
import { findFullscreenPlayer, findReader, findReaderScroller, findReaderStart, findReaderToolbar, findSettings, findTopModal } from '../selectors.js'
import { hasNavigatedSince, isBackKey, noteKeyPress, takeCheckpoint } from '../userActivity.js'

// A held Left or Right turns one page per this many ms. The remote repeats much faster.
const PAGE_TURN_MS = 300

// next, prev, showToolbar and hideToolbar are methods of Reader.vue that all four kinds of book use. Before the file of
// an EPUB is open, next() and prev() throw: then the key does nothing.
function callReader(method) {
  try {
    findReader().__vue__[method]()
  } catch (error) {
    console.log('[tv] The reader did not do', method, error.message)
  }
}

// ── What is on top ──

// The modal on top, unless it is a window of the reader that was closed: FullscreenModal.vue clears the flag at once, but
// leaves the window in <body> for 250 ms.
let closedWindow = null
export function findOpenModal() {
  const modal = findTopModal()
  if (!modal || (isReading() && !tvContext.store.state.globals.isModalOpen)) closedWindow = modal
  return modal === closedWindow ? null : modal
}

// Back closes the book, so what lies over it has to be closed first
export function isReaderCovered() {
  return isReaderOpen() && !!(findReaderToolbar() || findFullscreenPlayer())
}

// Back was pressed. A window closes itself.
export function closeOverReader() {
  if (!isReaderCovered() || findOpenModal()) return
  if (findFullscreenPlayer()) tvContext.store.app.$eventBus.$emit('minimize-player')
  else callReader('hideToolbar')
}

// ── Focus ──

// Where the ring was in each layer that is open. The toolbar stays open below the window with the info about a comic.
const places = new Map()

// Puts the focus into the layer on top, unless it is there
export function keepReaderFocus() {
  if (!isReading()) return
  const reader = findReader()
  const layers = [reader, findReaderToolbar(), findOpenModal()].filter(Boolean)
  places.forEach((place, layer) => layers.includes(layer) || places.delete(layer))
  const layer = layers.pop()
  const active = document.activeElement
  if (layer === reader ? active === reader : layer.contains(active)) {
    places.set(layer, active)
    return
  }
  reader.setAttribute('tabindex', '-1')
  if (layer !== reader) makeOptionsFocusable(layer)
  const place = places.get(layer)
  const target = place?.isConnected ? place : layer === reader ? reader : findReaderStart(layer)
  target?.focus({ preventScroll: true })
}

let opener = null
export function enterReader() {
  const element = document.activeElement
  opener = { element, fingerprint: getElementFingerprint(element), checkpoint: takeCheckpoint() }
}

// Runs in the same tick in which the book is taken off the page, so that the focus does not stay on something that disappears
export async function leaveReader() {
  const { element, fingerprint, checkpoint } = opener
  if (!hasNavigatedSince(checkpoint) && fingerprint) {
    if (element.isConnected) return element.focus({ preventScroll: true })
    // The page was drawn anew meanwhile
    if ((await restoreFromFingerprint(fingerprint)) !== false) return
  }
  if (!focusFirstContentElement()) refocusAfterContentChange()
}

// ── Keys ──

// The key that was last pressed in a book. Held until the book is closed, it does nothing on the page.
let readerKey = null
export function isHeldFromReader(event) {
  if (!tvContext.isKeyRepeat || event.key !== readerKey) readerKey = null
  return !!readerKey
}

let lastPageTurnAt = 0
function turnPage(method) {
  if (tvContext.isKeyRepeat && Date.now() - lastPageTurnAt < PAGE_TURN_MS) return
  lastPageTurnAt = Date.now()
  callReader(method)
}

function handlePageKey(key) {
  const scroller = findReaderScroller()
  if (key === 'Enter' || (key === 'ArrowUp' && !scroller)) callReader('showToolbar')
  else if (key === 'ArrowLeft') turnPage('prev')
  else if (key === 'ArrowRight') turnPage('next')
  else scroller?.scrollBy({ top: key === 'ArrowDown' ? 200 : -200, behavior: getScrollBehavior() })
}

// Left and Right in the settings
function changeSetting(key, control) {
  const step = key === 'ArrowRight' ? 1 : -1
  if (control.matches('input')) {
    const before = control.value
    control[step > 0 ? 'stepUp' : 'stepDown']()
    if (control.value !== before) control.dispatchEvent(new Event('input', { bubbles: true }))
    return
  }
  const options = Array.from(control.parentElement.children)
  const option = control.matches('.toggle-btn') && options[options.indexOf(control) + step]
  if (!option) return
  option.focus({ preventScroll: true })
  option.click()
}

// A row that is taller than its window is read to its end before the ring goes on
function scrollTallRow(key, row) {
  const box = row.parentElement
  const { top, bottom, height } = box.getBoundingClientRect()
  const rect = row.getBoundingClientRect()
  const hidden = key === 'ArrowDown' ? rect.bottom - bottom : top - rect.top
  if (rect.height <= height || hidden <= 1) return false
  const before = box.scrollTop
  box.scrollBy({ top: Math.min(hidden, height * 0.6) * (key === 'ArrowDown' ? 1 : -1) })
  return box.scrollTop !== before
}

function handleWindowKey(event, modal) {
  const { key } = event
  const active = document.activeElement
  const settings = findSettings(modal)
  if (settings.length && (key === 'ArrowLeft' || key === 'ArrowRight')) changeSetting(key, active)
  else if (settings.length) handleOverlayNavigation(event, modal, [modal.querySelector('button'), ...settings])
  else if (!(key === 'ArrowUp' || key === 'ArrowDown') || !scrollTallRow(key, active)) handleOverlayNavigation(event, modal)
}

export function handleReaderKey(event) {
  const { key } = event
  const isBack = isBackKey(event)
  if (!isBack && key !== 'Enter' && !key?.startsWith('Arrow')) return
  readerKey = key
  event.stopPropagation()
  noteKeyPress(event)
  keepReaderFocus()
  const modal = findOpenModal()
  const toolbar = findReaderToolbar()
  // One press of OK or Back does one thing, however long it is held
  if (tvContext.isKeyRepeat && !key?.startsWith('Arrow')) event.preventDefault()
  else if (isBack) tvContext.store.app.$eventBus.$emit(modal || toolbar ? 'close-modal' : 'close-ebook')
  else if (modal) handleWindowKey(event, modal)
  else if (!toolbar) handlePageKey(key)
  else if (key === 'ArrowDown') callReader('hideToolbar')
  else if (key !== 'ArrowUp') handleOverlayNavigation(event, toolbar)
  event.preventDefault()
}

// A key that is pressed while the page of a book (an iframe) has the focus reaches only that iframe. The focus goes back
// to the reader at once, and until then its keys come from there.
export function leaveBookFrame(onKeyDown) {
  const frame = document.activeElement
  if (!isReading() || frame.tagName !== 'IFRAME') return
  frame.contentDocument?.addEventListener('keydown', onKeyDown, true)
  setTimeout(keepReaderFocus)
}
