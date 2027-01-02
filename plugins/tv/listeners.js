/**
 * TV Navigation — listener + watcher registration.
 *
 * Orchestrates 6 categories of side-effect registration:
 *   1. Router hooks (beforeEach / afterEach for focus memory)
 *   2. Player observer + watchers (auto-expand + close handling)
 *   3. Focus-out recovery handler (DOM removal recovery)
 *   4. Overlay watchers (side drawer + modal + dropdown list + book open/close)
 *   5. EventBus subscribers (library-changed, bookshelf-total-entities, user-settings)
 *   6. Grid focus correction (native focus engine column hijacks)
 *
 * Extracted from plugins/tv-navigation.js's nested registerTvListeners
 * during v1.0.10 refactor. Two cross-function timers (focusLossTimer,
 * pendingScrollToTop) live at module scope here instead of tvContext —
 * they're listener-internal coordination state, not engine state.
 */

import Vue from 'vue'
import { tvContext } from './context.js'
import { isVisible, getAllFocusable } from './visibility.js'
import { isDownloadingPage, scrollParentToReveal } from './scrollHelpers.js'
import { getElementFingerprint, restoreFromFingerprint, getPageKey, forgetPageFocus } from './focusMemory.js'
import { saveFocusBeforeOverlay, restoreFocusAfterOverlay, focusBookmarkPlace, focusOpenModal, noteBookmarkPlace, getActiveOverlay, enterDropdown, leaveDropdown, closeDropdown, isReaderOpen, isReading } from './overlayFocus.js'
import { findDownloadCircleOrNext, findFullscreenPlayer, findOpenDropdown, findPlayButton, findPodcastResults, findPodcastSearchField, findTopModal, findVisibleSideDrawer, isClearQueue, isDownloadCircle, isHistoryPath, isPodcastSearchBusy, isPodcastSearchPath } from './selectors.js'
import { findNearestControl, resetGridMemory } from './spatialNav.js'
import { isFocusLost, takeCheckpoint, hasNavigatedSince, hasPressedKeySince, hasUserMovedSince, runUnlessUserMoves } from './userActivity.js'
import {
  focusFirstContentElement,
  focusAfterPlayerClose,
  focusFullscreenPlayer,
  focusPageTab,
  refocusAfterContentChange
} from './focusEntry.js'
import { applyTvFocusColor } from './focusColor.js'
import { findEpisode } from './pageHandlers/episodeRow.js'
import { closeOverReader, enterReader, findOpenModal, isReaderCovered, keepReaderFocus, leaveReader } from './pageHandlers/reader.js'

// Module-scope state shared between router hooks + focus-out handler.
// (Not on tvContext because these are listener-internal coordination.)
let focusLossTimer = null
let pendingScrollToTop = false
// The page on which the circle of the running downloads was pressed, and whether the user is on the way back to it
let circlePage = null
let isBackToCircle = false

// Main pages where we always want first-card focus, never fingerprint restore
const mainPagePatterns = [
  '/bookshelf',           // Home
  '/bookshelf/library',   // Library
  '/bookshelf/playlists', // Playlists
  '/bookshelf/authors',   // Authors
  '/bookshelf/collections', // Collections
  '/bookshelf/series',    // Series
  '/bookshelf/latest',    // Latest
  '/connect',             // Connect
  '/settings',            // Settings
  '/account',             // Account
  '/search',              // Search
  '/stats',               // Stats
  '/logs',                // Logs
  '/downloads',           // Downloads
]

function isMainPage(path) {
  return mainPagePatterns.some((p) => path === p || path === p + '/')
}

