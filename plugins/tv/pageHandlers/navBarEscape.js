/**
 * Nav bar escape handler.
 *
 * On any page, when pressing Up and no focusable element exists above
 * within the page content, focus the appbar back button or first appbar
 * element. Handles pages like Account, Stats, Settings where content
 * is inside a scroll container separate from the appbar.
 *
 * In the listening history and the running downloads a held Up stops at the
 * top, as in the grids, and a fresh press goes on to the appbar. The same goes
 * for a playlist or a collection without a single control.
 *
 * Extracted from plugins/tv-navigation.js during v1.0.10 refactor.
 * Returns true if handled, false to fall through.
 */

import { tvContext } from '../context.js'
import { findPageScrollContainer, isDownloadingPage, isGroupPage } from '../scrollHelpers.js'
import { isFirstHistoryTime, isHistoryPath } from '../selectors.js'
import { findNearestControl, findVerticalTarget } from '../spatialNav.js'
import { isFocusLost } from '../userActivity.js'

function focusAppbar() {
  const appbarFocusable = document.getElementById('appbar')?.querySelector('a[tabindex="0"], button, a[href]:not([tabindex="-1"])')
  appbarFocusable?.focus({ preventScroll: true })
  return !!appbarFocusable
}

// The running downloads never have a control. An empty history, playlist or collection has
// none, but one with a control further down the page does.
function hasNoControl(pageContainer) {
  if (isDownloadingPage()) return true
  return (isHistoryPath(window.location.pathname) || isGroupPage()) && !findNearestControl(pageContainer, { ignoreViewport: true })
}

export function handleNavBarEscape(event, key, activeEl) {
  if (key !== 'ArrowUp') return false

  const pageContainer = findPageScrollContainer()
  if (!pageContainer) return false

  // With nothing to focus it is the page that is at its top
  if (isFirstHistoryTime(activeEl) || (isFocusLost() && pageContainer.scrollTop < 1 && hasNoControl(pageContainer))) {
    event.preventDefault()
    if (tvContext.isKeyRepeat) return true
    pageContainer.scrollTop = 0 // it can still be on its way there
    return focusAppbar()
  }

  if (isFocusLost()) return false
  if (!pageContainer.contains(activeEl) || activeEl.closest('#appbar')) return false

  const next = findVerticalTarget(key)
  // Only escape to appbar if there's truly no target above at all.
  // If there IS a target outside the container (e.g. bookshelf-navbar),
  // let the normal handlers deal with it.
  if (next) return false
  if (pageContainer.scrollTop >= 50) return false

  event.preventDefault()
  return focusAppbar()
}
