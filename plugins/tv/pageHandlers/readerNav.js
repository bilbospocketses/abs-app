/**
 * Ebook reader D-pad navigation + focus ownership.
 *
 * While a book is open the reader owns every key, and exactly one element (`owned`)
 * may have focus. Both rules are enforced here instead of in the page handlers:
 *   - Keys are taken in the capture phase, so nothing on the hidden page sees them.
 *   - Focus that lands anywhere else (the native TV focus engine, the engine's own
 *     recovery timers, a book page's iframe) is put back on `owned`.
 *
 * Keys, by the innermost layer that is open:
 *   page    — Left/Right turn pages, Up/Enter open the toolbar. A reader without
 *             pages (MOBI) scrolls with Up/Down instead.
 *   toolbar — Left/Right move, Enter activates, Down closes it.
 *   modal   — Up/Down move between rows, Left/Right change a slider or toggle,
 *             Enter activates.
 * Back closes the innermost layer. The remote's Back button arrives as Capacitor's
 * `backButton` (plugins/init.client.js), which emits the same two events used here.
 *
 * Hooks read from the components:
 *   [data-tv-overlay="reader"]          the open reader
 *   [data-tv-overlay="reader-toolbar"]  its toolbar, present only while it is shown
 *   [data-tv-target="reader-scroll"]    scroll container of a reader without pages
 *   [data-tv-target="modal-close"]      a modal's close button (never focused first)
 *   [data-tv-target="reader-info"]      a list of text to read, which never glides
 *   [data-tv-group]                     options that count as one row
 *   [data-tv-selected]                  the chosen option of a list or group
 */

import Vue from 'vue'
import { findReader, isPlayerFullscreen, isReaderOpen } from '@/utils/openReader'
import { tvContext } from '../context.js'
import { findScrollableParent } from '../scrollHelpers.js'
import { findTopModal } from '../selectors.js'
import { focusFirstContentElement } from '../focusEntry.js'
import { getElementFingerprint, restoreFromFingerprint } from '../focusMemory.js'

const NAV_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter']
const FOCUSABLE = '[tabindex="0"], button, a[href], input, select, textarea, li[role="option"]'

// A held Left/Right turns one page per this many ms; the remote repeats much faster
const PAGE_REPEAT_MS = 300
// The engine's focus-recovery timers end within ~600ms of the reader closing
const HOLD_AFTER_CLOSE_MS = 1000

let owned = null
let openedOn = null
let opener = null
let openerFingerprint = null
let holdOpenerUntil = 0
let pendingRestore = null
let lastPageTurnAt = 0
let lastHandledKey = null
let scrollTarget = 0
let lastScrollAt = 0
let frameObserver = null
const watchedFrames = new WeakSet()

const emit = (...args) => tvContext.store.app.$eventBus.$emit(...args)
const currentPath = () => tvContext.store.app.router.currentRoute.fullPath
const clamp = (value, min, max) => Math.min(Math.max(value, min), max)

// Opening leaves no gap: Vue renders the reader in a microtask after the store flag is
// set, so it is on the page before the next key event.
// The fullscreen player is drawn over the reader. While it is up, it has the remote.
export function isReading() {
  return isReaderOpen(tvContext.store) && !isPlayerFullscreen(tvContext.store)
}

// ── Layers ──

function currentLayer() {
  const modal = findTopModal()
  if (modal) return { name: 'modal', el: modal }
  const reader = findReader()
  const toolbar = reader?.querySelector('[data-tv-overlay="reader-toolbar"]')
  if (toolbar) return { name: 'toolbar', el: toolbar }
  return { name: 'page', el: reader }
}

function getFocusable(container) {
  // Layout size, not getBoundingClientRect: a modal opens scaled to zero
  return Array.from(container.querySelectorAll(FOCUSABLE)).filter((el) => !el.disabled && (el.offsetWidth > 0 || el.offsetHeight > 0))
}

// One entry per row: a group of options is entered on its chosen option
function getRows(modal) {
  const rows = []
  const seenGroups = new Set()
  for (const el of getFocusable(modal)) {
    const group = el.closest('[data-tv-group]')
    if (!group) {
      rows.push(el)
    } else if (!seenGroups.has(group)) {
      seenGroups.add(group)
      rows.push(group.querySelector('[data-tv-selected]') || el)
    }
  }
  return rows
}

function defaultFocus({ name, el }) {
  if (name === 'page') return el
  if (name === 'toolbar') return getFocusable(el)[0]
  const rows = getRows(el)
  return rows.find((row) => row.matches('li[data-tv-selected]')) || rows.find((row) => !row.matches('[data-tv-target="modal-close"]')) || rows[0]
}

// ── Focus ownership ──

function claim(el) {
  if (!el) return
  // The reader itself and list options are not focusable by default
  if (el === findReader()) el.setAttribute('tabindex', '-1')
  else if (el.matches('li[role="option"]')) el.setAttribute('tabindex', '0')
  owned = el
  el.focus({ preventScroll: true })
}

