/**
 * Spatial D-pad target finders.
 *
 * Beam-model navigation: horizontal stays in row at edges; vertical finds
 * nearest element in the next row.
 *
 * Reads tvContext.lastFocusRect to maintain column when focus is briefly
 * lost during virtualizer card detach/reattach cycles, and
 * tvContext.lostFocusRect to find a control near one that disappeared.
 *
 * Extracted from plugins/tv-navigation.js during v1.0.10 refactor.
 */

import { tvContext } from './context.js'
import { centerOf, isSameRow, getFocusableRects } from './visibility.js'
import { findPageScrollContainer } from './scrollHelpers.js'
import { findListRow, findShelfCard, findWrappedCard, markListRows } from './selectors.js'
import { isFocusLost } from './userActivity.js'

// Several handlers can look for a target during one key press. Scanning a long
// page is the expensive part, so they share one scan: inside runWithPageScan
// the first lookup scans and the rest reuse it. Lookups from timers always scan
// afresh, because the page has scrolled since.
let pageScan = null
let sharePageScan = false

export function runWithPageScan(handleKey) {
  sharePageScan = true
  try {
    handleKey()
  } finally {
    sharePageScan = false
    pageScan = null
  }
}

// The page was scrolled during this key press: the next lookup scans again.
export function forgetPageScan() {
  pageScan = null
}

function scanPage() {
  if (!sharePageScan) return getFocusableRects()
  if (!pageScan) pageScan = getFocusableRects()
  return pageScan
}

export function findHorizontalTarget(direction) {
  const current = document.activeElement
  if (!current) return null

  const currentRect = current.getBoundingClientRect()
  const goingRight = direction === 'ArrowRight'

  // Exclude player controls from page navigation (player has its own handler)
  const playerContainer = document.getElementById('streamContainer')
  const currentInPlayer = playerContainer?.contains(current)

  // Snapshot every candidate's rect ONCE. getBoundingClientRect forces a
  // synchronous layout; calling it inside the filter + sort comparator below
  // (once per candidate, O(n log n) in the sort) thrashes layout on every
  // keypress. Reading from the Map instead collapses that to one reflow per
  // focusable. The Map lives for one key press at most (I4).
  const rectMap = scanPage()
  const focusables = Array.from(rectMap.keys())

  const candidates = focusables.filter((el) => {
    if (el === current) return false
    // Don't navigate between player and page content via horizontal nav
    if (!currentInPlayer && playerContainer?.contains(el)) return false
    if (currentInPlayer && !playerContainer?.contains(el)) return false
    const rect = rectMap.get(el)
    if (!isSameRow(currentRect, rect)) return false
    return goingRight ? rect.left > currentRect.left : rect.right < currentRect.right
  })

  if (candidates.length === 0) return null

  candidates.sort((a, b) => {
    const aRect = rectMap.get(a)
    const bRect = rectMap.get(b)
    const aDist = goingRight ? aRect.left - currentRect.left : currentRect.right - aRect.right
    const bDist = goingRight ? bRect.left - currentRect.left : currentRect.right - bRect.right
    return aDist - bDist
  })

  return candidates[0]
}

// Left and Right in the list view: from a row to its Play button, if it has one, and back. The
// geometry above can't do the way back, because the row reaches beyond the button on both sides.
export function findListRowTarget(direction) {
  const current = document.activeElement
  const row = findListRow(current)
  if (direction === 'ArrowRight') return current === row ? row.querySelector('button') : null
  return current === row ? null : row
}

