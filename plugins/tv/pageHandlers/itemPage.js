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
import { findNearestControl, findVerticalTarget } from '../spatialNav.js'
import { isFocusLost, takeCheckpoint, hasNavigatedSince, hasPressedKeySince } from '../userActivity.js'
import { focusAppbar } from './navBarEscape.js'

export function handleItemPage(event, key, activeEl, itemPage) {
  if (isGridPage()) return false
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return false
  event.preventDefault()

  // With focus on <body> there is nothing to move from (e.g. the Play button was
  // disabled while loading), so pick up the nearest control on screen instead
  const findTarget = () => (isFocusLost() ? findNearestControl(itemPage) : findVerticalTarget(key))

  const next = findTarget()
  if (next) {
    next.focus({ preventScroll: true })
    scrollParentToReveal(next)
    return true
  }
  // Nothing on this page can take focus (e.g. item history): Up at the top still
  // has to reach the appbar
  if (key === 'ArrowUp' && isFocusLost() && itemPage.scrollTop < 50 && focusAppbar()) return true

  // No focusable target — scroll the page and check for newly visible elements
  itemPage.scrollBy({ top: key === 'ArrowDown' ? 150 : -150, behavior: getScrollBehavior() })
  const checkpoint = takeCheckpoint()
  setTimeout(() => {
    // Only the last press looks again. Otherwise every quick press would add a
    // move of its own after the key is released.
    if (hasPressedKeySince(checkpoint) || hasNavigatedSince(checkpoint)) return
    const retryTarget = findTarget()
    if (retryTarget) {
      retryTarget.focus({ preventScroll: true })
      scrollParentToReveal(retryTarget)
    }
  }, 300)
  return true
}
