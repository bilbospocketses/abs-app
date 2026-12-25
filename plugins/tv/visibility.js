/**
 * TV navigation visibility + focusable-discovery helpers.
 * Pure functions; no module-level state.
 *
 * Extracted from plugins/tv-navigation.js during v1.0.10 refactor.
 */

import { isCheckbox } from './userActivity.js'

const FOCUSABLE_SELECTOR = '[tabindex="0"], button:not([tabindex="-1"]), a[href]:not([tabindex="-1"]):not([aria-hidden="true"]), input, select, textarea, li[tabindex="0"], li[role="option"][tabindex="0"]'

export function centerOf(rect) {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

function isRectVisible(rect, options) {
  if (rect.width <= 0 || rect.height <= 0) return false
  // Reject elements fully off-screen (e.g. translated drawer items).
  // In overlay context we skip this check so long scrollable lists (e.g. sort
  // modal with 13 items in a 70vh-scroll container) stay fully navigable —
  // scrollIntoView on focus brings off-viewport items into view as they activate.
  if (!options.ignoreViewport) {
    if (rect.right < 0 || rect.left > window.innerWidth) return false
    if (rect.bottom < 0 || rect.top > window.innerHeight) return false
  }
  return true
}

function isStyleVisible(el) {
  const style = window.getComputedStyle(el)
  if (style.display === 'none' || style.visibility === 'hidden') return false
  // ui/Checkbox.vue draws its own box around an invisible input
  return style.opacity !== '0' || isCheckbox(el)
}

// The rectangle is tested first: on a long page it rules out nearly every
// element, and reading a computed style costs far more than reading a rect.
export function isVisible(el, options = {}) {
  return isRectVisible(el.getBoundingClientRect(), options) && isStyleVisible(el)
}

export function isSameRow(rectA, rectB) {
  return rectA.bottom > rectB.top && rectA.top < rectB.bottom
}

// Every focusable element with its rect, in DOM order.
export function getFocusableRects(container, options = {}) {
  const root = container || document
  const rects = new Map()
  root.querySelectorAll(FOCUSABLE_SELECTOR).forEach((el) => {
    // Exclude disabled elements (focus() silently fails on them)
    if (el.disabled) return
    // Exclude elements with tabindex="-1" (not intended for D-pad navigation)
    if (el.getAttribute('tabindex') === '-1') return
    // Exclude the checkbox of a row that is a control itself: the row is the stop
    if (isCheckbox(el) && el.parentElement.closest('[tabindex="0"]')) return
    const rect = el.getBoundingClientRect()
    if (!isRectVisible(rect, options) || !isStyleVisible(el)) return
    // Exclude a window that is only sliding out
    if (el.closest('[data-modal-closing]')) return
    // Exclude links inside podcast episode descriptions (RSS feed content
    // with random URLs that aren't meaningful navigation targets on TV)
    if (el.tagName === 'A' && el.closest('.episode-subtitle, .description-container')) return
    rects.set(el, rect)
  })
  return rects
}

export function getAllFocusable(container, options = {}) {
  return Array.from(getFocusableRects(container, options).keys())
}
