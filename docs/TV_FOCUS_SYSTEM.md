# TV Focus System — Technical Reference

This document describes the D-pad focus management system for Android TV, implemented in the `plugins/tv/` module suite (split from the former monolithic `plugins/tv-navigation.js` in v1.0.10). It is intended for developers working on the TV navigation PR or extending TV support.

> **Module map:** the `plugins/tv/` suite is summarized in `CHANGELOG.md` under `[1.0.10]` (the v1.0.10 monolith split) and `[Unreleased]` (the v1.0.11 `selectors.js` addition + the I4 perf / I5 selector work). Function-to-module references below are current as of the v1.0.11 bundle.

---

## Architecture Overview

The focus system has three core layers, plus a slim dispatcher and a listener/watcher layer:

1. **Spatial Navigation** (`plugins/tv/spatialNav.js`) — `findVerticalTarget()` / `findHorizontalTarget()` pick the nearest focusable element in the pressed direction using bounding-rect geometry. Each finder snapshots every candidate's rect once per keypress into an ephemeral `Map` to avoid repeated forced reflows (see *Spatial nav rect caching* below).
2. **Fingerprint Restore** (`plugins/tv/focusMemory.js`) — `getElementFingerprint()` / `restoreFromFingerprint()` save and restore focus position across router navigations (Back button).
3. **Overlay Focus Trapping** (`plugins/tv/overlayFocus.js`) — `handleOverlayNavigation()` / `getActiveOverlay()` trap D-pad navigation inside modals, drawers and open dropdown lists, with a focus-history stack (`tvContext.focusHistory`) for open/close restore.

The Nuxt plugin entry + the slim key dispatcher live in `plugins/tv/index.js`; router hooks, player/overlay watchers, the focus-out recovery handler, and the eventBus subscribers are all registered by `registerAllTvListeners()` in `plugins/tv/listeners.js`. Shared singleton state lives in `plugins/tv/context.js` (the `tvContext` object).

All TV behavior is gated behind the `android-tv` CSS class on `<html>` (injected by `MainActivity.kt` at `WebViewClient.onPageStarted` via a Capacitor `WebViewListener`, with a `webView.post` backup; `plugins/tv/index.js` looks for it for ~5s and also sets it itself when the store or the device data says that this is a TV, because an injected class can miss the page on a cold start) or the `isAndroidTv` Vuex state.

### Spatial nav rect caching (I4, v1.0.11)

`getBoundingClientRect()` forces a synchronous layout. The two finders in `spatialNav.js` previously called it once per candidate *inside* their `filter` and `sort` comparators — O(n log n) forced reflows on every D-pad press, measurable input lag on low-power TV hardware (Chromecast with Google TV, Fire TV Stick). As of the v1.0.11 bundle, each finder snapshots every candidate's rect once into an ephemeral per-call `Map` and reads from the Map thereafter (one reflow per focusable; the Map is per-keypress, so no invalidation is needed). `restoreFromFingerprint()` in `focusMemory.js` applies the same idea — it hoists the invariant scroll-container rect out of its non-unique-ID position-match loop.

The rects are read before any computed style (`getFocusableRects()` in `visibility.js`): on a long page nearly everything is off screen, and the rect rules those elements out without a style read. All lookups made during one key press share one scan (`runWithPageScan()` in `spatialNav.js`). Lookups made from timers scan afresh.

### The key listeners

- `handleKeyDownCapture` runs in the capture phase, before any element's own key handler. With the fullscreen player open and focus outside it, it swallows arrows and Enter and puts focus on the player's `.play-btn`, so the covered page never reacts. While a modal or the drawer is opening and focus is still behind it, Enter does nothing and an arrow goes into it. It drops the repeats of a held Enter (see below), and an Enter on a book of the Library or of a series that the server has not sent yet (`isBookUnsent()` in `selectors.js`), whose click would open a page without a book. It also counts key presses (see *Who has the focus* below). While an ebook is open it hands the key to `handleReaderKey()` instead (see *Ebook Reader* below).
- `handleKeyDown` runs in the bubble phase and does the navigation. In a text field Left/Right (the caret) and Enter (submit, keyboard) are left to the browser. With the caret at the edge of the text Left/Right do nothing (`leaveArrowToCaret()` in `userActivity.js`), because there the browser would move the focus. Up/Down leave the field. On a page, Enter on a checkbox, on a time in the listening history or on a row of the list view becomes a click. In an overlay Enter becomes a click, unless the element's own Enter handler has already handled the event (`event.defaultPrevented`).
- `noteKeyUp` (`userActivity.js`) runs on `keyup` and when the window loses the focus (`blur`). It ends a hold (see below).

### A held Enter

