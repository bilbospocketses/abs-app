/**
 * Overlay (modal / side-drawer / menu) focus save + restore + navigation.
 *
 * Reads/writes tvContext.focusHistory. Uses getAllFocusable for trap-within-overlay.
 *
 * Extracted from plugins/tv-navigation.js during v1.0.10 refactor.
 */

import { tvContext } from './context.js'
import { getAllFocusable } from './visibility.js'
import { findOpenDropdown, findVisibleSideDrawer } from './selectors.js'
import { findNearestControl } from './spatialNav.js'
import { isFocusLost, isTextField, usesHorizontalKeys } from './userActivity.js'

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
  setTimeout(() => {
    if (document.activeElement !== previous) {
      previous.focus()
    }
  }, 100)
  return true
}

// Options have no tabindex, or -1 in a dropdown, so that phones are not affected
function makeOptionsFocusable(list) {
  list.querySelectorAll('li[role="option"]:not([tabindex="0"])').forEach((li) => {
    li.setAttribute('tabindex', '0')
  })
}

/**
 * Check if a modal or overlay is currently open.
 * Returns the overlay element if found, null otherwise.
 *
 * Detection methods:
 * 1. modal-open class on <html> (set by modals-modal base component via Vuex)
 * 2. Side drawer panel without translate-x-64 class (visible drawer)
 * 3. The open option list of a dropdown
 */
export function getActiveOverlay() {
  const dropdown = findOpenDropdown()
  if (dropdown) {
    makeOptionsFocusable(dropdown)
    return dropdown
  }

  // Check for side drawer first (it doesn't use the modal system)
  const drawerPanel = findVisibleSideDrawer()
  if (drawerPanel) return drawerPanel

  // Check for any open modal (the Modal.vue base component adds modal-open to <html>
  // and appends the modal to document.body)
  if (document.documentElement.classList.contains('modal-open')) {
    // Find the visible modal in document.body
    const modals = document.querySelectorAll('body > .modal')
    for (const modal of modals) {
      if (modal.style.opacity !== '0') {
        makeOptionsFocusable(modal)
        return modal
      }
    }
  }

  return null
}

// Whether an ebook covers the page. The store flag alone is not enough: it can be
// left on when the app leaves for the connect page, whose layout has no reader (and
// no #content). The remote must keep working there.
export function isReaderOpen() {
  return !!tvContext.store?.state?.showReader && !!document.getElementById('content')
}

// Focus the first item of the modal on screen: not a hidden one, which can't take
// focus, and a back arrow only if there is nothing else. offsetWidth is the size in the
// layout. The size on screen is still 0 while the modal grows from scale(0).
export function focusOpenModal() {
  const modal = document.querySelector('body > .modal')
  if (!modal) return
  makeOptionsFocusable(modal)
  const controls = Array.from(modal.querySelectorAll('[tabindex="0"], button, a, input')).filter((el) => el.offsetWidth > 0)
  const first = controls.find((el) => !el.matches('[data-tv-target="modal-back"]')) || controls[0]
  first?.focus()
}

// The focused element is gone, but the overlay is still open: its content was
// replaced (list to form and back) or the element was disabled.
export function recoverFocusInOverlay(lostElement) {
  const overlay = getActiveOverlay()
  if (!overlay || !isFocusLost()) return
  if (overlay.contains(lostElement) && tvContext.lostFocusRect) {
    findNearestControl(overlay)?.focus()
    return
  }
  const focusables = getAllFocusable(overlay, { ignoreViewport: true })
  const target = focusables.find(isTextField) || focusables.find((el) => !el.matches('[data-tv-target="modal-back"]'))
  target?.focus()
}

// An overlay with only text in it: Up/Down scroll it
function scrollOverlay(overlay, direction) {
  const scroller = Array.from(overlay.querySelectorAll('*')).find((el) => el.scrollHeight > el.clientHeight + 1 && ['auto', 'scroll'].includes(window.getComputedStyle(el).overflowY))
  scroller?.scrollBy({ top: direction * scroller.clientHeight * 0.6, behavior: 'smooth' })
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
  // The text caret or the slider moves, not the focus. Up/Down leave the field.
  if ((key === 'ArrowLeft' || key === 'ArrowRight') && usesHorizontalKeys(active)) return

  // Inside overlays, include scrolled-off items in the focusable set so long
  // lists (e.g. OrderModal's 13 sort options in a 70vh scroll container) wrap
  // correctly — scrollIntoView below brings the newly-focused item into view.
  const focusables = getAllFocusable(overlay, { ignoreViewport: true })
  const currentIndex = focusables.indexOf(active)

  if (!focusables.length) {
    event.preventDefault()
    if (key === 'ArrowDown') scrollOverlay(overlay, 1)
    else if (key === 'ArrowUp') scrollOverlay(overlay, -1)
    return
  }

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