function registerRouterHooks(store) {
  if (!store?.app?.router) return

  store.app.router.beforeEach((to, from, next) => {
    // Cancel everything still waiting to move focus on the page we're leaving
    tvContext.navigationCount++
    tvContext.arrowsSinceAction = 0
    clearTimeout(focusLossTimer)
    clearTimeout(tvContext.verticalNavTimeoutId)
    tvContext.verticalNavInProgress = false
    clearTimeout(tvContext.restoreFlagTimeoutId)
    tvContext.fingerprintRestoreActive = false

    // From the running downloads back to where they were opened. A link or the side menu can lead to the same page, and that
    // is no step back: then the address is still the one of the downloads here. On Back the browser has changed it already.
    if (isDownloadingPage(to.path) && isDownloadCircle(document.activeElement)) circlePage = from.path
    isBackToCircle = isDownloadingPage(from.path) && !isDownloadingPage() && to.path === circlePage

    // Determine the element to save — prefer focus history stack
    let elementToSave = null
    if (tvContext.focusHistory.length > 0) {
      elementToSave = tvContext.focusHistory[0]
    }
    if (!elementToSave || elementToSave === document.body) {
      elementToSave = document.activeElement
    }

    // Only save fingerprint for content items (cards, playlist buttons, etc.)
    // NOT for nav bar links, hamburger menu, library selector, or toolbar items.
    // This ensures Back from nav always focuses the first card, not the nav link.
    const isContentElement = elementToSave && (
      elementToSave.id?.startsWith('book-card-') ||
      elementToSave.id?.startsWith('series-card-') ||
      elementToSave.id?.startsWith('collection-card-') ||
      elementToSave.id?.startsWith('playlist-card-') ||
      elementToSave.classList?.contains('author-card-wrapper') ||
      elementToSave.closest?.('#content')
    ) && !isClearQueue(elementToSave) && !elementToSave.closest?.('#appbar') && !elementToSave.closest?.('#bookshelf-navbar') && !elementToSave.closest?.('#bookshelf-toolbar')

    const leavingMainPage = isMainPage(from.path)
    const goingToMainPage = isMainPage(to.path)

    if (leavingMainPage && !goingToMainPage) {
      // Main → Detail: save fingerprint
      if (isContentElement) {
        const fingerprint = getElementFingerprint(elementToSave)
        if (fingerprint) {
          tvContext.pageFocusMemory[getPageKey(from)] = fingerprint
        }
      }
    } else if (!leavingMainPage && !goingToMainPage) {
      // Detail → Detail: save fingerprint
      if (isContentElement) {
        const fingerprint = getElementFingerprint(elementToSave)
        if (fingerprint) {
          tvContext.pageFocusMemory[getPageKey(from)] = fingerprint
        }
      }
    } else if (leavingMainPage && goingToMainPage) {
      // Main → Main: clear both and scroll to top
      forgetPageFocus(from)
      forgetPageFocus(to)
      pendingScrollToTop = true
      // Clear LazyBookshelf's stored scroll position so it doesn't restore
      // the old position after our scroll-to-top fires.
      store.commit('resetLastBookshelfScrollData')
    } else if (!leavingMainPage && goingToMainPage) {
      // Detail → Main: clear the detail page fingerprint
      forgetPageFocus(from)
      // Clear destination if navigating from an actual nav/toolbar element
      // (forward navigation like clicking a library tab), but NOT for the
      // back arrow — it's a back navigation and should preserve fingerprints.
      const isBackArrow = elementToSave?.getAttribute?.('aria-label') === 'Back'
      const isExplicitNavElement = elementToSave &&
        elementToSave !== document.body &&
        !isBackArrow &&
        (elementToSave.closest?.('#appbar') || elementToSave.closest?.('#bookshelf-navbar') || elementToSave.closest?.('#bookshelf-toolbar'))
      if (isExplicitNavElement) {
        forgetPageFocus(to)
      }
    }

    // Author bio pages have no meaningful focus to restore — always clear
    // on leave so we get a fresh start on re-entry. The listening history
    // starts at its newest entry each time.
    if (from.path.startsWith('/author/') || isHistoryPath(from.path)) {
      forgetPageFocus(from)
    }

    tvContext.focusHistory.length = 0
    tvContext.lostFocusRect = null
    resetGridMemory()
    next()
  })

  store.app.router.afterEach(async (to) => {
    // An arrow pressed while this page was still loading chose a column on the page before
    tvContext.gridIntendedX = null
    // Reset the flag on every navigation so a previous page's restore
    // doesn't block focus setup on the new page
    tvContext.fingerprintRestoreActive = false

    // Main → Main: scroll to top so the page starts fresh.
    // LazyBookshelf restores its own scroll position from lastBookshelfScrollData
    // after loading data, so we fire twice: once early and once after the
    // maintainer's restore has likely completed, to ensure we win the race.
    if (pendingScrollToTop) {
      pendingScrollToTop = false
      const checkpoint = takeCheckpoint()
      const scrollToTop = () => {
        const sc = document.getElementById('bookshelf-wrapper')
        if (!sc || hasNavigatedSince(checkpoint)) return
        // The user is already going through the new page
        if (hasPressedKeySince(checkpoint) && (sc.contains(document.activeElement) || tvContext.verticalNavInProgress)) return
        sc.scrollTop = 0
      }
      setTimeout(scrollToTop, 200)
      setTimeout(scrollToTop, 800)
    }

    // The ring was in the top bar, so nothing that the page loads may take it
    if (isBackToCircle) {
      tvContext.fingerprintRestoreActive = true
      tvContext.restoreFlagTimeoutId = setTimeout(() => { tvContext.fingerprintRestoreActive = false }, 6000)
      findDownloadCircleOrNext()?.focus({ preventScroll: true })
      return
    }

    const saved = tvContext.pageFocusMemory[getPageKey(to)]
    if (saved) {
      const checkpoint = takeCheckpoint()
      tvContext.fingerprintRestoreActive = true
      const restored = await restoreFromFingerprint(saved)
      // The user has left already. The flag now belongs to the next page.
      if (hasNavigatedSince(checkpoint)) return
      if (restored) {
        tvContext.restoreFlagTimeoutId = setTimeout(() => { tvContext.fingerprintRestoreActive = false }, 6000)
        return
      }
      tvContext.fingerprintRestoreActive = false
      // null: the user moved focus while the page was loading, so leave it there
      if (restored === false) refocusAfterContentChange()
    } else {
      refocusAfterContentChange()
    }
  })
}

