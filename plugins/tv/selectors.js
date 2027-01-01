/**
 * Shared DOM-target finders for TV navigation.
 *
 * Single source of truth for the stable data-* hooks that replaced fragile
 * Tailwind utility-class selectors (I5). Maintainer-side class renames no
 * longer break TV nav; the contract is the data-attribute, documented here.
 *
 * Contract (set in Vue components):
 * - [data-tv-target="play-button"]  — the primary Play button on a detail
 *   page (item / episode / playlist / collection). Static attribute.
 * - [data-tv-grid]                 — a wrapping grid whose children are the cards, with
 *   the last row centered (an author's own page).
 * - [data-tv-overlay="side-drawer"] — the side-drawer panel, present ONLY
 *   while the drawer is open (bound to its `show` state in SideDrawer.vue).
 *
 * Set by markHistoryTimes() below while the page is open, not in a Vue component:
 * - [data-tv-target="history-time"] — a time in the listening history.
 */

// Every kind of card a content page can show.
export const CARD_SELECTOR = '[id^="book-card-"], [id^="series-card-"], [id^="collection-card-"], [id^="playlist-card-"], [id^="author-book-"], .author-card-wrapper'

export function findPlayButton() {
  return document.querySelector('[data-tv-target="play-button"]')
}

export function findVisibleSideDrawer() {
  return document.querySelector('[data-tv-overlay="side-drawer"]')
}

// The modal the user sees on top, or null when none is open. Modal.vue and
// FullscreenModal.vue put themselves at the end of <body> while they are open. The store
// flag isModalOpen can't tell: with two of them open, the first to close clears it.
export function findTopModal() {
  return Array.from(document.querySelectorAll('body > .modal')).pop() || null
}

// The audio player, only while it covers the page.
export function findFullscreenPlayer() {
  const player = document.getElementById('streamContainer')
  return player?.classList.contains('fullscreen') ? player : null
}

// The card in a virtualized bookshelf row (LazyBookshelf.vue) that has el in it, or is el.
// The rows of the list view can't take focus, so they don't count.
export function findShelfCard(el) {
  return el?.closest?.('[id^="shelf-"] > [id*="-card-"][tabindex="0"]') || null
}

// The same for the wrapped grids: the one of an author's own page, and the Authors page,
// which has no hook of its own, so its cards are known by their place and their class.
export function findWrappedCard(el) {
  return el?.closest?.('[data-tv-grid] > *, #bookshelf > .flex-wrap > .author-card-wrapper') || null
}

const HISTORY_PATH = /^\/media\/[^/]+\/history\/?$/

export function isHistoryPath(path) {
  return HISTORY_PATH.test(path)
}

// A click on a time in the listening history plays from there, but the page gives the times
// no tabindex. They get it here, so that phones are not affected. The page adds lines
// while it is open, so this runs again before every look for something to focus.
export function markHistoryTimes() {
  if (!isHistoryPath(window.location.pathname)) return
  document.querySelectorAll('#content > .overflow-y-auto > div > div > p:last-child:not([tabindex])').forEach((time) => {
    time.setAttribute('tabindex', '0')
    time.setAttribute('data-tv-target', 'history-time')
  })
}

export function isHistoryTime(el) {
  return !!el?.matches?.('[data-tv-target="history-time"]')
}

export function isFirstHistoryTime(el) {
  return isHistoryTime(el) && el === document.querySelector('[data-tv-target="history-time"]')
}

// The checkbox of Checkbox.vue is the only one in the app. It lies invisible over the box that
// is drawn for it.
export function isCheckbox(el) {
  return !!el?.matches?.('input[type="checkbox"]')
}

// The controls of the bookmark window (BookmarksModal.vue, BookmarkItem.vue): each bookmark with its pencil and its
// bin, the bar for a new one, and the back arrow of the form. None has a hook of its own, so they are known by the id
// of the bookmark, the word of their icon and their place. Other windows have some of these icons too, in other places.
export function findBookmarkControls(modal) {
  const icons = (selector, ...words) => Array.from(modal.querySelectorAll(selector)).filter((icon) => words.includes(icon.textContent.trim()))
  const around = [
    ...icons('.overflow-y-auto > div:last-child > span:first-child', 'add'),
    ...icons('.overflow-y-auto > div > div:first-child > div:first-child > span', 'arrow_back')
  ]
  return [
    ...modal.querySelectorAll('[id^="bookmark-row-"]'),
    ...icons('[id^="bookmark-row-"] > div > span', 'edit', 'delete'),
    ...around.map((icon) => icon.parentElement)
  ]
}

// Controls that go on while OK is held: the jumps in the player, and plus and minus in a
// window. They have no hook of their own, so they are known by their class or icon.
export function isStepControl(el) {
  if (el.closest('#playerControls')) return el.matches('.jump-icon, .next-icon')
  return !!el.closest('body > .modal') && el.tagName === 'BUTTON' && ['add', 'remove'].includes(el.textContent.trim())
}