A held button on a remote sends the key again and again. One press is one action, so every repeated Enter is dropped (`tvContext.isKeyRepeat`: a keydown of a key that has not come up yet, because Android's WebView never sets `event.repeat`), with two exceptions: text fields, and the controls that `isStepControl()` (`selectors.js`) knows, which are plus and minus in a window and the jump and chapter buttons of the player. Repeats count only while focus is still where Enter went down (`repeatsWhileHeld()` in `userActivity.js`), so a held OK never presses a control that the ring has just moved to.

### Who has the focus: checkpoints

Many focus moves happen on a timer: the refocus poll, the fingerprint restore, scroll-and-retry. Each takes a checkpoint when it starts (`takeCheckpoint()` in `userActivity.js`) and checks it before it acts. Any new timer that moves focus should do the same; `runUnlessUserMoves(action, delay)` does both for a single delayed move.

| What happened since | Effect |
|---|---|
| The route changed | Every pending focus move of the old page stops |
| The user pressed a key and is on a real element | The poll and the restore stop, focus stays where the user put it |
| The user moved right after a window, the side menu or the player opened or closed | Focus is no longer taken to its usual place there |
| The user pressed a key but focus is on `<body>` | The poll and the restore go on: there is nothing to take away |
| A modal is open | The poll and the restore stop |
| The drawer or the fullscreen player is open, or a text field has focus | The poll stops |
| Content arrived late, but the user has pressed arrows since the Enter that asked for it | The poll does not start moving focus |
| A server event reports new content while the user is on a card that is still there | The user stays on the card |

---

## Stable Selector Hooks (`data-*` contract, I5)

TV overlay/target detection uses dedicated `data-*` attributes rather than Tailwind utility-class selectors, so maintainer-side class renames don't silently break D-pad navigation. Resolved through `plugins/tv/selectors.js` (single source of truth):

| Hook | Set on | Read by |
|---|---|---|
| `data-tv-overlay="side-drawer"` | side-drawer panel in `components/app/SideDrawer.vue` (bound to `show` — present only while open) | `findVisibleSideDrawer()` → `getActiveOverlay()` (`overlayFocus.js`) + drawer-open watcher (`listeners.js`) |
| `data-tv-grid` | the wrapping grid of books in `pages/author/_id.vue`; its children are the cards | `findWrappedCard()` → `findWrappedVerticalTarget()` (`spatialNav.js`) |
| none: `#bookshelf > .flex-wrap > .author-card-wrapper` | the cards of the Authors page (`pages/bookshelf/authors.vue`), which is upstream's and has no hook of its own | `findWrappedCard()`, as above |
| none: `#bookshelf-wrapper > div > .overflow-y-auto` with something in it | the results of the search for a new podcast and the form for one (`pages/bookshelf/add-podcast.vue`), which are upstream's | `findPodcastArea()` → `findPageScrollContainer()` (`scrollHelpers.js`) |
| none: the search field, the layer over a page that waits for the server, and the row with the icon `arrow_back`, each by its place below `#bookshelf-wrapper > div` | the same page | `findPodcastSearchField()`, `isPodcastSearchBusy()` and `markPageStops()` (`selectors.js`) |
| none: `input[type="checkbox"]` and `label > div:first-child` | the real checkbox in `components/ui/Checkbox.vue`, and the box drawn for it | `isCheckbox()` → `isStyleVisible()` (`visibility.js`) and the Enter handler (`index.js`); `tv-focus.css` |
| none: `[id^="bookmark-row-"]`, and the icons `edit`, `delete`, `add` and `arrow_back` in their places | the window with the bookmarks (`components/modals/BookmarksModal.vue`, `bookmarks/BookmarkItem.vue`), which is upstream's | `findBookmarkControls()` → `makeOptionsFocusable()` (`overlayFocus.js`); `tv-focus.css` |
| none: `button[aria-haspopup="listbox"] + ul[role="listbox"]` with its `li[role="option"]`, `display: none` while it is closed and the class `menu-leave-active` while it fades out | the list in `components/ui/Dropdown.vue` (the media type on Local Folders, the folder for a new podcast), which is upstream's | `findOpenDropdown()` and `findChosenOption()` (`selectors.js`) → `getActiveOverlay()` (`overlayFocus.js`), the overlay watchers (`listeners.js`); `tv-focus.css` |
| none: `.layout-wrapper[data-theme]`, its child `.transition-transform` with the class `translate-y-0` while it is shown, and its child `.mobi-ebook-viewer` | an open book, its toolbar, and the text of a MOBI (`components/readers/Reader.vue`, `MobiReader.vue`), which are upstream's | `findReader()`, `findReaderToolbar()` and `findReaderScroller()` → `pageHandlers/reader.js`, `isReading()` (`overlayFocus.js`); `tv-focus.css` |
| none: the methods `next`, `prev`, `showToolbar` and `hideToolbar` of the component at that element (`__vue__`) | `components/readers/Reader.vue` | `callReader()` (`pageHandlers/reader.js`), and nothing else |
| none: `.toggle-btn-wrapper` with its `.toggle-btn.selected`, `input[type="range"]`, `ul a[href]`, `li.bg-success[role="option"]` and `.overflow-y-auto > div > p > strong:first-child` | the settings, the chapters, the pages and the info in the windows of an open book | `findSettings()`, `findComicInfo()` and `findReaderStart()` (`selectors.js`); `tv-focus.css` |
| none: `.fullscreen .cover-wrapper`, which begins at 50px, and the button at the top left, which ends at 64px | the cover in the player while it covers the page (`components/app/AudioPlayer.vue`), which is upstream's | `tv-focus.css`: there the cover begins at 68px, so that it does not lie over the ring of the button, and its lower edge stays. It is 9px narrower at each side, so that its box stays square and a square cover keeps its round corners |
| none: `#bookshelf > div:not([id])`, shown only while the list is known to be empty, and the `button` in it when a filter is set | the message "No Books", "No Playlists" or "No Collections" in `components/bookshelf/LazyBookshelf.vue`, which is upstream's; its shelves have ids | `isEmptyList()` (`selectors.js`) → `focusFirstContentElement()` (`focusEntry.js`), `restoreFromFingerprint()` (`focusMemory.js`) |
| none: `#bookshelf-navbar a` with the path of the page | the tab of the page that is open (`components/home/BookshelfNavBar.vue`), which is upstream's. The router's `aria-current` is not enough: a page opened by a link with a filter has none. Without such a tab: the first one | `findPageTab()` (`selectors.js`) → `focusPageTab()` (`focusEntry.js`) |
| `data-tv-target="play-button"` | primary Play `<ui-btn>` on item / episode / playlist / collection detail pages | `findPlayButton()` → `focusFirstContentElement()` (`focusEntry.js`) + redirect handler (`listeners.js`) |
| `data-tv-target="history-time"` | the times in the listening history, set while the page is open by `markPageStops()` (`selectors.js`), not in the Vue page | `isHistoryTime()`, `isFirstHistoryTime()`, `tv-focus.css` |
| `data-tv-target="podcast-result"` and `"podcast-back"` | the podcasts that the search for a new one has found, and the row that leads from the form back to them, set in the same way | `isPodcastSearchStop()` (`index.js`), `focusFirstContentElement()` (`focusEntry.js`) |
| `data-tv-target="list-row"` | the rows of the list view (`components/cards/LazyListBookCard.vue`), set by `markListRows()` (`selectors.js`) on every `[id^="shelf-"] > [id^="book-card-"]` without a `tabindex` of its own | `findListRow()` → `gridNav.js`, `findListRowTarget()` (`spatialNav.js`), `scrollParentToReveal()` (`scrollHelpers.js`); `isListRow()` (`index.js`) |
| `data-tv-target="download-circle"`, set on `#appbar > .flex-grow + div` | the progress of the running downloads in the top bar (`components/widgets/DownloadProgressIndicator.vue`, in `components/app/Appbar.vue`), which is upstream's: a `<div>` with a click, there only while something downloads. Set by `markPageStops()` | `isDownloadCircle()` (`index.js`, `listeners.js`), `findDownloadCircleOrNext()` (`listeners.js`) |
| `data-tv-target="folder-menu"`, set on `#content > div > div:first-child > span:last-child` with the icon `more_vert` | the three dots on the page of a local folder (`pages/localMedia/folders/_id.vue`), which is upstream's: a `<span>` with a click. Set by `markPageStops()` | `findFolderMenu()` → `focusFirstContentElement()` (`focusEntry.js`), `isFolderMenu()` (`index.js`) |
| `data-tv-target="clear-queue"`, set on `#item-page .flex-grow + span` with the icon `close` | the X in the bar that says how many episodes of a podcast wait for their download (`components/tables/podcast/EpisodesTable.vue`), which is upstream's: a `<span>` with a click, there only for an admin and while episodes wait. Set by `markPageStops()` | `isClearQueue()` (`index.js`, `listeners.js`) |
| `data-tv-target="ebook-bar"`, set on the element before the box around `#item-page table.tracksTable`, for the table that has a `button` in its rows | the bar of the ebook files (`components/tables/ebook/EbookFilesTable.vue`), which is upstream's: a `<div>` with a click, unlike the bars of the chapters and the tracks, which have a `tabindex`. Set by `markPageStops()` | `isEbookBar()` (`index.js`) |
| none: `.slide-enter-active` and `.slide-leave-active` on the box around that table | the same list while it slides open or shut | `isInSlidingEbookFiles()` → `getFocusableRects()` (`visibility.js`): its rows are no stops then |
| none: `#content`, `overflow: hidden`, and `#content a[href^="/localMedia/folders/"]` | the box that cuts off Local Folders (`layouts/default.vue`), and the folders in it (`pages/localMedia/folders/index.vue`), which are upstream's | `findPageScrollContainer()` (`scrollHelpers.js`); `findFolderLinks()` → `restoreFromFingerprint()` (`focusMemory.js`) |
| none: the `<img>` of a card, hidden with `display: none` (`v-show="libraryItem"`) | the cover in `components/cards/LazyBookCard.vue` and `LazyListBookCard.vue`, hidden as long as the card has no book | `isBookUnsent()` (`selectors.js`) → `handleKeyDownCapture` (`index.js`) |

When adding a new overlay or primary action that TV nav must find, add the documented `data-*` attribute rather than relying on a styling class.

---

## Focus Ring Color (User-Customizable)

The focus ring color is exposed as the `--tv-focus-color` CSS custom property defined on `:root.android-tv` in `assets/css/tv-focus.css`. All ten focus-ring presentations (border overlays, modal left-accents, drawer accents, generic outlines, checkboxes, settings dropdowns, dropdown lists, player controls, etc.) reference `var(--tv-focus-color)` so a single property write retints every surface.

In the light theme each ring also gets a thin dark line beside it (`box-shadow`, at the end of `tv-focus.css`), because a white or yellow ring cannot be seen on a white page. A new kind of ring needs its own line there. The dark themes have no such line.

The runtime override pipeline:

- `pages/settings.vue` renders a TV-only "TV Settings" section hosting `components/ui/TvFocusColorPicker.vue` (7 curated presets, default `#1ad691`).
- Selection dispatches `user/updateUserSettings` with `{ tvFocusColor }`, which persists via `$localStore.setUserSettings` and emits `user-settings` on `$eventBus`.
- The preset allowlist (`VALID_TV_FOCUS_HEXES`) and the `applyTvFocusColor(value, store)` helper live in `plugins/tv/focusColor.js`. The helper writes the chosen hex into `--tv-focus-color` on `<html>`; a stored value not in the allowlist self-heals back to the `#1ad691` default (it dispatches a corrective `user/updateUserSettings`).
- `registerEventBusSubscribers()` — one of the registrations orchestrated by `registerAllTvListeners()` in `plugins/tv/listeners.js` — does an initial `applyTvFocusColor(store.state.user?.settings?.tvFocusColor, store)` (covering the case where `loadUserSettings` finishes before TV-nav init runs), then subscribes to the `user-settings` event and re-applies on every later change.

---

## Fingerprint Restore — Navigation Matrix

When the user navigates between pages, the system saves a "fingerprint" of the focused element (ID, structural path, scroll position, bounding rect) and restores it on Back navigation.

A page is remembered under the URL the browser shows, query included (`getPageKey()`). `LazyBookshelf` writes the sort and filter into the URL with `history.replaceState`, which vue-router does not see, so `route.fullPath` would not match on Back.

### Lookup Methods

| Method | Used For | How It Works |
|---|---|---|
| **ID selector** | Book, series, collection, playlist cards | `document.querySelector('#book-card-5')` — fast and reliable. Visibility check filters out virtualizer orphan nodes. |
| **Author index** | Author cards | nth `.author-card-wrapper` element — author cards don't have unique IDs. |
| **Structural path** | Buttons without IDs (ellipsis, play, etc.) | Walks up the DOM building tag+index pairs from the element to a parent with an ID. Fragile if DOM structure changes. |
| **Position fallback** | Last resort | Finds the nearest focusable element by bounding rect distance to the saved position. |

### Page Navigation Fingerprint Behavior

| Source Page | Action | Destination | Back Restores To | Lookup Method | Scroll Restore | Virtualizer |
|---|---|---|---|---|---|---|
| Home | Click book card | Book detail | Book card | ID (`#book-card-N`) | Yes | No (shelves) |
| Home | Click series card | Series detail | Series card | ID (`#series-card-N`) | Yes | No |
| Home | Click author card | Author detail | Author card | Author index | Yes | No |
| Library | Click book card | Book detail | Book card | ID (`#book-card-N`) | Yes | Yes |
| Series grid | Click series card | Series detail | Series card | ID (`#series-card-N`) | Yes | Yes |
| Collections grid | Click collection | Collection detail | Collection card | ID (`#collection-card-N`) | Yes | Yes |
| Playlists grid | Click playlist | Playlist detail | Playlist card | ID (`#playlist-card-N`) | Yes | Yes |
| Authors grid | Click author | Author detail | Author card | Author index | Yes | No |
| Author detail | Click book card | Book detail | First book, page at its top (on purpose, see `beforeEach` in `listeners.js`) | None | No | No |
| Playlist detail | Ellipsis → History | History page | Ellipsis button | Structural path | Yes | No |
| Item detail | Ellipsis → History | History page | Ellipsis button | Structural path | Yes | No |
| Podcast page | Click episode title | Episode detail | Episode row element | Structural path / ID | Yes | No |

### Back Arrow vs Remote Back Button

Both the on-screen back arrow (Appbar) and the remote's hardware back button call `window.history.back()`. However, the `beforeEach` hook uses `document.activeElement` to determine the navigation context:

- **Remote back button**: Focus is on a content card when it fires (Capacitor listener, not a DOM element). The card passes the `isContentElement` check, and the fingerprint is preserved.
- **On-screen back arrow**: Focus is on the back arrow itself, which is inside `#appbar`. Without special handling, this would be classified as `isExplicitNavElement` (forward navigation from a nav link), causing the destination's saved fingerprint to be **deleted**.

The back arrow is excluded from the `isExplicitNavElement` check via `aria-label="Back"`, ensuring it behaves identically to the remote back button for fingerprint restoration.

### Scroll Restore Timing

Scroll position is restored **synchronously before each element lookup attempt** via `ensureScroll()`. This ensures the target element is in the viewport when `isVisible()` checks it. Previous approach (parallel timers for scroll and lookup) caused a regression where off-screen elements were rejected before scroll completed. The page of a book or podcast also puts its old position back by itself, but before its cover has its full size, and so ends up too far down. `ensureScroll()` corrects that: it acts whenever the page is not where it was, until the user presses a key after that with nothing focused.

```
ensureScroll() → element lookup → isVisible() check → focus or retry
```

The function retries up to 12 times (250ms fast-poll, then 500ms slow-poll) to handle slow-loading content and virtualizer re-renders. It stops as soon as the user leaves the page or moves focus, and then resolves to `null` so that the caller leaves focus alone.

### Virtualizer Considerations

Grid pages (Library, Series, Collections, Playlists) use a virtualizer that only renders cards near the current scroll position. On fingerprint restore:

1. `ensureScroll()` sets scroll position to where the card was
2. The virtualizer begins rendering cards at that position
3. First lookup attempt may fail (card not rendered yet)
4. Retry at 250ms succeeds after virtualizer renders

During rapid vertical scrolling, the virtualizer `el.remove()`s the currently focused card, which drops focus to `<body>` — and the **native Android-TV focus engine then re-homes focus to an edge column** (deterministically the last). This slips past the JS recovery: the focus-out handler only acts when focus falls to `<body>`, but the engine parks focus on a real, wrong-column card. Reading the column from live `activeElement` therefore drifts to that edge column. Column stability is maintained structurally instead (next section); `lastFocusRect` now only feeds the legacy geometric `findVerticalTarget` fallback.

### Column stability during fast scroll (native focus engine)

Shelf-grid cards encode their position in their id (`book-card-42` → absolute index 42; column = `index % itemsPerRow`), so vertical nav does not trust live geometry:

- **Intended column** (`tvContext.gridIntendedCol`) — the user's chosen column, set **only** on Left/Right and on entering the grid from the toolbar or tab bar, never from live focus, so a native hijack can't corrupt it. `gridItemsPerRow` is the card count of the fullest mounted shelf (monotonic max), because the row in focus can be a short last row.
- **Vertical nav** (`findShelfVerticalTarget` in `spatialNav.js`, tried before the geometric finder in `gridNav.js`) takes the **row** from where focus actually is but re-asserts the **intended column**: target = `(row ± 1) × itemsPerRow + intendedCol`, focused by id — so a hijack to the last column is undone on the next keypress. When focus fell to `<body>` the last remembered card stands in. When focus is on the toolbar or tab bar the move starts there, by geometry.
- **Focus never runs out of rows.** `LazyBookshelf` mounts only the rows on screen, and it hears about a scroll at most once per drawn frame. The row above the focused one is never mounted, because a focused card sits at the top of the container, just past the edge of the row above. `showShelfRow()` (`spatialNav.js`) therefore brings the edge of the target row into view and dispatches the scroll event itself before focus moves. Series, collection and playlist cards stay on the page when they scroll out of view, but `LazyBookshelf` appends them again when they return, which drops the focus; this way it happens before the card has the focus. Every key event that has a row to go to moves the focus at once, by one row, and no move is left over for later.
- **A short last row** has no card in some columns. Down then takes its last card and leaves `gridIntendedCol` alone, so Up returns to the column.
- **A held Up stops at the first row** of a shelf grid and of the Authors page. Going on to the toolbar or tab bar takes a fresh press. That press first finishes the scroll to the top, because the bars are only a target there, and scans the page again (`forgetPageScan()`).
- **One guard timer** — `verticalNavInProgress` keeps the focus-out recovery quiet while the virtualizer re-attaches cards. Every Up/Down restarts the same timer (`verticalNavTimeoutId`), so an earlier press can't end the guard of a later one.
- **Last resort** — if the focused card is gone for good, the visible card nearest to where it was takes the focus (`focusNearestCard()` in `gridNav.js`).
- **Resting correction** — a `focusin` watcher in `listeners.js` re-asserts the intended column every 100 ms for ~2 s after a hijack, out-persisting the engine. Each tick no-ops once focus is already correct, only runs at rest (the keydown re-assert owns the column mid-scroll), and is time-boxed by `tvContext.lastVerticalNavAt` so it never overrides a deliberate first-card reset.
- The geometric `findVerticalTarget` fallback (grid-exit ArrowUp → toolbar) **must not write `gridIntendedCol`** — doing so poisoned the intended column with the engine's hijacked column, which was the original bug.

All grid state (`gridIntendedCol`, `gridIntendedX`, `lastGridIndex`, `lastGridPrefix`, `gridItemsPerRow`, `lastVerticalNavAt`, `gridCorrectionInterval`/`Until`) lives on `tvContext` and resets on route change and when the shelf gets new content: another library, sort or filter (`resetGridMemory()`).

### The list view: rows with a Play button

The Library and the page of a series can show their books as a list. `LazyBookshelf` then has one row in each shelf, so the code above sees a grid of one column: the row has the id of a card, `showShelfRow()` keeps the next one on the page, and a held Up stops at the first. What differs:

- **The rows have a click and no `tabindex`.** `markListRows()` gives them one, and the mark `list-row`. `LazyBookshelf` draws rows while the page scrolls, so this runs not only before every key press but also right after `showShelfRow()` has had a row drawn, before the first focus, before each look of a restore and when the settle timer ends. Otherwise a row could not take the focus in the press that has it drawn.
- **OK on a row** is a click on it: it opens the book, or the series of a collapsed one.
- **Left and Right** go from the row to its Play button and back (`findListRowTarget()`). The geometry can't do the way back, because the row reaches beyond the button on both sides. Podcasts, and books that can't be played, have no such button.
- **Up and Down** go to the row above or below, from the button too. The way down from the toolbar leads to the first row, not to the button that lies below the icons.
- **With the focus on the button all of the row is shown** (`scrollParentToReveal()`).

### The Authors page and an author's own page: wrapped grids

Both show all their cards at once in a wrapping flex grid, with the last row centered. The cards have no index in the id, and the ones in the last row are not in the columns of the other rows. `findWrappedVerticalTarget()` therefore takes the rows from the cards' own positions (`offsetTop`), not from what is on screen, and remembers the chosen column as a position: `tvContext.gridIntendedX`, the middle of the card. Left/Right and entering the grid set it. Up/Down set it only when none is remembered, from the card with the ring. When the server adds or removes an author it is forgotten (`resetGridMemory()`), and the next Up or Down starts from the card with the ring.

The Authors page is a grid page, so `gridNav.js` handles its keys. On an author's own page `itemPage.js` does: while the first book is still below the screen, Down scrolls through the biography. The Down that brings the first row onto the screen shows it whole and leaves the focus there; the next one goes to the second row.

### An empty Library, and an empty list of playlists or collections

Such a list has nothing to focus, so `focusFirstContentElement()` gives the focus to the tab of the page (`focusPageTab()`). All its callers keep their rules: a user who has moved keeps the focus, and when something comes into the list later, its first card gets the focus unless the user has moved.

- **Empty, not loading.** `LazyBookshelf` shows its message only once the server has answered that there are none. While it waits, and when the answer fails, the message is hidden and the focus goes nowhere (`isEmptyList()`).
- **Back to a list that is empty by now.** The card that was open last is not coming back, so `restoreFromFingerprint()` gives up at once instead of after about five seconds.
- **A filter that finds nothing** is no empty Library. The message has a button to clear the filter then, and that button gets the focus.
- **No tab.** The bar shows Playlists only while the server counts some in the library, and a library of podcasts has no tab for collections. Then the first tab, Home, gets the focus (`findPageTab()`). The search for a new podcast does the same without a connection.

### Pages whose scroll container has no id

`findPageScrollContainer()` (`scrollHelpers.js`) knows a page's scroll container by its id. Four pages have none: the listening history (`/media/:id/history`), the running downloads (`/downloading`), a playlist and a collection. There `findContainerByRoute()` takes the element with `overflow-y-auto` directly below `#content`, or one level deeper on the last two. Other pages, such as Downloads, have the same shape and keep what they do, so the route decides. This hangs on the markup of those four pages: if it changes, they no longer scroll. Once the container is known, `handleItemPage()` scrolls them like a book page.

The form for a new podcast (`/bookshelf/add-podcast`) scrolls inside `#bookshelf-wrapper`, which has an id but does not scroll there. `findPodcastArea()` returns the inner element, which has first the search results in it and then the form.

- **Local Folders** (`/localMedia/folders`) has no box that scrolls at all: what does not fit is cut off by `#content`, which only scripts can scroll. `findPageScrollContainer()` returns it for this page, and so do the two places in `restoreFromFingerprint()` that put a page back where it was. When the last folder of the list has been removed, none has its number any more, and the restore takes the one that is the last now.
- **The page of one folder.** The three dots get the focus first only when the folder has no items.
- **The listening history.** A click on a time plays from there, but the times have no `tabindex`. `markPageStops()` gives them one, before every key press and before the first focus, because the page adds lines while it is open. OK clicks the time, and the page does the rest. The ring starts on the newest entry each time the page is opened, so its remembered focus is dropped on leaving. It also goes to the newest entry when the player closes: playing adds a line, so a remembered place would lead to another line or to none.
- **The search for a new podcast.** The results, and the row that leads from the form back to them, have a click and no `tabindex`, so `markPageStops()` gives them one as well. OK clicks them, but not while the page waits for the server: it covers itself then, and a tap does nothing either. The results have the class `border-b` of an episode row and are none, so they go the way of a grid page: the one with the focus is at the top of the list. When the form opens, the focus goes to its first button, not to the row back. The row back leads to the first result.
- **The running downloads** have nothing to focus. Up/Down scroll the page, and Up at its top goes to the appbar. They are opened with the circle in the top bar, which gets a `tabindex` from `markPageStops()`. Vue changes its number and progress in the same element, so nothing has to run for that. When the last download ends, the circle is taken off the page: the `focusout` handler (`listeners.js`) then gives the focus to the control after it in the bar at once, before any timer looks for a place on the page. `beforeEach` notes the page on which the circle was pressed, and on the way back to it `afterEach` gives the focus to the circle, or to the control after it, instead of restoring a place on the page.
- On both a held Up stops at the top (`navBarEscape.js`), as in the grids, and a fresh press goes on to the appbar. A playlist and a collection do as a book page does: a held Up goes on to the appbar. Without a single control, on the screen or further down, they do as the running downloads, and so does a history without entries.

---

## Overlay Focus Management

### Focus History Stack

When a modal or drawer opens, the currently focused element is pushed to `focusHistory[]`. On close, the element is popped and re-focused, unless the user has moved to another element since the overlay began to close (`leaveOverlay()` in `listeners.js`). Supports nested overlays.

| Trigger | Overlay Type | Open Behavior | Close Behavior |
|---|---|---|---|
| Book/episode ellipsis (⋮) | More menu modal | Save focus, focus first modal option | Pop focus history, restore to ellipsis |
| Library selector | Library list modal | Save focus, focus first library item | Pop focus history, restore to selector |
| Hamburger menu (☰) | Side drawer (Vuex) | Save focus, focus first drawer item | Pop focus history, restore to hamburger |
| Sleep timer / Chapters | Modal | Save focus, focus first option | Pop focus history, restore to player button. If that button is gone (the moon icon turns into the timer), focus the player's play button |
| Media type / Folder (`Dropdown.vue`) | List in the page | Save focus, focus the chosen option or the first | At once: focus the button of the list, unless a click has put the focus on another control |
| More Info (from ellipsis) | Modal → Modal transition | Debounced — keeps original focus saved | Pop returns to original ellipsis, not intermediate modal |

The side drawer only slides out of view when it closes. It gives up the focus at once, so that OK does not press a button in it that is no longer in view.

### Modal Transitions

When one modal closes and another opens in quick succession (e.g., ellipsis → More Info), a debounce timer prevents the focus history from being corrupted. The original pre-modal element is preserved.

`Modal.vue` and `FullscreenModal.vue` move themselves to the end of `<body>` while they are open, so **the modal on top** is the last `.modal` there (`findTopModal()` in `selectors.js`). A `MutationObserver` on `<body>` in `listeners.js` sees every change of it. Do not use the store flag `isModalOpen` or the `modal-open` class for this: when one modal opens in the same tick in which another closes, both can say that none is open. The Back handler in `init.client.js` uses the flag, so the observer also sets it to what is true, a modal in `<body>`, an open dropdown list, something that lies over an open book (see *Ebook Reader* below) or none of them, and Back closes what is open instead of leaving the page. `listeners.js` reads the flag for one thing only: it is the earliest sign that a modal opens, so the focus is saved then. `LibrariesModal.vue` focuses its first line before the observer runs.

### Dropdown Lists

The list of `Dropdown.vue` opens in the page and not in `<body>`, and knows nothing of Back. While it is open and no modal is, it is the active overlay, and the observer on `<body>` treats it like a modal. The differences:

- **Seeing it.** `aria-expanded` is always `"true"`, so the displayed list is the only sign (`findOpenDropdown()`). Only a click on its button opens it. From that click on, the observer watches the whole page, for the list to open, to close and to go away with its page or form, and when nothing is open any more it is back to watching `<body>` alone.
- **Back.** `isModalOpen` is on while the list is open, so `init.client.js` sends `close-modal`, and `closeDropdown()` closes the list the way a click beside it does. The component listens for `touchstart` instead of `click` on a device with touch, so it gets both. Its button would not do: it is disabled while the form is being sent. **If the flag stayed on, Back would do nothing at all**, so it is never set by hand, only from what is on the page.
- **Opening.** The focus goes in at once, without the wait for a modal that is still growing, and the page scrolls until the whole list can be seen. For that the list only fades in on a TV, without sliding (`tv-focus.css`). An empty list has nothing to focus: the ring stays on the button, and OK or Back closes it.
- **Closing.** The options lose their `tabindex` again, so that an arrow pressed while the list fades out does not go to one of them.
- **Something opens over it.** With a modal or the side menu on top, Back closes that one first, and the list gets the focus back if it is still open. The player closes the list.

### Items without a `tabindex`

Most options of a list window (`li[role="option"]`), those of a dropdown list and the controls of the bookmark window have no `tabindex` of their own, and phones are to stay without one. `makeOptionsFocusable()` (`overlayFocus.js`) gives it to them before every look for something to focus, because a window can draw its items anew while it is open.

In the bookmark window the controls are, in this order: each bookmark, its pencil and its bin, and the green bar for a new one; in the form the back arrow, the note and the button. Other windows have some of the same icons, so `findBookmarkControls()` also asks for their place. The green bar lies over the end of the list (`sticky`), so `tv-focus.css` gives the bookmarks a `scroll-margin`. The bar is not there while the player is exactly at a bookmark. If the ring is on it then, it goes to the first bookmark, as described next.

The bookmark window keeps the place of the ring. `noteBookmarkPlace()` runs on every `focusin` and notes the bookmark that has the ring: its id, which holds its time, and its number in the list. When the list is drawn anew and the control with the ring is gone, `focusBookmarkPlace()` puts the focus on the same bookmark, found by its id, because the list can be sorted anew or change from another device. If it is gone, the one that now has its number gets the focus, or the last. So the ring stays at its place after a deletion, and comes back to the bookmark after an edit and from the back arrow of the form. It goes to the bookmark itself, not to its pencil or bin. With no such place, as after the green bar, the next rule applies, and so it does in every other window.

### Focus-out Recovery

When the focused element disappears or is disabled, `registerFocusOutHandler()` finds it a new place after 200 ms: the player if it is fullscreen, else the page's Play button, else the first content element. A Play button that is disabled because playback is starting is waited for. When the page has nothing to focus yet, `refocusAfterContentChange()` goes on looking for about six seconds, under its usual rules. This recovery stays out of the way the whole time the side menu or a modal is open, and until the overlay watchers have put the focus back after it closes; the modal on top has a recovery of its own, described next.

Inside the modal on top, when its content is replaced (the sleep timer's "Custom time") or its list is sorted anew, the same 200 ms apply (`recoverFocusInModal()`). A control that is still there gets the focus back, for example the button of a playlist that moved up in the list. If it is gone, the first control of the modal gets it, as when the modal opens, except in the bookmark window, as described above. A disabled button is waited for while it stays in the modal: it is busy until the server answers. So a button that is disabled at the end of its range (the playback speed) leaves nothing focused until the next arrow key. A modal that puts the focus somewhere itself keeps it.

On a podcast's page an episode leaves the list when its filter hides it, for example when it is finished. If the focus was in it, the recovery takes the title of the next episode, or of the one before it at the end of the list, and brings that episode into view. `findEpisode()` (`episodeRow.js`) notes the other episodes on `focusout`, while the old one is still on the page. This hangs on the markup of `EpisodeRow.vue`: `.border-b` with `p[id^="episode-"]` in it. With no episode left the Play button gets the focus, as above. When an episode is played from the list, it is noted with the remembered button: if it has left the list when the player closes, the restore does not wait for it and takes the nearest control at its first look (`hasLeftList()`). A list of which no episode is there is still being drawn, and gets the usual patience.

When the last waiting episode is taken up, the bar of a podcast's download queue goes away, and its X with it. Then the control nearest to the X gets the focus at once, without scrolling the page, and not the Play button at its top. The X is not remembered as the place on the page, because the bar is never there when the page opens. After the queue is cleared the bar stays until the page is left: upstream does not listen for the message that the queue is empty.

The search for a new podcast disables its field while it runs, and the field loses the focus. The recovery waits for the field and gives the focus back to it (`recoverSearchFocus()`), so Down goes to the first result. The field also gets it when a result had it and nothing is found any more. Without a connection the field stays disabled and the page shows nothing else, so the focus goes to the tab of the page.

If focus is on `<body>` anyway, Up/Down on Home and on detail pages focus the visible control closest to where focus was lost (`findNearestControl()`).

---

## Ebook Reader

`plugins/tv/pageHandlers/reader.js`. While a book is open, `handleKeyDownCapture` gives it every arrow, OK and Back key and stops the event, so the page behind the book never sees one. "A book is open" is `isReading()` (`overlayFocus.js`): the store's `showReader`, **and** the reader is on the page (only the default layout has one), **and** the fullscreen player does not cover it.

The reader is upstream's and is not changed for the TV. Its pages and its toolbar are worked through four methods of `Reader.vue` that all kinds of book use: `next()`, `prev()`, `showToolbar()` and `hideToolbar()`. Vue keeps the component at its root element as `__vue__`. `callReader()` is the only place that uses this. If upstream renames one of them, or if it throws, as `next()` does before the file of an EPUB is open, the key does nothing.

| Layer on top | Left / Right | Up / Down | OK | Back |
|---|---|---|---|---|
| Page | Page before / after | Up opens the toolbar | Opens the toolbar | Closes the book |
| Page of a MOBI, which has no pages | — | Scroll | Opens the toolbar | Closes the book |
| Toolbar | Move between its buttons | Down closes it | Activates | Closes the toolbar |
| Settings | Change the setting | Move from setting to setting | Activates | Closes the window |
| Contents, pages and info of a comic | As in every window | As in every window | Activates | Closes the window |

- **Back.** `init.client.js` closes the book unless `isModalOpen` is on. So the observer of the overlay watchers turns it on as well while the toolbar is shown or the player covers the book (`isReaderCovered()`), and `closeOverReader()` answers `close-modal`. The flag is never set by hand, only from what is on the page, and for that the observer watches the whole page as long as a book is open.
- **A window that was closed** stays in `<body>` for 250 ms (`FullscreenModal.vue`), but clears the flag at once. `findOpenModal()` takes it for gone from then on, so a quick key goes to the book and not to a setting.
- **Focus.** `keepReaderFocus()` puts the focus into the layer on top: the reader itself (no ring), a button of the toolbar, or a control of the window, and back to where it was in that layer if something else has taken it. It runs on every change that the observer sees, on every key and on every `focusin`. So the late timers of `listeners.js`, `focusEntry.js` and `focusMemory.js` and the TV's own focus engine need no check of their own for an open book.
- **Where a window begins** (`findReaderStart()`): the first setting, the first chapter, the page being read, or the first row of info. Each setting is one stop, on its chosen option. A row of info that is higher than the window is scrolled to its end before the focus goes on.
- **Held keys.** A held Left or Right turns one page per 300 ms. OK and Back act once. A key that is still down when the book closes does nothing on the page (`isHeldFromReader()`).
- **Iframes.** The pages of an EPUB and a MOBI are iframes, and a key pressed while one has the focus goes only to its own document. `leaveBookFrame()` runs when the window loses the focus to one: it gives the focus back, and takes the keys from there until then.
- **Closing.** The button that opened the book gets the focus in the same tick in which the book is taken off the page. If the page was drawn anew meanwhile, `restoreFromFingerprint()` finds the button again. If the page was left, its first control gets the focus.
- **The player over a book.** It has the remote, and Back closes it first. Then the book has the focus again, or its toolbar if that was open.

---

## Main → Main Navigation

When switching between top-level sections via the nav bar (e.g., Library → Authors):

1. Delete fingerprints for both source and destination pages
2. Set `pendingScrollToTop = true`
3. Clear `lastBookshelfScrollData` in Vuex (prevents LazyBookshelf from restoring old scroll position)
4. In `afterEach`: scroll to top (twice, at 200ms and 800ms, to beat LazyBookshelf's restore race), unless the user has pressed a key and is in the new page's content by then
5. `refocusAfterContentChange()` polls for the first card and focuses it

---

## Server/User Screen Focus (TV-only)

The server connection screen (`pages/connect.vue` + `components/connection/ServerConnectForm.vue`) has TV-specific focus management:

| Transition | Focus Target | Mechanism |
|---|---|---|
| Open server list (initial) | First server entry row | `$nextTick` → querySelector for first `.border-b` row |
| Add New Server | Server address `<input>` | `$nextTick` → `$refs.serverAddressInput.focus()` |
| Submit server address | Username `<input>` | `$nextTick` → `$refs.usernameInput.focus()` |
| Edit server address (pencil) | Server address `<input>` | `$nextTick` → `$refs.serverAddressInput.focus()` |
| Back to server list | First server entry row | `$nextTick` → querySelector |
| Delete server entry | Entry above deleted (or top) | `$nextTick` → querySelector by index |

### TV Layout Adjustments

- Server list box uses column flow layout (`flex-col`) instead of vertical centering — prevents the box from overlapping the logo when entries grow
- Logo section is in-flow (not absolute positioned) on TV
- Outer container has `overflow-y-auto` for scrolling when entries exceed viewport
- Username label (`config.username`) displayed above server URL inside the focusable entry row, matching URL styling (`text-base text-fg`)
- Focus box has 6px breathing room on left/right (`-mx-1.5 px-1.5`) to prevent text cutoff at focus ring edges
- GitHub links container uses normal document flow on TV (not `fixed`) so D-pad can scroll to them

### Server Entry D-pad Navigation

The Android TV WebView's native D-pad spatial navigation has several limitations inside nested focusable containers:
- **Left cannot navigate from child to parent** — pressing left on the first icon cannot find the parent entry row
- **Vertical navigation targets sibling icons** — pressing up/down from an icon focuses the same icon on the adjacent row instead of the entry row
- **Native engine overrides programmatic focus** — `.focus()` calls in `@keydown` handlers execute before the native engine, which then overrides the result
- **Event bubbling causes double-scheduling** — keydown events on icons bubble to the parent entry row, triggering competing deferred focus calls

These are solved with a layered approach:

| Mechanism | Purpose |
|---|---|
| `dpadFocus(el)` | Defers `.focus({ preventScroll: true })` via `setTimeout(0)` to run after native engine; saves/restores scroll position to prevent oscillation |
| `handleIconFocus(@focus)` | Intercepts cross-row focus on icons (up/down D-pad) and redirects to the entry row; skipped when `_dpadFocusActive` flag is set |
| `@keydown.*.prevent.stop` on icons | Explicit left/right handlers with `.stop` to prevent event bubbling to entry row |
| `lockScroll()` | Prevents scroll oscillation on dead-end key presses (e.g., right from delete) |
| `onEntryRowFocus(index)` | Deferred scroll-to-top when first entry receives focus, ensuring back arrow stays visible |

**D-pad navigation map for server entries:**

```
                    ┌─────────────────────────────────────────┐
                    │  Entry Row (tabindex=0)                 │
  ←(stay on row)    │  [Username]        [⋮ edit] [🗑 delete] │
                    └───────┬──────────────┬──────────┬───────┘
                            │   right→     │  right→  │
                            ├──────────────►──────────►
                            │   ←left      │  ←left   │
                            ◄──────────────◄──────────┘
                            │
                     ↑↓ (adjacent entry row, never icon-to-icon)
```

---

## Logged-Out State Handling

When the user is logged out and lands on a page with no content (e.g., navigating away from the server connect screen via Back), the focus system has no cards, buttons, or content elements to focus. This triggers a special recovery flow:

1. `focusFirstContentElement()` exhausts all lookup options (cards, play button, content area fallback)
2. Detects logged-out state via `_store.state.user.user === null`
3. Clears all stale focus state (`pageFocusMemory`, `focusHistory`, `lastFocusRect`)
4. Shows a toast notification: "No user is logged in. Returning to Home to connect." (5 seconds)
5. Navigates to Home (`/`) using `router.replace` (not `push`) to avoid growing the history stack
6. Home page renders with the maintainer's Connect button, which receives focus

### Back Button Exit (Android TV only)

The Capacitor `backButton` handler in `init.client.js` has a special case: if on Android TV, logged out, and on the Home page, pressing Back shows the exit confirmation dialog regardless of remaining history entries. Without this, stale history entries from the pre-logout session would prevent the user from exiting — Back would cycle through old pages that all redirect back to Home.

```
backButton handler:
  if (isTV && isLoggedOut && isHome) → show exit dialog
  else if (!canGoBack) → show exit dialog
  else → window.history.back()
```

---

## isVisible() Function

`isVisible(el)` is used throughout the focus system to filter focusable elements. It checks:

1. Bounding rect width and height > 0
2. Element is within the viewport bounds (not off-screen)
3. `display !== 'none'`, `visibility !== 'hidden'`, `opacity !== '0'`, the last one not for a checkbox

`Checkbox.vue` draws a box and lays the real checkbox over it with an opacity of 0. The real one takes the focus, and `tv-focus.css` draws the ring on the box (`:focus-within`). On a TV the box is also `position: relative`, because otherwise the real one, which is `absolute`, stays behind when the page scrolls.

In the window with the episodes of a podcast's feed the checkbox stands in the middle of a row that can be much higher, so there `tv-focus.css` gives it a larger `scroll-margin`, and the whole row comes onto the screen.

The viewport check (step 2) is critical for preventing the side drawer's Disconnect button (translated off-screen via CSS transform) from being included in D-pad navigation targets. This check must NOT be weakened — instead, fix timing issues that cause legitimate elements to be temporarily off-screen (see Scroll Restore Timing above).

---

## Key Design Decisions

| Decision | Rationale |
|---|---|
| All TV code gated behind `android-tv` class | Zero impact on phone/tablet builds |
| Spatial "beam model" navigation | Horizontal stays in row, vertical finds nearest row — feels natural on grid layouts |
| Focus memory uses fingerprints, not element references | Elements are destroyed and recreated on page navigation; fingerprints survive re-renders |
| Structural column re-assert during fast scroll | The native focus engine hijacks focus to an edge column when the virtualizer unmounts the focused card; tracking the intended column separately and re-asserting it (keydown + a `focusin` watcher) beats the engine where live-geometry reads cannot |
| `ensureScroll` before lookup (not parallel) | Prevents timing race where elements are rejected as off-screen before scroll applies |
| Strict `isVisible` with viewport check | Prevents translated/off-screen drawer elements from stealing focus |
| `verticalNavInProgress` guard | Prevents `focusout` recovery from fighting virtualizer card re-attachment during scroll |
| Player isolated from page navigation | Player controls have their own D-pad handler; `findVerticalTarget` excludes player elements |
