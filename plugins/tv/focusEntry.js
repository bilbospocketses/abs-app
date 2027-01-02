/**
 * TV focus entry/restore helpers + content-change refocus poll.
 *
 * Used by pageHandlers/* and listeners.js to land focus on the right
 * element after navigation or content changes.
 *
 * refocusAfterContentChange was previously closure-scoped inside
 * registerTvListeners; its three timer/flag vars are now on tvContext.
 *
 * Extracted from plugins/tv-navigation.js during v1.0.10 refactor.
 */

import { tvContext } from './context.js'
import { isGridPage, scrollParentToReveal, findPageScrollContainer } from './scrollHelpers.js'
import { restoreFromFingerprint, getPageKey } from './focusMemory.js'
import { getActiveOverlay } from './overlayFocus.js'
import { CARD_SELECTOR, findFolderMenu, findFullscreenPlayer, findPageTab, findPlayButton, isEmptyList, markListRows, markPageStops } from './selectors.js'
import { takeCheckpoint, hasNavigatedSince, hasPressedKeySince, hasUserMovedSince, hasUserMovedSinceAction, isFocusLost, isTextField } from './userActivity.js'

// Focus the player's play/pause button, unless focus is in the player already.
export function focusFullscreenPlayer(player) {
  if (player.contains(document.activeElement)) return
  player.querySelector('.play-btn')?.focus({ preventScroll: true })
}

// For a page with nothing to focus. Returns false when there are no tabs.
export function focusPageTab() {
  const tab = findPageTab()
  tab?.focus({ preventScroll: true })
  return !!tab
}

// Returns true once focus is settled, false when there is nothing to focus yet.
export function focusFirstContentElement() {
  // The fullscreen player covers the page, so the page must not get focus
  const player = findFullscreenPlayer()
  if (player) {
    focusFullscreenPlayer(player)
    return true
  }
  // Try cards first (bookshelf pages)
  markListRows()
  const card = document.querySelector(CARD_SELECTOR)
  if (card) {
    card.focus({ preventScroll: true })
    // On grid pages, snap the first card to 10px from top immediately
    if (isGridPage()) {
      scrollParentToReveal(card)
    }
    return true
  }
  // On author detail page or stats page, don't focus anything — let content
  // show at top. D-pad scrolling is handled in handleKeyDown.
  if (document.getElementById('author-page-wrapper') || document.getElementById('stats-page')) {
    // Blur anything that might have auto-focused
    if (document.activeElement && document.activeElement !== document.body) {
      document.activeElement.blur()
    }
    return true
  }
  // On detail pages (playlist, collection, item), focus the Play button.
  // Don't scroll — the page starts at the top and the Play button is
  // already visible below the cover art. Scrolling to "reveal" it pushes
  // the cover image out of view.
  const playBtn = findPlayButton()
  if (playBtn) {
    playBtn.focus({ preventScroll: true })
    return true
  }
  // Fallback: any focusable element in content area, excluding nav bars and toolbars, and the
  // row that leads back from the form for a new podcast
  markPageStops()
  const contentArea = document.getElementById('bookshelf-wrapper') || document.querySelector('#content > div > .overflow-y-auto') || document.getElementById('content')
  if (contentArea) {
    const fallback = contentArea.querySelector('[tabindex="0"]:not([data-tv-target="podcast-back"]), button, a[href]:not([tabindex="-1"]):not([aria-hidden="true"])')
    if (fallback) {
      fallback.focus({ preventScroll: true })
      scrollParentToReveal(fallback)
      return true
    }
  }
  if (isEmptyList()) return focusPageTab()
  // A local folder without items has only its three dots
  const folderMenu = findFolderMenu()
  if (folderMenu) {
    folderMenu.focus({ preventScroll: true })
    return true
  }
  // Last resort: if logged out with no content on a main nav page,
  // navigate to Home where the Connect button is always visible.
  // Only triggers on standard navigable pages — NOT on connect, settings,
  // account, or other pages where the user is actively trying to log in.
  if (!tvContext.store?.state?.user?.user) {
    const currentPath = window.location.pathname
    const loggedOutRedirectPages = [
      '/bookshelf/library', '/bookshelf/authors', '/bookshelf/collections',
      '/bookshelf/series', '/bookshelf/playlists', '/bookshelf/latest'
    ]
    if (loggedOutRedirectPages.includes(currentPath)) {
      Object.keys(tvContext.pageFocusMemory).forEach((k) => delete tvContext.pageFocusMemory[k])
      tvContext.focusHistory.length = 0
      tvContext.lastFocusRect = null
      // Access toast via Vuex store's internal Vue instance (Vue.prototype.$toast)
      const toast = tvContext.store._vm?.$toast
      if (toast) {
        toast.info('No user logged in. Returning Home. Click Connect to Login.', { timeout: 5000 })
      }
      tvContext.store.app.router.replace('/')
      return true
    }
  }
  return false
}