function registerPlayerWatchers(store) {
  // Watch for audio player leaving fullscreen — on TV the player closes
  // entirely, so focus a content element. The observer handles edge cases
  // where closePlayback triggers the class change before the DOM is cleaned up.
  const playerObserver = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.attributeName === 'class') {
        const sc = mutation.target
        if (sc.id === 'streamContainer' && !sc.classList.contains('fullscreen')) {
          runUnlessUserMoves(focusAfterPlayerClose, 400)
        }
      }
    }
  })

  // Observe streamContainer when it appears (it's conditionally rendered)
  const watchForPlayer = () => {
    const sc = document.getElementById('streamContainer')
    if (sc) {
      playerObserver.observe(sc, { attributes: true, attributeFilter: ['class'] })
    }
  }
  watchForPlayer()
  // Re-check periodically since the player mounts dynamically
  setInterval(watchForPlayer, 5000)

  // Save fingerprint of the play-triggering element as early as possible.
  // playerStartingPlaybackMediaId is committed synchronously inside the click
  // handler (playClick in ItemTableRow.vue), so activeElement is guaranteed
  // to still be the button that was pressed. By contrast, currentPlaybackSession
  // changes later after the native round-trip, when focus may have shifted.
  // Tracked in project_tv_playlist_play_button_regression.md
  // Not in the listening history: playing adds a line to it, so the place would lead to
  // another line or to none. There the focus goes to the newest entry.
  store.watch(
    (state) => state.playerStartingPlaybackMediaId,
    (newVal, oldVal) => {
      if (!newVal || newVal === oldVal) return
      const activeEl = document.activeElement
      if (!activeEl || activeEl === document.body || isHistoryPath(window.location.pathname)) return
      const fp = getElementFingerprint(activeEl)
      if (fp) {
        fp.episode = findEpisode(activeEl)
        tvContext.pageFocusMemory[getPageKey(store.app?.router?.currentRoute)] = fp
      }
    }
  )

  // Auto-expand player to fullscreen when playback starts on TV
  store.watch(
    (state) => state.currentPlaybackSession,
    (newVal, oldVal) => {
      if (newVal && !oldVal) {
        // Playback just started — wait for the player to mount, then expand
        setTimeout(() => {
          const sc = document.getElementById('streamContainer')
          if (sc && !sc.classList.contains('fullscreen')) {
            watchForPlayer() // Ensure observer is attached
            const playerContent = document.getElementById('playerContent')
            if (playerContent) playerContent.click()
            setTimeout(() => {
              // Not if it was closed again or a window has opened over it
              if (findFullscreenPlayer() === sc && !getActiveOverlay()) focusFullscreenPlayer(sc)
            }, 400)
          }
        }, 800)
      } else if (!newVal && oldVal) {
        // Player closed — unified restore via focusAfterPlayerClose (tries
        // the fingerprint saved above on playback-start, then falls back).
        runUnlessUserMoves(async () => {
          await focusAfterPlayerClose()
          // Scroll the focused element into view
          setTimeout(() => {
            if (document.activeElement && document.activeElement !== document.body) {
              scrollParentToReveal(document.activeElement)
            }
          }, 300)
        }, 400)
      }
    }
  )
}