function syncFocus() {
  if (!isReading()) return
  const layer = currentLayer()
  if (!layer.el) return
  const inLayer = owned && (layer.name === 'page' ? owned === layer.el : layer.el.contains(owned))
  if (inLayer && document.activeElement === owned) return
  if (inLayer) owned.focus({ preventScroll: true })
  else claim(defaultFocus(layer))
  // The list can be scrolled away from the row, by the user or by what took the focus
  if (layer.name === 'modal' && layer.el.contains(owned)) revealRow(owned, 'auto')
}

const syncFocusSoon = () => setTimeout(syncFocus, 0)

function onFocusIn(event) {
  if (isReading()) {
    if (event.target !== owned) syncFocus()
  } else if (Date.now() < holdOpenerUntil && event.target !== opener && document.contains(opener) && !findTopModal()) {
    opener.focus({ preventScroll: true })
  }
}

// ── Key handling per layer ──

function scrollPage(container, direction, repeat) {
  const now = Date.now()
  // Add to a scroll that is still animating instead of restarting it part-way
  const from = now - lastScrollAt < 400 ? scrollTarget : container.scrollTop
  const distance = repeat ? 60 : container.clientHeight * 0.6
  scrollTarget = clamp(from + direction * distance, 0, container.scrollHeight - container.clientHeight)
  lastScrollAt = now
  container.scrollTo({ top: scrollTarget, behavior: repeat ? 'auto' : 'smooth' })
}

function handlePageKey(key, repeat, reader) {
  const scroller = reader?.querySelector('[data-tv-target="reader-scroll"]')
  if (scroller && (key === 'ArrowUp' || key === 'ArrowDown')) {
    scrollPage(scroller, key === 'ArrowDown' ? 1 : -1, repeat)
  } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
    if (repeat && Date.now() - lastPageTurnAt < PAGE_REPEAT_MS) return
    lastPageTurnAt = Date.now()
    emit('ebook-remote', key === 'ArrowRight' ? 'next' : 'prev')
  } else if ((key === 'ArrowUp' || key === 'Enter') && !repeat) {
    emit('ebook-remote', 'show-toolbar')
  }
}

function handleToolbarKey(key, toolbar) {
  if (key === 'ArrowDown') {
    emit('ebook-remote', 'hide-toolbar')
  } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const buttons = getFocusable(toolbar)
    claim(buttons[buttons.indexOf(owned) + (key === 'ArrowRight' ? 1 : -1)])
  }
}

// Distance from the top of the document in the layout. offsetTop alone only counts to
// the offsetParent, which can lie inside or outside the list.
function layoutTop(el) {
  let top = el.offsetTop
  for (let parent = el.offsetParent; parent; parent = parent.offsetParent) top += parent.offsetTop + parent.clientTop
  return top
}

// Where a row lies in the content of its list. Taken from the layout, like the scroll
// position: getBoundingClientRect is smaller while a modal is still growing (Modal.vue).
function getRowBounds(row, list) {
  const top = layoutTop(row) - layoutTop(list) - list.clientTop
  return { top, bottom: top + row.offsetHeight }
}

// Scroll the focused row into view inside its list
function revealRow(row, behavior) {
  const list = findScrollableParent(row)
  if (!list) return
  // A scroll to another row may still be running: end it here. Before Chromium 102 a
  // scroll to the current position is ignored, so move first
  const current = list.scrollTop
  list.scrollTop = current >= 1 ? current - 1 : current + 1
  list.scrollTop = current
  const { top, bottom } = getRowBounds(row, list)
  if (top < list.scrollTop || row.offsetHeight > list.clientHeight) {
    list.scrollTo({ top: top - 8, behavior })
  } else if (bottom > list.scrollTop + list.clientHeight) {
    list.scrollTo({ top: bottom - list.clientHeight + 8, behavior })
  }
}

// A row taller than its list is read by scrolling before focus moves on
function scrollWithinTallRow(direction) {
  const list = findScrollableParent(owned)
  if (!list) return false
  const { top, bottom } = getRowBounds(owned, list)
  const before = list.scrollTop
  const hidden = direction > 0 ? bottom - before - list.clientHeight : before - top
  if (owned.offsetHeight <= list.clientHeight || hidden <= 1) return false
  list.scrollBy({ top: direction * Math.min(hidden + 8, list.clientHeight * 0.6), behavior: 'auto' })
  // Layout sizes are rounded: at the end of the list nothing moves, and focus goes on
  return list.scrollTop !== before
}

function moveRow(modal, direction, repeat) {
  if (scrollWithinTallRow(direction)) return
  const rows = getRows(modal)
  const group = owned.closest('[data-tv-group]')
  const index = rows.findIndex((row) => row === owned || (group && group.contains(row)))
  let next = index + direction
  // Wrap like every other modal, but a held key stops at the end
  if (next < 0 || next >= rows.length) next = repeat ? index : (next + rows.length) % rows.length
  if (!rows[next] || next === index) return
  claim(rows[next])
  // The next key reads on in a tall row from where the list is, so it must have arrived
  const jump = repeat || owned.closest('[data-tv-target="reader-info"]')
  revealRow(owned, jump ? 'auto' : 'smooth')
}

