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

// The same for the wrapped grid of an author's own page.
export function findWrappedCard(el) {
  return el?.closest?.('[data-tv-grid] > *') || null
}

// Controls that go on while OK is held: the jumps in the player, and plus and minus in a
// window. They have no hook of their own, so they are known by their class or icon.
export function isStepControl(el) {
  if (el.closest('#playerControls')) return el.matches('.jump-icon, .next-icon')
  return !!el.closest('body > .modal') && el.tagName === 'BUTTON' && ['add', 'remove'].includes(el.textContent.trim())
}
