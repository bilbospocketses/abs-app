/**
 * TV Navigation Plugin
 *
 * Provides D-pad spatial navigation for Android TV.
 * Only activates when the android-tv class is present on <html>.
 *
 * Design principles:
 * - Left/Right never leave the current row. At the edges, focus stays put.
 * - Up/Down move to the nearest element in the next row and scroll to show it.
 * - Book cards in a scrollable shelf row are scrolled into view one at a time.
 * - When a modal or drawer is open, navigation is trapped within it.
 */

import { tvContext } from './context.js'
import { findPageScrollContainer } from './scrollHelpers.js'
import { getActiveOverlay, handleOverlayNavigation, isReading } from './overlayFocus.js'
import { focusFirstContentOnLoad, focusFullscreenPlayer } from './focusEntry.js'
import { findFullscreenPlayer, isBookUnsent, isCheckbox, isClearQueue, isDownloadCircle, isEbookBar, isFolderMenu, isHistoryTime, isListRow, isPodcastSearchBusy, isPodcastSearchStop, markPageStops } from './selectors.js'
import { runWithPageScan } from './spatialNav.js'
import { isBackKey, isFocusLost, isTextField, leaveArrowToCaret, noteKeyDown, noteKeyPress, noteKeyUp, repeatsWhileHeld } from './userActivity.js'

import { handlePlayerNav } from './pageHandlers/playerNav.js'
import { handleEpisodeRow } from './pageHandlers/episodeRow.js'
import { handleLogsContainer } from './pageHandlers/logsContainer.js'
import { handleNavBarEscape } from './pageHandlers/navBarEscape.js'
import { handleStatsPage } from './pageHandlers/statsPage.js'
import { handleItemPage } from './pageHandlers/itemPage.js'
import { handleGridNav } from './pageHandlers/gridNav.js'
import { handleReaderKey, isHeldFromReader, leaveBookFrame } from './pageHandlers/reader.js'

import { registerAllTvListeners } from './listeners.js'
import { AbsDatabase } from '../capacitor/AbsDatabase'

// All shared mutable state lives on tvContext.
// See plugins/tv/context.js for the full schema.

// ── Event handlers ──

const navigationKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter']

// Runs in the capture phase, before any element's own key handler, so that a
// page hidden behind a modal, the drawer or the fullscreen player never reacts, and
// a held Enter never acts twice.
function handleKeyDownCapture(event) {
  noteKeyDown(event)

  // An open book covers the page and takes the keys
  if (isReading()) return handleReaderKey(event)
  if (isHeldFromReader(event)) {
    event.preventDefault()
    event.stopPropagation()
    return
  }

  // One press of Enter is one action, however long it is held
  if (event.key === 'Enter' && tvContext.isKeyRepeat && !repeatsWhileHeld(document.activeElement)) {
    event.preventDefault()
    event.stopPropagation()
    return
  }

  // A modal or the drawer has just opened and focus is still on something behind it. The button
  // of an empty dropdown list is not behind it: OK closes the list again.
  const overlay = getActiveOverlay()
  if (event.key === 'Enter' && overlay && !overlay.contains(document.activeElement) && overlay.previousElementSibling !== document.activeElement) {
    event.preventDefault()
    event.stopPropagation()
    return
  }

  noteKeyPress(event)

  // Focus was left behind the fullscreen player: bring it back instead of moving it
  const player = findFullscreenPlayer()
  if (player && navigationKeys.includes(event.key) && !player.contains(document.activeElement) && !overlay) {
    event.preventDefault()
    event.stopPropagation()
    focusFullscreenPlayer(player)
  }

  // The book is not there yet, and its click would open a page without one. Stopped here, because
  // a card of the grid has a key handler of its own.
  if (event.key === 'Enter' && isBookUnsent(document.activeElement)) {
    event.preventDefault()
    event.stopPropagation()
  }
}

function handleKeyDown(event) {
  runWithPageScan(() => dispatchKey(event))
}