// Single entry point for all player-close focus-restore paths (Back button,
// MutationObserver on streamContainer class change, store.watch on session
// state). All three previously raced and called focusFirstContentElement
// independently; this helper unifies them so the pre-playback fingerprint
// (saved by the store.watch on playback start) is consulted regardless of
// which path wins the race.
// Tracked in project_tv_playlist_play_button_regression.md
export async function focusAfterPlayerClose() {
  const saved = tvContext.pageFocusMemory[getPageKey(tvContext.store?.app?.router?.currentRoute)]

  // If we have a saved fingerprint for the current page, ALWAYS restore it.
  // Android TV's native focus engine aggressively re-focuses a "nearby" element
  // (often the primary Play button) the instant the fullscreen player's focused
  // element is unmounted — guarding against that auto-focus is precisely why
  // this function exists. Any non-body activeElement at this point is almost
  // certainly the native engine's recovery guess, not user intent.
  if (saved) {
    const restored = await restoreFromFingerprint(saved)
    // null: the user has already moved on, so leave focus where it is
    if (restored !== false) return
  }

  // No saved fingerprint OR restore failed — only set focus if we genuinely
  // have no active element (don't steal from whatever the user is using).
  if (!document.activeElement || document.activeElement === document.body) {
    focusFirstContentElement()
  }
}

// Whether a poll that wants to place focus on the page has to give up, because
// focus belongs to something on top of the page or the user has taken it.
function isFocusTaken(checkpoint) {
  if (getActiveOverlay() || findFullscreenPlayer()) return true
  if (isTextField(document.activeElement)) return true
  if (hasUserMovedSince(checkpoint)) return true
  // Nothing has focus, but the user is scrolling through the page (logs, stats)
  return hasPressedKeySince(checkpoint) && isFocusLost() && !isGridPage() && findPageScrollContainer()?.scrollTop > 0
}

// First-load poll. Keeps going across route changes: the app redirects while it
// connects to the server, and the first page can take a while to fill.
export function focusFirstContentOnLoad() {
  const checkpoint = takeCheckpoint()
  let attempts = 0
  const pollForContent = setInterval(() => {
    attempts++
    if (isFocusTaken(checkpoint) || focusFirstContentElement() || attempts > 30) {
      clearInterval(pollForContent)
    }
  }, 500)
}

// Re-focus helper — polls for first book card after content changes.
// Was closure-scoped inside registerTvListeners; promoted to module scope
// with state migrated to tvContext during v1.0.10 refactor.
//
// The content can arrive long after the key press that asked for it. If the user
// has walked on in the meantime (along the tab bar, say) they stay where they are.
//
// keepFocusedCard: a server event can report new content while the user is
// browsing. If they are on a card and it survives the change, they stay on it.
export function refocusAfterContentChange({ keepFocusedCard = false } = {}) {
  if (tvContext.fingerprintRestoreActive) return
  // Clear any existing poll to prevent stacking
  clearTimeout(tvContext.refocusTimeoutId)
  clearInterval(tvContext.refocusIntervalId)
  const checkpoint = takeCheckpoint()
  const focusedCard = keepFocusedCard ? document.activeElement?.closest?.(CARD_SELECTOR) : null
  const isDone = () => {
    if (tvContext.fingerprintRestoreActive || hasNavigatedSince(checkpoint)) return true
    if (isFocusTaken(checkpoint) || hasUserMovedSinceAction()) return true
    return !!focusedCard && focusedCard.contains(document.activeElement)
  }
  tvContext.refocusTimeoutId = setTimeout(() => {
    if (isDone()) return
    let attempts = 0
    tvContext.refocusIntervalId = setInterval(() => {
      attempts++
      if (isDone() || focusFirstContentElement() || attempts > 10) {
        clearInterval(tvContext.refocusIntervalId)
        tvContext.refocusIntervalId = null
      }
    }, 500)
  }, 500)
}
