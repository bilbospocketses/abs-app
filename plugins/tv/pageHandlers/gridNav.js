/**
 * General grid D-pad handler — the catch-all for ArrowLeft/Right and
 * ArrowUp/Down when no more specific page handler matched.
 *
 * Includes virtualizer recovery: re-finds and re-focuses the target card
 * after scroll settles, since series/collection/playlist cards can be
 * briefly detached during scroll.
 *
 * Extracted from plugins/tv-navigation.js during v1.0.10 refactor.
 * Always preventDefaults on arrow keys — this is the terminal handler.
 * Returns true (always handled when an arrow key) or false (non-arrow).
 */

import { tvContext } from '../context.js'
import { getScrollBehavior, scrollParentToReveal, findPageScrollContainer } from '../scrollHelpers.js'
import { isVisible } from '../visibility.js'
import { getActiveOverlay } from '../overlayFocus.js'
import { focusFirstContentElement } from '../focusEntry.js'
import { findListRow, findShelfCard, findWrappedCard, isPodcastFormOpen, markListRows } from '../selectors.js'
import { findHorizontalTarget, findListRowTarget, findVerticalTarget, findShelfVerticalTarget, findWrappedVerticalTarget, findNearestControl, forgetPageScan, isInFirstShelfRow, isInFirstWrappedRow, rememberGridCol, rememberGridRow } from '../spatialNav.js'
import { isFocusLost, takeCheckpoint, hasPressedKeySince } from '../userActivity.js'

// Suppress focusout recovery until callback has run. There is one timer for all
// presses: a new Up/Down replaces the timer of the one before it, so an earlier
// press can neither end the guard early nor move focus again later.
function holdNavGuard(callback, delay) {
  clearTimeout(tvContext.verticalNavTimeoutId)
  tvContext.verticalNavInProgress = true
  tvContext.verticalNavTimeoutId = setTimeout(() => {
    tvContext.verticalNavInProgress = false
    markListRows()
    callback()
  }, delay)
}

// Nothing has focus and the card it was on is not coming back: take the visible
// card closest to where it was, so the user is never left without a focus ring.
function focusNearestCard() {
  if (getActiveOverlay()) return
  // The form has come in the place of the podcasts, and the control nearest to the one that
  // was chosen can be Submit
  if (isPodcastFormOpen()) {
    focusFirstContentElement()
    return
  }
  const container = findPageScrollContainer()
  const target = container && findNearestControl(container)
  if (!target) return
  rememberGridRow(target)
  target.focus({ preventScroll: true })
  tvContext.lastFocusRect = target.getBoundingClientRect()
}

// The virtualizer may remount cards during scroll, which can drop focus.
// Re-find and re-focus the target card after the scroll settles, and wait a
// little longer if the card is not back yet.
function refocusAfterSettle(targetId, delay = 500, retries = 4) {
  holdNavGuard(() => {
    if (!isFocusLost()) return
    // Prefer the visible instance (stale orphans may share the same ID)
    const matches = targetId ? Array.from(document.querySelectorAll('#' + tvContext.cssEscape(targetId))) : []
    const refound = matches.find((m) => isVisible(m))
    if (refound) {
      refound.focus({ preventScroll: true })
      tvContext.lastFocusRect = refound.getBoundingClientRect()
    } else if (targetId && retries > 0) {
      refocusAfterSettle(targetId, 250, retries - 1)
    } else {
      focusNearestCard()
    }
  }, delay)
}

// Move focus one row up or down. Returns the element that got focus, or null.
function moveVertically(key) {
  // Column-stable structural target first. It resolves the column from the
  // remembered grid position when focus has dropped to <body> during
  // virtualizer churn — exactly when the geometric finder sampled a
  // half-rendered row and collapsed focus to column 1 / the last column.
  // The wrapped grid of the Authors page has a rule of its own, which keeps the column too.
  // Falls through to geometry for grid-exit moves (e.g. ArrowUp to the toolbar)
  // and other pages; a not-yet-mounted target row takes the scroll-and-retry path
  // in handleGridNav.
  const shelfHit = findShelfVerticalTarget(key)
  const target = shelfHit ? shelfHit.card : findWrappedVerticalTarget(key) || findVerticalTarget(key)
  if (!target) return null
  // From the toolbar into the list view: the row, not the Play button below the toolbar's icons
  const next = findListRow(target) || target

  if (shelfHit) {
    tvContext.lastGridIndex = shelfHit.index
    tvContext.lastGridPrefix = shelfHit.prefix
    tvContext.gridIntendedCol = shelfHit.col
  } else if (!isFocusLost() && !findShelfCard(document.activeElement) && !findWrappedCard(document.activeElement)) {
    // Coming into the grid from the toolbar or tab bar is a fresh choice of
    // column, not a hijack
    rememberGridCol(next)
  } else {
    // Geometry fallback: track the row anchor only — NEVER let a fallback
    // (which may land on the engine's hijacked column) overwrite the
    // intended column.
    rememberGridRow(next)
  }
  tvContext.lastVerticalNavAt = Date.now()
  next.focus({ preventScroll: true })
  tvContext.lastFocusRect = next.getBoundingClientRect()
  scrollParentToReveal(next)
  return next
}

export function handleGridNav(event, key) {
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const next = findListRow(document.activeElement) ? findListRowTarget(key) : findHorizontalTarget(key)
    if (next) {
      event.preventDefault()
      rememberGridCol(next)
      next.focus({ preventScroll: true })
      tvContext.lastFocusRect = next.getBoundingClientRect()
      scrollParentToReveal(next)
    } else {
      event.preventDefault()
    }
    return true
  }

  if (key === 'ArrowUp' || key === 'ArrowDown') {
    event.preventDefault()
    // A held Up stops at the first row. Leaving the grid takes a fresh press, so
    // that fast scrolling never runs on into the toolbar and the tab bar.
    if (key === 'ArrowUp' && (isInFirstShelfRow() || isInFirstWrappedRow())) {
      if (tvContext.isKeyRepeat) return true
      // The bars are only a target when the page is at its top, and after quick
      // presses it is still on its way there. Finish that scroll first.
      const container = findPageScrollContainer()
      if (container?.scrollTop > 0) {
        container.scrollTop = 0
        forgetPageScan()
      }
    }
    // Guard: the virtualizer can't remove series/collection/playlist cards
    // (wrong ID prefix) so it re-appends them via appendChild, which briefly
    // detaches the focused element.  Suppress focusout recovery during scroll.
    tvContext.verticalNavInProgress = true
    const next = moveVertically(key)
    if (next) {
      refocusAfterSettle(next.id)
      return true
    }
    // Virtualized rows — scroll to trigger rendering, then retry
    const scrollContainer = findPageScrollContainer()
    if (!scrollContainer) {
      holdNavGuard(() => {}, 0)
      return true
    }
    const scrollAmount = key === 'ArrowDown' ? 240 : -240
    scrollContainer.scrollBy({ top: scrollAmount, behavior: getScrollBehavior() })
    const checkpoint = takeCheckpoint()
    holdNavGuard(() => {
      if (hasPressedKeySince(checkpoint)) return
      const retryTarget = moveVertically(key)
      if (retryTarget) refocusAfterSettle(retryTarget.id)
      else if (isFocusLost()) focusNearestCard()
    }, 500)
    return true
  }

  return false
}
