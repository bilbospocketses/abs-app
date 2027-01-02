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
 * Set by markPageStops() below while the page is open, not in a Vue component:
 * - [data-tv-target="history-time"] — a time in the listening history.
 * - [data-tv-target="podcast-result"] — a podcast that the search for a new one has found.
 * - [data-tv-target="podcast-back"] — the row that leads from the form for it back to them.
 * - [data-tv-target="list-row"] — a book or podcast in the list view of the Library or a series.
 * - [data-tv-target="download-circle"] — the progress of the running downloads in the top bar.
 * - [data-tv-target="folder-menu"] — the three dots on the page of a local folder.
 * - [data-tv-target="ebook-bar"] — the bar that opens the list of a book's ebook files.
 * - [data-tv-target="clear-queue"] — the X that clears the queue of a podcast's episode downloads.
 */

import { tvContext } from './context.js'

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
// In the list view each shelf has one: the row that markListRows() below has marked.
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
function markHistoryTimes() {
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

// ── The search for a new podcast (pages/bookshelf/add-podcast.vue) ──

export function isPodcastSearchPath() {
  return /^\/bookshelf\/add-podcast\/?$/.test(window.location.pathname)
}

// The form for a podcast has a <form> further down too, for its genres
export function findPodcastSearchField() {
  return isPodcastSearchPath() ? document.querySelector('#bookshelf-wrapper > div > div > form input') : null
}

// The form for a podcast has come in the place of the field and the results
export function isPodcastFormOpen() {
  return isPodcastSearchPath() && !findPodcastSearchField()
}

// The podcasts that were found. The form for one of them comes in the same place, and has fields.
export function findPodcastResults() {
  if (!isPodcastSearchPath()) return []
  return Array.from(document.querySelectorAll('#bookshelf-wrapper > div > .overflow-y-auto > div')).filter((el) => !el.querySelector('input'))
}

function findPodcastBackRow() {
  if (!isPodcastSearchPath()) return null
  const icons = Array.from(document.querySelectorAll('#bookshelf-wrapper > div > div > div > span:first-child'))
  return icons.find((icon) => icon.textContent.trim() === 'arrow_back')?.parentElement
}

// The page covers itself while it waits for the server. A finger can't press anything then,
// and neither may OK.
export function isPodcastSearchBusy() {
  return isPodcastSearchPath() && document.querySelector('#bookshelf-wrapper > div > .absolute:last-child')?.offsetWidth > 0
}

// The results and the row back have a click and no tabindex, like the times in the history.
function markPodcastSearch() {
  const mark = (el, target) => {
    if (!el || el.hasAttribute('tabindex')) return
    el.setAttribute('tabindex', '0')
    el.setAttribute('data-tv-target', target)
  }
  findPodcastResults().forEach((result) => mark(result, 'podcast-result'))
  mark(findPodcastBackRow(), 'podcast-back')
}

export function isPodcastSearchStop(el) {
  return !!el?.matches?.('[data-tv-target="podcast-result"], [data-tv-target="podcast-back"]')
}

// ── The list view of the Library and of a series (LazyListBookCard.vue) ──

// A row has a click and no tabindex, unlike the cards of the grid view. LazyBookshelf draws rows
// while the page scrolls, so this also runs by itself wherever a row is looked for after that.
export function markListRows() {
  document.querySelectorAll('[id^="shelf-"] > [id^="book-card-"]:not([tabindex])').forEach((row) => {
    row.setAttribute('tabindex', '0')
    row.setAttribute('data-tv-target', 'list-row')
  })
}

// The row that has el in it, or is el
export function findListRow(el) {
  return el?.closest?.('[data-tv-target="list-row"]') || null
}

export function isListRow(el) {
  return !!el && el === findListRow(el)
}

// A card of the grid or a row of the list that LazyBookshelf has drawn before the server has sent
// its book. Both hide their cover as long as they have no book, and only then, also for a book
// without a cover. Their text does not tell: a book can have no title and no author.
export function isBookUnsent(el) {
  return !!el?.matches?.('[id^="shelf-"] > [id^="book-card-"]') && el.querySelector('img')?.style.display === 'none'
}

// ── The tabs (BookshelfNavBar.vue), and a list with nothing in it (LazyBookshelf.vue) ──

// The tab of the page that is open, by its path. The router marks it with aria-current, but not when the page was opened by a
// link with a filter. Without a tab for the page it is the first one, Home: the bar shows Playlists only while the library
// has some, and a library of podcasts has no tab for collections.
export function findPageTab() {
  const path = window.location.pathname.replace(/\/$/, '')
  const tabs = Array.from(document.querySelectorAll('#bookshelf-navbar a'))
  return tabs.find((tab) => tab.pathname === path) || tabs[0]
}

// Whether the Library, or the list of playlists or collections, is known to be empty. LazyBookshelf shows its message only
// once the server has answered that there is nothing: not while it waits for the answer, and not when none comes. When a
// filter finds nothing, the message has a button to clear it, and that is no empty Library.
export function isEmptyList() {
  if (!/^\/bookshelf\/(library|playlists|collections)\/?$/.test(window.location.pathname)) return false
  const message = document.querySelector('#bookshelf > div:not([id])')
  return message?.offsetWidth > 0 && !message.querySelector('button')
}

// ── Local Folders (pages/localMedia/folders/index.vue) and the page of one folder (_id.vue) ──

export function isFoldersPage() {
  return /^\/localMedia\/folders\/?$/.test(window.location.pathname)
}

export function findFolderLinks() {
  return Array.from(document.querySelectorAll('#content a[href^="/localMedia/folders/"]'))
}

// The three dots have a click and no tabindex. Without them a folder can't be removed. The internal storage has none.
export function markFolderMenu() {
  if (!/^\/localMedia\/folders\/[^/]+\/?$/.test(window.location.pathname)) return
  const dots = document.querySelector('#content > div > div:first-child > span:last-child:not([tabindex])')
  if (dots?.textContent.trim() !== 'more_vert') return
  dots.setAttribute('tabindex', '0')
  dots.setAttribute('data-tv-target', 'folder-menu')
}

export function findFolderMenu() {
  return document.querySelector('[data-tv-target="folder-menu"]')
}

export function isFolderMenu(el) {
  return !!el && el === findFolderMenu()
}

// ── The ebook files of a book (EbookFilesTable.vue) ──

// The box below the bar. Only the list of ebooks has a button in its rows. It is hidden while it is closed.
function findEbookFiles() {
  return document.querySelector('#item-page table.tracksTable td button')?.closest('table').parentElement || null
}

// The bar has a click and no tabindex, unlike the one of the audio tracks
export function markEbookBar() {
  const bar = findEbookFiles()?.previousElementSibling
  if (!bar || bar.hasAttribute('tabindex')) return
  bar.setAttribute('tabindex', '0')
  bar.setAttribute('data-tv-target', 'ebook-bar')
}

export function isEbookBar(el) {
  return !!el?.matches?.('[data-tv-target="ebook-bar"]')
}

// Whether el is in the list of ebooks while it slides open or shut. Its rows are on their way then, and no stop.
export function isInSlidingEbookFiles(el) {
  const files = el.closest('.slide-enter-active, .slide-leave-active')
  return !!files && files === findEbookFiles()
}

// ── The queue of a podcast's episode downloads (EpisodesTable.vue) ──

// The X in its bar has a click and no tabindex. The bar is only there while episodes wait for the server to download them.
function markClearQueue() {
  const icon = document.querySelector('#item-page .flex-grow + span:not([tabindex])')
  if (icon?.textContent.trim() !== 'close') return
  icon.setAttribute('tabindex', '0')
  icon.setAttribute('data-tv-target', 'clear-queue')
}

export function isClearQueue(el) {
  return !!el?.matches?.('[data-tv-target="clear-queue"]')
}

// ── The running downloads in the top bar (DownloadProgressIndicator.vue) ──

// The circle has a click and no tabindex, and is only there while something downloads. Its number and its progress change
// in the same element, which keeps what it gets here.
function markDownloadCircle() {
  const circle = document.querySelector('#appbar > .flex-grow + div:not([tabindex])')
  if (!circle) return
  circle.setAttribute('tabindex', '0')
  circle.setAttribute('data-tv-target', 'download-circle')
  circle.setAttribute('role', 'button')
  const name = tvContext.store?._vm?.$strings?.HeaderDownloads
  if (name) circle.setAttribute('aria-label', name)
}

export function isDownloadCircle(el) {
  return !!el?.matches?.('[data-tv-target="download-circle"]')
}

// The circle, or when it is gone the control that comes after it in the top bar
export function findDownloadCircleOrNext() {
  markDownloadCircle()
  return Array.from(document.querySelectorAll('#appbar > .flex-grow ~ *')).find((el) => el.matches('[tabindex="0"], button, a[href]') && el.offsetWidth > 0)
}

// On every key press, and before the first control of a page is looked for
export function markPageStops() {
  markClearQueue()
  markDownloadCircle()
  markEbookBar()
  markFolderMenu()
  markHistoryTimes()
  markPodcastSearch()
  markListRows()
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

// The bookmarks in the window on top, in the order of the list. The form for one comes in the place of the list.
export function findBookmarks() {
  return Array.from(findTopModal()?.querySelectorAll('[id^="bookmark-row-"]') || [])
}

// ── The lists of Dropdown.vue (media type, folder) ──

// The list that is open on the page, or null. Its button always says aria-expanded="true", so
// only the list itself tells: it is hidden while it is closed, and has this class of Vue's
// while it fades out.
export function findOpenDropdown() {
  const lists = Array.from(document.querySelectorAll('button[aria-haspopup="listbox"] + ul[role="listbox"]'))
  return lists.find((list) => list.style.display !== 'none' && !list.classList.contains('menu-leave-active')) || null
}

// The option that is chosen already, else the first. Only the text on the button tells which.
export function findChosenOption(list) {
  const options = Array.from(list.querySelectorAll('li[role="option"]'))
  const chosen = list.previousElementSibling.querySelector('span').textContent.trim()
  return options.find((option) => option.textContent.trim() === chosen) || options[0]
}

// ── An open book (components/readers/*.vue) ──

// What Reader.vue draws while a book is open: the only .layout-wrapper with a theme of its own
export function findReader() {
  return document.querySelector('.layout-wrapper[data-theme]')
}

// Its toolbar, only while it is shown. Hidden it is above the edge of the screen.
export function findReaderToolbar() {
  return document.querySelector('.layout-wrapper[data-theme] > .transition-transform.translate-y-0')
}

// The text of a MOBI. It has no pages, and scrolls.
export function findReaderScroller() {
  return document.querySelector('.layout-wrapper[data-theme] > .mobi-ebook-viewer')
}

// The settings of the reader, one control for each: the slider, or the chosen one of the options side by side
export function findSettings(modal) {
  const settings = Array.from(modal.querySelectorAll('.toggle-btn-wrapper, input[type="range"]'))
  return settings.map((setting) => (setting.matches('input') ? setting : setting.querySelector('.toggle-btn.selected') || setting.firstElementChild))
}

// The rows in the window with the info about a comic (ComicReader.vue)
export function findComicInfo(modal) {
  return Array.from(modal.querySelectorAll('.overflow-y-auto > div > p > strong:first-child')).map((name) => name.parentElement.parentElement)
}

// Where the ring begins in a window of the reader: the first setting, the page being read, the first chapter or the first
// row of info. Without any of them, on the button that closes the window.
export function findReaderStart(modal) {
  return findSettings(modal)[0] || modal.querySelector('li.bg-success[role="option"]') || modal.querySelector('li[role="option"], ul a[href]') || findComicInfo(modal)[0] || modal.querySelector('button')
}

// Controls that go on while OK is held: the jumps in the player, and plus and minus in a
// window. They have no hook of their own, so they are known by their class or icon.
export function isStepControl(el) {
  if (el.closest('#playerControls')) return el.matches('.jump-icon, .next-icon')
  return !!el.closest('body > .modal') && el.tagName === 'BUTTON' && ['add', 'remove'].includes(el.textContent.trim())
}