export function findVerticalTarget(direction) {
  const current = document.activeElement
  if (!current) return null

  // When the virtualizer detaches the focused card during rapid scrolling,
  // focus falls to body. Use the last known card position to maintain column.
  const focusLost = !current || current === document.body
  const currentRect = focusLost && tvContext.lastFocusRect ? tvContext.lastFocusRect : current.getBoundingClientRect()
  const currentCenter = centerOf(currentRect)
  const goingDown = direction === 'ArrowDown'

  // If focus is lost and we have no saved position, we can't navigate
  if (focusLost && !tvContext.lastFocusRect) return null

  // Find the scrollable container the current element lives in
  const scrollContainer = findPageScrollContainer(focusLost ? null : current)
  const isInScrollable = !focusLost && scrollContainer?.contains(current)
  const scrollContainerTop = isInScrollable ? scrollContainer.getBoundingClientRect().top : 0

  // Exclude player controls from page navigation (player has its own handler)
  const playerContainer = document.getElementById('streamContainer')
  const currentInPlayer = !focusLost && playerContainer?.contains(current)

  // Snapshot every candidate's rect ONCE — see findHorizontalTarget (I4).
  const rectMap = scanPage()
  const focusables = Array.from(rectMap.keys())

  const candidates = focusables.filter((el) => {
    if (el === current) return false
    // Don't navigate between player and page content via generic vertical nav.
    // The player entry/exit is handled explicitly in handleKeyDown.
    if (!currentInPlayer && playerContainer?.contains(el)) return false
    if (currentInPlayer && !playerContainer?.contains(el)) return false
    const rect = rectMap.get(el)
    if (isSameRow(currentRect, rect)) return false
    const center = centerOf(rect)
    const isCorrectDirection = goingDown ? center.y > currentCenter.y : center.y < currentCenter.y
    if (!isCorrectDirection) return false

    // When navigating up from inside a scrollable area, only allow jumping
    // to elements outside it (e.g. nav bar) if scrolled to the very top
    if (isInScrollable && !goingDown && !scrollContainer.contains(el)) {
      if (scrollContainer.scrollTop > 50) return false
    }
    // Down through a long text scrolls the current element away above the app bar,
    // which must not make the app bar the next target "below" it
    if (isInScrollable && goingDown && rect.bottom <= scrollContainerTop) return false

    return true
  })

  if (candidates.length === 0) return null

  // Find the nearest row, then closest element horizontally
  candidates.sort((a, b) => {
    const aDy = Math.abs(centerOf(rectMap.get(a)).y - currentCenter.y)
    const bDy = Math.abs(centerOf(rectMap.get(b)).y - currentCenter.y)
    return aDy - bDy
  })

  const nearestRect = rectMap.get(candidates[0])
  const nearestRow = candidates.filter((el) => isSameRow(nearestRect, rectMap.get(el)))

  nearestRow.sort((a, b) => {
    const aDx = Math.abs(centerOf(rectMap.get(a)).x - currentCenter.x)
    const bDx = Math.abs(centerOf(rectMap.get(b)).x - currentCenter.x)
    return aDx - bDx
  })

  return nearestRow[0]
}

/**
 * The visible control in container closest to where focus was lost, first in the
 * same row, or closest to the top-left corner when that is not known. Used when focus is on <body>,
 * where there is no current element to move from. With ignoreViewport, controls that
 * are scrolled out of view count as well.
 */
export function findNearestControl(container, options = {}) {
  const bounds = container.getBoundingClientRect()
  const from = tvContext.lostFocusRect || { left: bounds.left, right: bounds.left, top: bounds.top, bottom: bounds.top }

  let nearest = null
  let nearestDistance = Infinity
  let nearestInRow = false
  const rects = options.ignoreViewport ? getFocusableRects(container, options) : scanPage()
  rects.forEach((rect, el) => {
    if (!container.contains(el)) return
    if (!options.ignoreViewport && (rect.bottom <= bounds.top || rect.top >= bounds.bottom)) return
    // Gap between the two boxes, so a wide button's neighbor counts as close
    const gapX = Math.max(0, rect.left - from.right, from.left - rect.right)
    const gapY = Math.max(0, rect.top - from.bottom, from.top - rect.bottom)
    const distance = Math.hypot(gapX, gapY)
    const inRow = isSameRow(from, rect)
    if (inRow === nearestInRow ? distance < nearestDistance : inRow) {
      nearestDistance = distance
      nearestInRow = inRow
      nearest = el
    }
  })
  return nearest
}