function registerFocusOutHandler() {
  // The episode that last lost the focus. A podcast's list leaves out the episodes that its
  // filter hides, so one that is finished can go while the focus is on it.
  let lostEpisode = null
  const findNextEpisodeTitle = () => {
    if (!lostEpisode || lostEpisode.row.isConnected) return null
    return lostEpisode.otherTitles.find((title) => title.isConnected)
  }

  // Something else is in charge of focus right now, or it was never lost
  const shouldLeaveFocusAlone = () => {
    // Only act if focus truly fell to body (element was removed)
    if (!isFocusLost()) return true
    // Don't interfere during vertical navigation — the virtualizer may
    // briefly detach a focused card via appendChild; the nav handler's
    // own recovery timer will restore focus.
    if (tvContext.verticalNavInProgress) return true
    // Don't interfere during navigation or fingerprint restore. An episode that had the focus
    // and is gone has nothing left to restore.
    if (tvContext.fingerprintRestoreActive && !findNextEpisodeTitle()) return true
    // Don't interfere when overlays are open
    if (getActiveOverlay()) return true
    // An overlay that just closed: its watcher puts focus back where it was
    return tvContext.focusHistory.length > 0
  }

  // Stats page: when a button loses focus (e.g. Next gets disabled during
  // processing), wait for processing to finish and re-focus the Next button.
  // Don't settle for the See/Close YIR toggle — keep retrying until the
  // real buttons are re-enabled, unless the user moves somewhere else first.
  const recoverStatsFocus = (statsPage, retries) => {
    if (shouldLeaveFocusAlone()) return
    const cr = statsPage.getBoundingClientRect()
    const btns = getAllFocusable().filter((c) => {
      if (!statsPage.contains(c)) return false
      const r = c.getBoundingClientRect()
      return r.top >= cr.top && r.bottom <= cr.bottom
    })
    // Look for Next button specifically (year-in-review nav)
    const nextBtn = btns.find((el) => {
      const txt = el.textContent?.trim()
      return txt?.includes('Next') || txt?.includes('chevron_right')
    })
    if (nextBtn) { nextBtn.focus({ preventScroll: true }); return }
    // Look for Refresh or Previous (also year-in-review nav)
    const yirBtn = btns.find((el) => {
      const txt = el.textContent?.trim()
      return txt?.includes('Refresh') || txt?.includes('refresh') ||
             txt?.includes('Previous') || txt?.includes('chevron_left')
    })
    if (yirBtn) { yirBtn.focus({ preventScroll: true }); return }
    // Buttons still disabled — keep waiting
    if (retries > 0) focusLossTimer = setTimeout(() => recoverStatsFocus(statsPage, retries - 1), 500)
  }

  // The control that last lost the focus, and the modal it is in. The modal can stay open
  // while its content is replaced ("Custom time") or its list is sorted anew.
  let lostInModal = null
  const recoverFocusInModal = (control) => {
    if (control.isConnected && control.disabled) {
      // Busy until the server answers. Then it is back, or something else is in its place.
      focusLossTimer = setTimeout(recoverFocus, 500)
      return
    }
    control.focus()
    if (isFocusLost() && !focusBookmarkPlace()) focusOpenModal()
  }

  // The search for a new podcast disables its field while it runs. Then the ring comes back to
  // the field, and Down goes to the first result. It also comes there when nothing was found.
  // Without a connection the field stays disabled and nothing else is on the page, so the
  // ring goes to the tab of this page.
  let lostControl = null
  const recoverSearchFocus = (field) => {
    if (!field.disabled) {
      tvContext.enterTarget = null // an OK that is still held must not search again
      field.focus({ preventScroll: true })
    } else if (isPodcastSearchBusy()) {
      focusLossTimer = setTimeout(recoverFocus, 500)
    } else {
      focusPageTab()
    }
  }

  const recoverFocus = () => {
    if (lostInModal && isFocusLost() && lostInModal.modal === findTopModal()) {
      recoverFocusInModal(lostInModal.control)
      return
    }
    // The guard of an Up or Down keeps this recovery out, because a card can come back. In the
    // search for a new podcast nothing comes back, so look again when the guard is over.
    if (isPodcastSearchPath() && isFocusLost() && tvContext.verticalNavInProgress) {
      focusLossTimer = setTimeout(recoverFocus, 500)
      return
    }
    if (shouldLeaveFocusAlone()) return
    const statsPage = document.getElementById('stats-page')
    if (statsPage && !findFullscreenPlayer()) {
      focusLossTimer = setTimeout(() => recoverStatsFocus(statsPage, 10), 300)
      return
    }
    const searchField = findPodcastSearchField()
    if (searchField && (searchField === lostControl || !findPodcastResults().length) && !findFullscreenPlayer()) {
      recoverSearchFocus(searchField)
      return
    }
    const nextEpisodeTitle = findNextEpisodeTitle()
    if (nextEpisodeTitle && !findFullscreenPlayer()) {
      nextEpisodeTitle.focus({ preventScroll: true })
      // All of the episode, from its date to its buttons
      nextEpisodeTitle.parentElement.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      return
    }
    // Redirect to Play button on detail pages, or first content element
    const playBtn = findPlayButton()
    if (playBtn && isVisible(playBtn) && !findFullscreenPlayer()) {
      if (playBtn.disabled) {
        // Pressing Play disables it until playback starts or fails, and a
        // disabled button can't take focus. Wait until it can.
        focusLossTimer = setTimeout(recoverFocus, 500)
        return
      }
      playBtn.focus({ preventScroll: true })
    } else if (!focusFirstContentElement()) {
      // Nothing there yet: the page is still loading (e.g. Home's local books)
      refocusAfterContentChange()
    }
  }

  document.addEventListener('focusin', (event) => noteBookmarkPlace(event.target))

  // Recover from focus loss when a focused element is removed from DOM
  // (e.g. download button disappears after download completes via v-if).
  // Redirect focus to the Play/Stream button or nearest content element.
  document.addEventListener('focusout', (event) => {
    // relatedTarget is the element focus is moving to; none means it is lost
    if (!event.relatedTarget) {
      // The last download has ended: on along the top bar, before anything else looks for a place on the page. The queue of
      // a podcast's downloads is empty: to the control nearest to its X. If the page was left,
      // there is none on it.
      if (isDownloadCircle(event.target) || isClearQueue(event.target)) {
        const page = event.target.closest('#item-page')
        setTimeout(() => {
          if (event.target.isConnected || !isFocusLost() || getActiveOverlay() || findFullscreenPlayer()) return
          const next = page ? findNearestControl(page) : findDownloadCircleOrNext()
          next?.focus({ preventScroll: true })
        })
      }
      const rect = event.target.getBoundingClientRect?.()
      tvContext.lostFocusRect = rect?.width ? rect : null
      lostControl = event.target
      lostEpisode = findEpisode(event.target) // now, while it is still in the list
      const modal = event.target.closest?.('body > .modal')
      lostInModal = modal && { modal, control: event.target }
    }
    clearTimeout(focusLossTimer)
    focusLossTimer = setTimeout(recoverFocus, 200)
  })
}

