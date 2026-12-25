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
 * - [data-tv-target="checkbox"]     — the visible box of ui/Checkbox.vue, for
 *   the focus ring (assets/css/tv-focus.css).
 * - [data-tv-target="modal-back"]   — a back arrow inside a modal. Reachable, but
 *   never the first control to get focus (focusOpenModal, recoverFocusInOverlay).
 * - [data-tv-repeat]               — a control that acts again and again while
 *   Enter is held. Without it, a held Enter acts once.
 * - [data-tv-grid]                 — a wrapping grid whose children are the cards, with
 *   the last row centered (Authors, an author's own page).
 * - [data-tv-overlay="side-drawer"] — the side-drawer panel, present ONLY
 *   while the drawer is open (bound to its `show` state in SideDrawer.vue).
 * - [data-tv-overlay="dropdown"]    — the option list of a dropdown, present
 *   ONLY while it is open (components/ui/Dropdown.vue, MultiSelect.vue).
 * - [data-modal-closing]           — a modal that is only sliding out. Set by
 *   mixins/modalState.js, which also moves every open modal to the end of <body>.
 */

// Every kind of card a content page can show.
export const CARD_SELECTOR = '[id^="book-card-"], [id^="series-card-"], [id^="collection-card-"], [id^="playlist-card-"], [id^="author-book-"], .author-card-wrapper'

export function findPlayButton() {
  return document.querySelector('[data-tv-target="play-button"]')
}

export function findVisibleSideDrawer() {
  return document.querySelector('[data-tv-overlay="side-drawer"]')
}

export function findOpenDropdown() {
  return document.querySelector('[data-tv-overlay="dropdown"]')
}

// The modal the user sees on top, or null when none is open.
export function findTopModal() {
  return Array.from(document.querySelectorAll('body > .modal:not([data-modal-closing])')).pop() || null
}

// The audio player, only while it covers the page.
export function findFullscreenPlayer() {
  const player = document.getElementById('streamContainer')
  return player?.classList.contains('fullscreen') ? player : null
}

// The card that holds el (or el itself) in a bookshelf row. A list-view card has
// its own play button inside, so focus can be in a card without being on it.
export function findShelfCard(el) {
  return el?.closest?.('[id^="shelf-"] > [id*="-card-"]') || null
}

// The same for the wrapped grids of the author pages.
export function findWrappedCard(el) {
  return el?.closest?.('[data-tv-grid] > *') || null
}