/**
 * Column-stable grid vertical target — immune to the native TV focus engine.
 *
 * Root problem: the LazyBookshelf virtualizer `el.remove()`s the focused card
 * mid-scroll, and the native Android-TV focus engine then re-homes focus to an
 * edge column (deterministically the last). Reading the column from wherever
 * focus currently is (live `activeElement`) therefore drifts to that edge.
 *
 * Fix: take the ROW from where focus actually is (so we follow the scroll), but
 * the COLUMN from tvContext.gridIntendedCol — the user's chosen column, set only
 * on Left/Right + first focus, never from live focus — and re-assert it every
 * press. The target is then `(row ± 1) * itemsPerRow + intendedCol`, focused by
 * id, so a native hijack to the last column is undone on the very next keypress.
 *
 * The remembered card only stands in for focus that fell to <body>. When focus is
 * on a real element outside the grid (toolbar, tab bar), the move starts there.
 *
 * Returns `{ card, index, col, prefix }` on a hit, or null (not on a shelf grid /
 * nothing remembered / past the first row / target not mounted) — caller falls
 * back to geometry or its scroll-and-retry.
 */
export function findShelfVerticalTarget(direction) {
  const liveCard = findShelfCard(document.activeElement)
  if (!liveCard && !isFocusLost()) return null

  let index
  let prefix
  if (liveCard) {
    const m = liveCard.id.match(/^(.*-card-)(\d+)$/)
    if (!m) return null
    prefix = m[1]
    index = parseInt(m[2], 10)
  } else if (tvContext.lastGridIndex != null && tvContext.lastGridPrefix) {
    index = tvContext.lastGridIndex
    prefix = tvContext.lastGridPrefix
  } else {
    return null
  }
  if (Number.isNaN(index) || !prefix) return null

  const itemsPerRow = gridItemsPerRow()
  if (!itemsPerRow) return null

  // ROW follows where focus actually is (so we track the scroll, even after a
  // native hijack); COLUMN is the sticky intended column — immune to the
  // engine's edge-column hijack. Before any Left/Right has set an intended
  // column, derive it once from the live card.
  const currentRow = Math.floor(index / itemsPerRow)
  const intendedCol = tvContext.gridIntendedCol != null ? tvContext.gridIntendedCol : index % itemsPerRow

  const targetRow = direction === 'ArrowDown' ? currentRow + 1 : currentRow - 1
  if (targetRow < 0) return null

  showShelfRow(targetRow)
  let targetIndex = targetRow * itemsPerRow + intendedCol
  let targetCard = document.getElementById(prefix + targetIndex)
  if (!targetCard) {
    // A last row too short for this column: take its last card. The intended column
    // stays, so Up goes back to it.
    const lastIndex = findLastIndexInRow(targetRow, prefix)
    if (lastIndex === null || lastIndex > targetIndex) return null // no such row, or it is not mounted — caller handles it
    targetIndex = lastIndex
    targetCard = document.getElementById(prefix + lastIndex)
  }

  return { card: targetCard, index: targetIndex, col: intendedCol, prefix }
}

// LazyBookshelf only has the rows on screen mounted, and it hears about a scroll
// once per drawn frame. The row above is never mounted: a focused card sits at the
// top of the container, just past the edge of the row above it. The row below can
// be missing too when a held key on a slow TV sends several presses per frame.
// So bring the edge of the row into view and tell LazyBookshelf at once. Then there
// is a card to move focus to, and scrollParentToReveal scrolls the rest of the way.
// The row focus is on now stays mounted: it is the neighbor of the new one.
// Series, collection and playlist cards stay on the page when they scroll out of view,
// but LazyBookshelf takes them off and puts them back when they return, and that drops
// the focus. So this has to happen before focus moves there, card or no card.
function showShelfRow(row) {
  const shelf = document.getElementById('shelf-' + row)
  const container = document.getElementById('bookshelf-wrapper')
  if (!shelf || !container) return
  const shelfRect = shelf.getBoundingClientRect()
  const containerRect = container.getBoundingClientRect()
  if (shelfRect.bottom <= containerRect.top) container.scrollTop += shelfRect.bottom - containerRect.top - 1
  else if (shelfRect.top >= containerRect.bottom) container.scrollTop += shelfRect.top - containerRect.bottom + 1
  container.dispatchEvent(new Event('scroll'))
  markListRows()
}

function findLastIndexInRow(row, prefix) {
  const indexes = Array.from(document.querySelectorAll(`#shelf-${row} > [id^="${prefix}"]`)).map((card) => parseInt(card.id.slice(prefix.length), 10))
  return indexes.length ? Math.max(...indexes) : null
}

