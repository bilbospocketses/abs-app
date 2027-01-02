/**
 * Overlay (modal / side-drawer / menu) focus save + restore + navigation.
 *
 * Reads/writes tvContext.focusHistory. Uses getAllFocusable for trap-within-overlay.
 *
 * Extracted from plugins/tv-navigation.js during v1.0.10 refactor.
 */

import { tvContext } from './context.js'
import { getAllFocusable } from './visibility.js'
import { findBookmarkControls, findBookmarks, findChosenOption, findComicInfo, findFullscreenPlayer, findOpenDropdown, findReader, findTopModal, findVisibleSideDrawer } from './selectors.js'
import { isTextField, leaveArrowToCaret, runUnlessUserMoves } from './userActivity.js'

// The flag alone is not enough: only the default layout has a reader that can show the book
export function isReaderOpen() {
  return tvContext.store.state.showReader && !!findReader()
}

// An open book has the remote, and the page behind it must not get the focus. The fullscreen player lies over the book.
export function isReading() {
  return isReaderOpen() && !findFullscreenPlayer()
}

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
export function makeOptionsFocusable(modal) {
  const options = [...modal.querySelectorAll('li[role="option"]'), ...findBookmarkControls(modal), ...(isReading() ? findComicInfo(modal) : [])]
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
 * 3. The list of a dropdown that is open on the page
 */
export function getActiveOverlay() {
  const drawerPanel = findVisibleSideDrawer()
  if (drawerPanel) return drawerPanel

  const overlay = findTopModal() || findOpenDropdown()
  if (overlay) makeOptionsFocusable(overlay)
  return overlay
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

// The bookmark that the ring was on last: its id, which holds its time, and its number in the list. The list is drawn
// anew when a bookmark is deleted, and when the form closes. The form keeps this place, the green bar has none.
let bookmarkPlace = null
export function noteBookmarkPlace(el) {
  const bookmarks = findBookmarks()
  if (!bookmarks.length) return
  const index = bookmarks.findIndex((bookmark) => bookmark.contains(el))
  bookmarkPlace = index < 0 ? null : { id: bookmarks[index].id, index }
}

// Puts the focus on the same bookmark again, or if it is gone on the one that stands in its place, or else on the last.
// Returns false in every other window, and when there is no such place.
export function focusBookmarkPlace() {
  const bookmarks = findBookmarks()
  if (!bookmarks.length || !bookmarkPlace) return false
  const { id, index } = bookmarkPlace
  const bookmark = bookmarks.find((b) => b.id === id) || bookmarks[Math.min(index, bookmarks.length - 1)]
  makeOptionsFocusable(findTopModal())
  bookmark.focus({ preventScroll: true })
  bookmark.scrollIntoView({ block: 'nearest' })
  return true
}

// The list of a dropdown lies in the page, and can begin near its lower edge. An empty one has
// nothing to focus, so the ring stays on its button.
export function enterDropdown(list) {
  makeOptionsFocusable(list)
  list.scrollIntoView({ block: 'nearest' })
  const option = findChosenOption(list)
  option?.focus({ preventScroll: true })
  option?.scrollIntoView({ block: 'nearest' })
}

// The list has closed, and its button gets the focus back, unless a click has put it on another
// control. A click on nothing puts it on <body> or <html>, which are around the list. The list
// fades out, and until it is gone the arrows must not find its options.
export function leaveDropdown(list) {
  const active = document.activeElement
  if (list.contains(active) || active?.contains(list)) list.previousElementSibling.focus()
  list.querySelectorAll('li[role="option"]').forEach((option) => option.removeAttribute('tabindex'))
}

// A dropdown closes its list on a click beside it, or on a touch if the device has touch. Its
// button would close it too, but not while the form is being sent: then it is disabled.
export function closeDropdown() {
  for (const type of ['click', 'touchstart']) document.documentElement.dispatchEvent(new Event(type))
}

// stops: what the arrows go through, if it is not everything that can have the focus
export function handleOverlayNavigation(event, overlay, stops) {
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
  const focusables = stops || getAllFocusable(overlay, { ignoreViewport: true })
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
