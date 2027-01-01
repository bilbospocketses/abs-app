/**
 * Overlay (modal / side-drawer / menu) focus save + restore + navigation.
 *
 * Reads/writes tvContext.focusHistory. Uses getAllFocusable for trap-within-overlay.
 *
 * Extracted from plugins/tv-navigation.js during v1.0.10 refactor.
 */

import { tvContext } from './context.js'
import { getAllFocusable } from './visibility.js'
import { findBookmarkControls, findTopModal, findVisibleSideDrawer } from './selectors.js'
import { isTextField, leaveArrowToCaret, runUnlessUserMoves } from './userActivity.js'

export function saveFocusBeforeOverlay() {
  const active = document.activeElement
  if (active && active !== document.body) {
    tvContext.focusHistory.push(active)
  }
}

export function restoreFocusAfterOverlay() {
  if (tvContext.focusHistory.length === 0) return false
  const previous = tvContext.focusHistory.pop()
  if (!previous || !document.contains(previous)) return false

  // Focus immediately, then re-focus after a short delay to ensure
  // the focus ring renders after the overlay close animation completes
  previous.focus()
  runUnlessUserMoves(() => {
    if (document.activeElement !== previous) {
      previous.focus()
    }
  }, 100)
  return true
}

// Modal items have no tabindex, so that phones are not affected. This runs again before every
// look for something to focus, because a modal can draw its items anew while it is open.
function makeOptionsFocusable(modal) {
  const options = [...modal.querySelectorAll('li[role="option"]'), ...findBookmarkControls(modal)]
  options.forEach((option) => {
    if (!option.hasAttribute('tabindex')) option.setAttribute('tabindex', '0')
  })
}

/**
 * Check if a modal or overlay is currently open.
 * Returns the overlay element if found, null otherwise.
 *
 * Detection methods:
 * 1. Side drawer panel, marked while it is open (it doesn't use the modal system)
 * 2. The last modal in <body>
 */
export function getActiveOverlay() {
  const drawerPanel = findVisibleSideDrawer()
  if (drawerPanel) return drawerPanel

  const modal = findTopModal()
  if (modal) makeOptionsFocusable(modal)
  return modal
}

// Focus the first item of the modal on top that is displayed. offsetWidth, unlike the
// rect, is not 0 while the modal is still growing from scale(0).
export function focusOpenModal() {
  const modal = findTopModal()
  if (!modal) return
  makeOptionsFocusable(modal)
  const first = Array.from(modal.querySelectorAll('[tabindex="0"], button, a, input')).find((el) => el.offsetWidth > 0)
  first?.focus()
}

export function handleOverlayNavigation(event, overlay) {
  const { key } = event
  const active = document.activeElement

  if (key === 'Enter') {
    // The element has its own Enter handler, which ran already. Clicking it as
    // well would run the action twice.
    if (event.defaultPrevented) return
    // In a text field Enter submits the form or opens the keyboard
    if (isTextField(active)) return
    // Trigger a click on the focused element (modal items use @click, not @keydown)
    event.preventDefault()
    active?.click()
    return
  }
  // The text caret moves, not the focus. Up/Down leave the field. Not when it is behind
  // an overlay that is just opening: then the key goes into the overlay.
  if ((key === 'ArrowLeft' || key === 'ArrowRight') && isTextField(active) && overlay.contains(active)) return leaveArrowToCaret(event, active)

  // Inside overlays, include scrolled-off items in the focusable set so long
  // lists (e.g. OrderModal's 13 sort options in a 70vh scroll container) wrap
  // correctly — scrollIntoView below brings the newly-focused item into view.
  const focusables = getAllFocusable(overlay, { ignoreViewport: true })
  const currentIndex = focusables.indexOf(active)

  if (key === 'ArrowDown' || key === 'ArrowRight') {
    event.preventDefault()
    const nextIndex = currentIndex < focusables.length - 1 ? currentIndex + 1 : 0
    focusables[nextIndex]?.focus({ preventScroll: true })
    focusables[nextIndex]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  } else if (key === 'ArrowUp' || key === 'ArrowLeft') {
    event.preventDefault()
    const prevIndex = currentIndex > 0 ? currentIndex - 1 : focusables.length - 1
    focusables[prevIndex]?.focus({ preventScroll: true })
    focusables[prevIndex]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }
}