// The card above or below in a wrapped grid (the Authors page, an author's own page), or null
// at the first and the last row. All its cards are on the page, so the rows come from
// the layout and not from what is on screen: during a smooth scroll the next row can
// still be out of view. The last row is centered, so its cards are not in the columns
// of the other rows, and the column is remembered as a position.
export function findWrappedVerticalTarget(direction) {
  const current = findWrappedCard(document.activeElement)
  if (!current) return null
  const from = current.offsetTop
  const beyond = Array.from(current.parentElement.children).filter((card) => (direction === 'ArrowDown' ? card.offsetTop > from : card.offsetTop < from))
  if (!beyond.length) return null

  const nearest = (cards, distance) => cards.reduce((best, card) => (distance(card) < distance(best) ? card : best))
  const rowTop = nearest(beyond, (card) => Math.abs(card.offsetTop - from)).offsetTop
  if (tvContext.gridIntendedX == null) tvContext.gridIntendedX = middleOf(current)
  return nearest(beyond.filter((card) => card.offsetTop === rowTop), (card) => Math.abs(middleOf(card) - tvContext.gridIntendedX))
}

function middleOf(card) {
  return card.offsetLeft + card.offsetWidth / 2
}

export function isInFirstShelfRow() {
  return findShelfCard(document.activeElement)?.parentElement.id === 'shelf-0'
}

export function isInFirstWrappedRow() {
  const card = findWrappedCard(document.activeElement)
  return !!card && card.offsetTop === card.parentElement.firstElementChild.offsetTop
}

// Record a focused card's column as the INTENDED column (plus index + prefix).
// Called on Left/Right and on entering the grid from the toolbar or tab bar —
// deliberate column choices — so gridIntendedCol tracks user intent and is
// never set from a native hijack. In a wrapped grid the column is a position.
export function rememberGridCol(card) {
  const wrappedCard = findWrappedCard(card)
  if (wrappedCard) tvContext.gridIntendedX = middleOf(wrappedCard)
  if (!card || !card.id) return
  const m = card.id.match(/^(.*-card-)(\d+)$/)
  if (!m) return
  if (!findShelfCard(card)) return
  const epp = gridItemsPerRow()
  if (!epp) return
  tvContext.lastGridPrefix = m[1]
  tvContext.lastGridIndex = parseInt(m[2], 10)
  tvContext.gridIntendedCol = tvContext.lastGridIndex % epp
}

// Record only a card's index + prefix — the ROW anchor — WITHOUT touching
// gridIntendedCol. Used on the vertical geometry fallback, where focus may land
// on the engine's hijacked column: we must follow the row but must NOT let that
// wrong column overwrite the user's intended column (doing so poisoned the
// intended column, so the correction poll treated the hijacked column as
// "correct" and never fired).
export function rememberGridRow(card) {
  if (!card || !card.id) return
  const m = card.id.match(/^(.*-card-)(\d+)$/)
  if (!m) return
  tvContext.lastGridPrefix = m[1]
  tvContext.lastGridIndex = parseInt(m[2], 10)
}

// Items per grid row (entitiesPerShelf), read off the fullest row that is mounted
// right now. The row focus is on can't be trusted: the last row is often short.
// Kept as a monotonic max so a moment with only partly mounted rows never shrinks
// it. Cached on tvContext; reset on route change and when the content changes.
function gridItemsPerRow() {
  const counts = new Map()
  document.querySelectorAll('[id^="shelf-"] > [tabindex="0"]').forEach((card) => {
    const count = (counts.get(card.parentElement) || 0) + 1
    counts.set(card.parentElement, count)
    if (count > (tvContext.gridItemsPerRow || 0)) tvContext.gridItemsPerRow = count
  })
  return tvContext.gridItemsPerRow || 0
}

// Forget everything known about the grid's shape and the user's place in it.
export function resetGridMemory() {
  tvContext.lastFocusRect = null
  tvContext.lastGridIndex = null
  tvContext.lastGridPrefix = null
  tvContext.gridItemsPerRow = null
  tvContext.gridIntendedCol = null
  tvContext.gridIntendedX = null
  tvContext.lastVerticalNavAt = 0
  clearInterval(tvContext.gridCorrectionInterval)
  tvContext.gridCorrectionInterval = null
}