function changeValue(direction) {
  if (owned.matches('input[type="range"]')) {
    const before = owned.value
    if (direction > 0) owned.stepUp()
    else owned.stepDown()
    if (owned.value !== before) owned.dispatchEvent(new Event('input', { bubbles: true }))
    return
  }
  const group = owned.closest('[data-tv-group]')
  if (!group) return
  const options = getFocusable(group)
  const next = options[options.indexOf(owned) + direction]
  if (!next) return
  claim(next)
  next.click()
}

function handleModalKey(key, repeat, modal) {
  if (key === 'ArrowUp' || key === 'ArrowDown') moveRow(modal, key === 'ArrowDown' ? 1 : -1, repeat)
  else if (key === 'ArrowLeft' || key === 'ArrowRight') changeValue(key === 'ArrowRight' ? 1 : -1)
}

function onKeyDown(event) {
  const { key, repeat } = event

  if (!isReading()) {
    if (repeat && key === lastHandledKey) {
      // Still held from the press that closed the book: not a press on the page
      event.preventDefault()
      event.stopImmediatePropagation()
    } else {
      lastHandledKey = null
      holdOpenerUntil = 0
      pendingRestore = null
    }
    return
  }

  lastHandledKey = key
  event.stopImmediatePropagation()

  if (key === 'Escape' || key === 'GoBack' || event.keyCode === 4) {
    event.preventDefault()
    if (!repeat) emit(currentLayer().name === 'modal' ? 'close-modal' : 'close-ebook')
    return
  }
  if (!NAV_KEYS.includes(key)) return
  event.preventDefault()

  syncFocus()
  const layer = currentLayer()
  if (layer.name === 'page') {
    handlePageKey(key, repeat, layer.el)
  } else if (key === 'Enter') {
    // A held Enter must not press the button that its first press brought up
    if (!repeat) owned?.click()
  } else if (layer.name === 'toolbar') {
    handleToolbarKey(key, layer.el)
  } else if (owned) {
    handleModalKey(key, repeat, layer.el)
  }
  syncFocusSoon()
}

// ── Book pages in iframes (EPUB, MOBI) ──
// A key pressed while an iframe has focus is only sent to the iframe's document.
// Focus is pulled out at once (window blur), and until then the keys are taken there.

function watchFrame(frame) {
  if (watchedFrames.has(frame)) return
  watchedFrames.add(frame)
  const attach = () => frame.contentDocument?.addEventListener('keydown', onKeyDown, true)
  attach()
  frame.addEventListener('load', attach)
}

function watchFrames(reader) {
  frameObserver?.disconnect()
  const scan = () => reader.querySelectorAll('iframe').forEach(watchFrame)
  frameObserver = new MutationObserver(scan)
  frameObserver.observe(reader, { childList: true, subtree: true })
  scan()
}

// ── Open / close ──

function onOpen() {
  const active = document.activeElement
  opener = active && active !== document.body ? active : null
  openerFingerprint = getElementFingerprint(opener)
  openedOn = currentPath()
  owned = null
  lastScrollAt = 0
  pendingRestore = null
  // This watcher runs just before the reader is rendered
  Vue.nextTick(() => {
    if (!isReaderOpen(tvContext.store)) return
    watchFrames(findReader())
    syncFocus()
  })
}

function focusOpener() {
  holdOpenerUntil = Date.now() + HOLD_AFTER_CLOSE_MS
  opener.focus({ preventScroll: true })
}

// The page was redrawn behind the book, so the opener has to be found again. That takes
// a moment: a key press, another book or another page in the meantime calls it off.
async function restoreRedrawnOpener() {
  const restore = {}
  pendingRestore = restore
  const restored = await restoreFromFingerprint(openerFingerprint)
  if (pendingRestore !== restore || currentPath() !== openedOn) return
  pendingRestore = null
  if (restored) {
    opener = document.activeElement
    focusOpener()
  } else if (restored === false) {
    focusFirstContentElement()
  }
}

function onClose() {
  frameObserver?.disconnect()
  frameObserver = null
  owned = null
  // This watcher runs just before the reader and its own modals are removed. A modal that
  // is still there afterwards keeps the focus.
  Vue.nextTick(() => {
    if (findTopModal()) return
    const samePage = currentPath() === openedOn
    if (samePage && opener && document.contains(opener)) focusOpener()
    else if (samePage && openerFingerprint) restoreRedrawnOpener()
    else focusFirstContentElement()
  })
}

export function registerReaderNav(store) {
  document.addEventListener('keydown', onKeyDown, true)
  document.addEventListener('focusin', onFocusIn)
  document.addEventListener('focusout', syncFocusSoon)
  window.addEventListener('blur', syncFocusSoon)

  store.watch(
    (state) => state.showReader,
    (isOpen) => (isOpen ? onOpen() : onClose())
  )
  store.watch((state) => state.globals.isModalOpen, syncFocusSoon)
  store.app.$eventBus.$on('top-modal-changed', syncFocusSoon)
  store.watch((state) => state.playerIsFullscreen, syncFocusSoon)
  // Back closes the toolbar without a key press reaching onKeyDown
  store.app.$eventBus.$on('close-ebook', syncFocusSoon)
}