// Puts focus into an overlay that is opening, unless the user has moved it in there
// already. A key press alone does not count: focus can still be behind the overlay.
function enterOverlay(focusInside, delay) {
  const checkpoint = takeCheckpoint()
  setTimeout(() => {
    if (hasPressedKeySince(checkpoint) && getActiveOverlay()?.contains(document.activeElement)) return
    focusInside()
  }, delay)
}

// Returns focus to where it was before the overlay, unless the user has moved on
// since it began to close. On a new page the place remembered for it comes first.
function leaveOverlay(checkpoint) {
  const hasRememberedPlace = tvContext.fingerprintRestoreActive && (hasNavigatedSince(checkpoint) || !isFocusLost())
  if (hasUserMovedSince(checkpoint)) tvContext.focusHistory.pop()
  else if (!restoreFocusAfterOverlay() && !hasRememberedPlace) focusFirstContentElement()
}

function registerOverlayWatchers(store) {
  // Side drawer open/close
  store.watch(
    (state) => state.showSideDrawer,
    (newVal) => {
      if (newVal) {
        saveFocusBeforeOverlay()
        enterOverlay(() => {
          const drawer = findVisibleSideDrawer()
          if (drawer) {
            const first = drawer.querySelector('button, a')
            if (first) first.focus()
          }
        }, 300)
      } else {
        // The drawer only slides out of view, so focus would stay on a button in it
        // that the user can no longer see
        if (document.activeElement?.closest('[data-tv-overlay="side-drawer"]')) document.activeElement.blur()
        const checkpoint = takeCheckpoint()
        setTimeout(() => leaveOverlay(checkpoint), 300)
      }
    },
    { sync: true } // before the drawer is drawn again and loses its data-tv-overlay
  )

  // Remember what had focus before the first modal, and go back to it after the last
  // one. Debounced to handle rapid open/close transitions (e.g. "More Info" closes
  // one modal and opens another in quick succession). An open modal is a child of
  // <body>; the store flag isModalOpen misses a modal that opens in the same tick in
  // which another one closes.
  let topModal = null
  let modalWasOpen = false
  let modalDebounceTimer = null
  // First modal opening — save focus immediately. The flag is the earliest sign of it:
  // LibrariesModal focuses its first line before the observer runs.
  const noteModalOpen = () => {
    if (!modalWasOpen) saveFocusBeforeOverlay()
    modalWasOpen = true
  }
  store.watch(
    (state) => state.globals.isModalOpen,
    (isOpen) => {
      if (isOpen && !isReaderOpen()) noteModalOpen()
    }
  )
  const checkOverlays = () => {
    const dropdown = findOpenDropdown()
    if (dropdown && findFullscreenPlayer()) closeDropdown() // the player covers it
    const modal = findOpenModal() || dropdown
    // Back (init.client.js) asks this flag whether there is a modal to close. Without it Back closes an open book.
    store.commit('globals/setIsModalOpen', !!modal || isReaderCovered())
    if (isReading()) {
      // The reader looks after the focus by itself
      topModal = modal
      modalWasOpen = false
      tvContext.focusHistory.length = 0
      keepReaderFocus()
      return
    }
    if (modal === topModal) return
    const before = topModal
    topModal = modal
    clearTimeout(modalDebounceTimer)
    if (!modal && !isReaderOpen()) watchModals() // the page below needs no watching any more
    if (modal) {
      noteModalOpen()
      if (modal === dropdown) enterDropdown(dropdown)
      else enterOverlay(focusOpenModal, 350)
    } else if (!before.matches('.modal')) {
      // A list does not slide away like a modal, and no other one opens after it
      modalWasOpen = false
      tvContext.focusHistory.shift()
      leaveDropdown(before)
    } else {
      // Modal closed — wait a beat to see if another opens immediately
      const checkpoint = takeCheckpoint()
      modalDebounceTimer = setTimeout(() => {
        modalWasOpen = false
        leaveOverlay(checkpoint)
      }, 400)
    }
  }
  const overlayObserver = new MutationObserver(checkOverlays)
  const watchModals = () => overlayObserver.observe(document.body, { childList: true })
  const watchPage = () => overlayObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] })
  watchModals()
  // The list of a dropdown opens, closes and goes away deep in the page. Only a click on its
  // button opens it, so the whole page is watched from then on until it is closed.
  document.addEventListener('click', (event) => {
    if (event.target.closest?.('button[aria-haspopup="listbox"]')) watchPage()
  }, true)
  // So do the toolbar of an open book and the player that covers it
  store.watch(
    (state) => state.showReader,
    (isOpen) => {
      if (isOpen) enterReader()
      else leaveReader()
      // By then the book is drawn, or gone
      Vue.nextTick(() => {
        if (isOpen) {
          watchPage()
          checkOverlays()
        } else if (!topModal) watchModals()
      })
    }
  )
  // Whatever else moves the focus while a book is open
  document.addEventListener('focusin', keepReaderFocus)
  // Back and Escape send this to close what is open. A modal closes itself.
  store.app.$eventBus?.$on('close-modal', () => {
    if (findOpenDropdown() && !findTopModal()) closeDropdown()
    closeOverReader()
  })
}

