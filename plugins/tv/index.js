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
import { getActiveOverlay, handleOverlayNavigation } from './overlayFocus.js'
import { focusFirstContentElement, focusFirstContentOnLoad, focusFullscreenPlayer } from './focusEntry.js'
import { findFullscreenPlayer, findOpenDropdown } from './selectors.js'
import { runWithPageScan } from './spatialNav.js'
import { isCheckbox, isFocusLost, noteKeyPress, repeatsWhileHeld, runUnlessUserMoves, usesHorizontalKeys } from './userActivity.js'

import { handlePlayerNav } from './pageHandlers/playerNav.js'
import { handleEpisodeRow } from './pageHandlers/episodeRow.js'
import { handleLogsContainer } from './pageHandlers/logsContainer.js'
import { handleNavBarEscape } from './pageHandlers/navBarEscape.js'
import { handleStatsPage } from './pageHandlers/statsPage.js'
import { handleItemPage } from './pageHandlers/itemPage.js'
import { handleGridNav } from './pageHandlers/gridNav.js'
import { registerReaderNav } from './pageHandlers/readerNav.js'

import { registerAllTvListeners } from './listeners.js'
import { AbsDatabase } from '../capacitor/AbsDatabase'

// All shared mutable state lives on tvContext.
// See plugins/tv/context.js for the full schema.

// ── Event handlers ──

const navigationKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter']

// Runs in the capture phase, before any element's own key handler, so that a
// page hidden behind a modal, the drawer or the fullscreen player never reacts, and
// a held Enter never acts twice. While an ebook is open, readerNav.js takes the keys
// before this.
function handleKeyDownCapture(event) {
  // One press of Enter is one action, however long it is held
  if (event.key === 'Enter' && event.repeat && !repeatsWhileHeld(document.activeElement)) {
    event.preventDefault()
    event.stopPropagation()
    return
  }

  // A modal or the drawer has just opened and focus is still on something behind it.
  // (Not for a dropdown: its button stays in view and closes it.)
  const overlay = getActiveOverlay()
  if (event.key === 'Enter' && overlay && overlay !== findOpenDropdown() && !overlay.contains(document.activeElement)) {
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
}

function handleKeyDown(event) {
  runWithPageScan(() => dispatchKey(event))
}

function dispatchKey(event) {
  const key = event.key
  // A window has just closed, and its opener gets the focus back a moment later: an arrow
  // starts from there. The opener stays in the list, the overlay watcher takes it out.
  const opener = tvContext.focusHistory[tvContext.focusHistory.length - 1]
  if (opener && key?.startsWith('Arrow') && isFocusLost() && !getActiveOverlay()) opener.focus({ preventScroll: true })
  const activeEl = document.activeElement

  // Modal/drawer is open — trap focus within it + handle Escape/back close
  const overlay = getActiveOverlay()

  // The browser does nothing on Enter in a checkbox
  if (key === 'Enter' && isCheckbox(activeEl) && (!overlay || overlay.contains(activeEl))) {
    event.preventDefault()
    activeEl.click()
    return
  }

  if (overlay) {
    if (navigationKeys.includes(key)) {
      handleOverlayNavigation(event, overlay)
    }
    // Close the overlay on Escape/GoBack/Back, then refocus first card
    if (key === 'Escape' || key === 'GoBack' || event.keyCode === 4) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (overlay === findOpenDropdown()) {
        tvContext.store?.app?.$eventBus?.$emit('close-dropdown')
        return
      }
      // With a saved element, the overlay watcher (listeners.js) goes back to it
      const refocusAfterClose = () => {
        runUnlessUserMoves(() => {
          if (tvContext.focusHistory.length === 0) focusFirstContentElement()
        }, 300)
      }
      // Close side drawer
      if (tvContext.store?.state?.showSideDrawer) {
        tvContext.store.commit('setShowSideDrawer', false)
        refocusAfterClose()
        return
      }
      // Close any open modal via the event bus (Modal.vue listens for this)
      if (document.documentElement.classList.contains('modal-open')) {
        tvContext.store?.app?.$eventBus?.$emit('close-modal')
        refocusAfterClose()
        return
      }
    }
    return
  }

  // Audio player navigation + close
  const streamContainer = document.getElementById('streamContainer')
  if (streamContainer && handlePlayerNav(event, key, activeEl, streamContainer)) return

  // The text caret or the slider moves, not the focus. Up/Down leave the field.
  if ((key === 'ArrowLeft' || key === 'ArrowRight') && usesHorizontalKeys(activeEl)) return

  // Episode row (podcast)
  const episodeRow = activeEl?.closest?.('.border-b')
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
    // Before every other key listener: an open ebook takes all keys
    registerReaderNav(store)
    document.addEventListener('keydown', handleKeyDownCapture, true)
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