function dispatchKey(event) {
  const key = event.key
  markPageStops()
  // A window has just closed, and its opener gets the focus back a moment later: an arrow
  // starts from there. The opener stays in the list, the overlay watcher takes it out.
  const opener = tvContext.focusHistory[tvContext.focusHistory.length - 1]
  if (opener && key?.startsWith('Arrow') && isFocusLost() && !getActiveOverlay()) opener.focus({ preventScroll: true })
  const activeEl = document.activeElement

  // Modal/drawer is open — trap focus within it + handle Escape/back close
  const overlay = getActiveOverlay()

  if (overlay) {
    if (navigationKeys.includes(key)) {
      handleOverlayNavigation(event, overlay)
    }
    // Close the overlay on Escape/GoBack/Back. Its watcher (listeners.js) goes back to
    // what had focus before.
    if (isBackKey(event)) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (tvContext.store.state.showSideDrawer) tvContext.store.commit('setShowSideDrawer', false)
      else tvContext.store.app.$eventBus.$emit('close-modal') // Modal.vue listens for this
    }
    return
  }

  // Audio player navigation + close
  const streamContainer = document.getElementById('streamContainer')
  if (streamContainer && handlePlayerNav(event, key, activeEl, streamContainer)) return

  // A time in the listening history: the page's own click plays from there. A podcast that was
  // found, and the row back to them: the same. A row of the list view: its click opens the book.
  // A checkbox: the browser clicks it on Enter too, but only while its own arrow navigation is
  // on. preventDefault() keeps it to one click. The circle of the running downloads: its click opens their list.
  // The three dots of a local folder: their click opens the menu. The bar of the ebook files: its click opens and closes
  // their list. The X that clears the queue of a podcast's downloads: its click asks first.
  if (key === 'Enter' && (isClearQueue(activeEl) || isDownloadCircle(activeEl) || isFolderMenu(activeEl) || isEbookBar(activeEl) || isHistoryTime(activeEl) || isPodcastSearchStop(activeEl) || isListRow(activeEl) || isCheckbox(activeEl))) {
    event.preventDefault()
    if (!isPodcastSearchBusy()) activeEl.click()
    return
  }

  // The text caret moves, not the focus. Up/Down leave the field.
  if ((key === 'ArrowLeft' || key === 'ArrowRight') && isTextField(activeEl)) return leaveArrowToCaret(event, activeEl)

  // Episode row (podcast). A podcast that was found has the same class, and is no episode.
  const episodeRow = !isPodcastSearchStop(activeEl) && activeEl?.closest?.('.border-b')
  if (episodeRow && (key === 'ArrowDown' || key === 'ArrowUp')) {
    if (handleEpisodeRow(event, key, activeEl, episodeRow)) return
  }

  // Logs page scrolling
  const logsContainer = document.getElementById('logs-container')
  if (logsContainer && ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(key)) {
    if (handleLogsContainer(event, key, activeEl, logsContainer)) return
  }

  // ArrowUp from page content with no target above → escape to appbar
  if (handleNavBarEscape(event, key, activeEl)) return

  // Stats page (scroll-through with focus pickup)
  const statsPage = document.getElementById('stats-page')
  if (statsPage && handleStatsPage(event, key, activeEl, statsPage)) return

  // Item detail page (scroll page when no focusable target)
  const itemPage = findPageScrollContainer()
  if (itemPage && handleItemPage(event, key, activeEl, itemPage)) return

  // Generic grid navigation (terminal handler)
  handleGridNav(event, key)
}

// ── Initialization ──

export default function ({ store }) {
  if (typeof document === 'undefined') return

  tvContext.store = store
  let initialized = false

  const checkAndInit = () => {
    if (initialized) return
    if (!document.documentElement.classList.contains('android-tv')) return

    initialized = true
    document.addEventListener('keydown', handleKeyDownCapture, true)
    document.addEventListener('keyup', noteKeyUp, true)
    window.addEventListener('blur', noteKeyUp)
    window.addEventListener('blur', () => leaveBookFrame(handleKeyDownCapture))
    document.addEventListener('keydown', handleKeyDown)

    // Poll for the first book card
    focusFirstContentOnLoad()

    registerAllTvListeners(store)
  }

  checkAndInit()
  // If the native android-tv class lands after this plugin first runs, keep
  // re-checking for up to ~5s. It may never land; the device data below covers
  // that. checkAndInit no-ops once initialized, so this is idempotent.
  if (!initialized) {
    let initAttempts = 0
    const initPoll = setInterval(() => {
      checkAndInit()
      if (initialized || ++initAttempts >= 50) clearInterval(initPoll)
    }, 100)
  }

  // Authoritative path: the native class injection is timing-dependent
  // (evaluateJavascript can run against the pre-navigation document, so on
  // some cold starts the class never reaches the real page and TV mode stayed
  // off for the whole session: no focus ring, D-pad stuck in the nav tabs).
  // Device data comes over the Capacitor bridge and does not depend on that
  // timing, so when it says this is a TV, set the class ourselves and init.
  const enableTv = () => {
    document.documentElement.classList.add('android-tv')
    checkAndInit()
  }
  store.watch(
    (state) => state.isAndroidTv,
    (isTv) => {
      if (isTv) enableTv()
    },
    { immediate: true }
  )
  if (!initialized) {
    AbsDatabase.getDeviceData()
      .then((deviceData) => {
        if (deviceData?.isAndroidTv) enableTv()
      })
      .catch(() => {})
  }
}