function registerEventBusSubscribers(store) {
  if (!store?.app?.$eventBus) return

  store.app.$eventBus.$on('library-changed', () => {
    refocusAfterContentChange()
  })
  // Fires when bookshelf content changes (after filter, sort, or data load, and
  // when the server adds or removes an author)
  store.app.$eventBus.$on('bookshelf-total-entities', () => {
    // The new content can have another number of books in a row, and the user's old
    // column means nothing in it
    resetGridMemory()
    refocusAfterContentChange({ keepFocusedCard: true })
  })
  // TV focus ring color — apply current value, then react to user-settings broadcasts
  applyTvFocusColor(store.state.user?.settings?.tvFocusColor, store)
  store.app.$eventBus.$on('user-settings', (settings) => {
    applyTvFocusColor(settings?.tvFocusColor, store)
  })
}

// Native-focus-engine column correction. When the LazyBookshelf virtualizer
// unmounts the focused card during fast scroll, the native TV focus engine
// re-homes focus to an edge column. Right after a vertical move, if focus lands
// on a grid card in the wrong column, re-focus the intended-column card in that
// same row. Guarded against any focus-war, and time-boxed to the fast-scroll
// window so it never overrides a deliberate first-card reset elsewhere.
function registerGridFocusCorrection() {
  // Re-assert the intended column for ~2s after a native hijack, one tick per
  // 100ms. The native focus engine yields with a little persistence, so rather
  // than a single shot we keep re-focusing the intended-column card until it
  // sticks. Each tick no-ops the instant focus is already correct (so it can't
  // thrash a settled focus), only runs at rest (the keydown re-assert owns the
  // column during an active scroll), and the whole thing is time-boxed by
  // lastVerticalNavAt so it never touches a deliberate first-card reset.
  const tick = () => {
    if (Date.now() > tvContext.gridCorrectionUntil || tvContext.gridIntendedCol == null || !tvContext.gridItemsPerRow) {
      clearInterval(tvContext.gridCorrectionInterval)
      tvContext.gridCorrectionInterval = null
      return
    }
    if (tvContext.verticalNavInProgress) return
    const el = document.activeElement
    if (!el || !el.id) return
    const m = el.id.match(/^(.*-card-)(\d+)$/)
    if (!m) return
    const epp = tvContext.gridItemsPerRow
    const index = parseInt(m[2], 10)
    if (index % epp === tvContext.gridIntendedCol) return // already the intended column
    const targetIndex = Math.floor(index / epp) * epp + tvContext.gridIntendedCol
    const target = document.getElementById(m[1] + targetIndex)
    if (target) {
      target.focus({ preventScroll: true })
      tvContext.lastGridIndex = targetIndex
    }
  }
  document.addEventListener('focusin', (e) => {
    if (tvContext.gridIntendedCol == null || !tvContext.gridItemsPerRow) return
    if (Date.now() - (tvContext.lastVerticalNavAt || 0) > 1500) return
    const card = e.target
    if (!card || !card.id) return
    const m = card.id.match(/^(.*-card-)(\d+)$/)
    if (!m) return
    if (parseInt(m[2], 10) % tvContext.gridItemsPerRow === tvContext.gridIntendedCol) return // already right
    // Wrong column in the wake of a vertical move — (re)arm the 2s re-assert.
    tvContext.gridCorrectionUntil = Date.now() + 2000
    if (!tvContext.gridCorrectionInterval) {
      tvContext.gridCorrectionInterval = setInterval(tick, 100)
    }
  })
}

export function registerAllTvListeners(store) {
  registerRouterHooks(store)
  registerPlayerWatchers(store)
  registerFocusOutHandler()
  registerOverlayWatchers(store)
  registerEventBusSubscribers(store)
  registerGridFocusCorrection()
}
