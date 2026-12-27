/**
 * Item detail page D-pad handler.
 *
 * When no focusable target exists in the pressed direction, scroll the
 * page so users can browse non-focusable content (cover, metadata,
 * description). When a focusable element scrolls into view, transfer focus.
 *
 * Grid pages (Series, Collections, etc.) skip this — they use the general
 * grid handler which has virtualizer recovery for re-appended cards.
 *
 * Extracted from plugins/tv-navigation.js during v1.0.10 refactor.
 * Returns true if handled, false to fall through.
 */

import { getScrollBehavior, scrollParentToReveal, isGridPage } from '../scrollHelpers.js'
import { findWrappedCard } from '../selectors.js'
import { findNearestControl, findVerticalTarget, findWrappedVerticalTarget, isInFirstGridRow, rememberGridCol } from '../spatialNav.js'
import { isFocusLost, takeCheckpoint, hasNavigatedSince, hasPressedKeySince } from '../userActivity.js'
import { focusAppbar } from './navBarEscape.js'

// An author's own page opens at the top, with focus on the first book. While that book
// is still below the screen, Down scrolls through the biography.
function isAboveBooks(key, itemPage) {
  return key === 'ArrowDown' && isInFirstGridRow() && document.activeElement.getBoundingClientRect().top >= itemPage.getBoundingClientRect().bottom
}

function findTarget(key, itemPage) {
  // With focus on <body> there is nothing to move from (e.g. the Play button was
  // disabled while loading), so pick up the nearest control on screen instead
  if (isFocusLost()) return findNearestControl(itemPage)
  return (!isAboveBooks(key, itemPage) && findWrappedVerticalTarget(key)) || findVerticalTarget(key)
}

function moveTo(target) {
  // Coming into a grid from outside is a fresh choice of column
  if (!isFocusLost() && !findWrappedCard(document.activeElement)) rememberGridCol(target)
  target.focus({ preventScroll: true })
  scrollParentToReveal(target)
}

export function handleItemPage(event, key, activeEl, itemPage) {
  if (isGridPage()) return false
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return false
  event.preventDefault()

  const next = findTarget(key, itemPage)
  if (next) {
    moveTo(next)
    return true
  }
  // Nothing on this page can take focus (e.g. item history): Up at the top still
  // has to reach the appbar
  if (key === 'ArrowUp' && isFocusLost() && itemPage.scrollTop < 50 && focusAppbar()) return true

  // No focusable target — scroll the page and check for newly visible elements
  const startedAboveBooks = isAboveBooks(key, itemPage)
  itemPage.scrollBy({ top: key === 'ArrowDown' ? 150 : -150, behavior: getScrollBehavior() })
  const checkpoint = takeCheckpoint()
  setTimeout(() => {
    // Only the last press looks again. Otherwise every quick press would add a
    // move of its own after the key is released.
    if (hasPressedKeySince(checkpoint) || hasNavigatedSince(checkpoint)) return
    // This press has brought the first row of books onto the screen: show it whole.
    // Going on to the second row takes another press.
    if (startedAboveBooks && isInFirstGridRow() && !isAboveBooks(key, itemPage)) {
      scrollParentToReveal(document.activeElement)
      return
    }
    const retryTarget = findTarget(key, itemPage)
    if (retryTarget) moveTo(retryTarget)
  }, 300)
  return true
}
