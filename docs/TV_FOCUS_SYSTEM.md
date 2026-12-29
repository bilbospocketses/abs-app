# TV Focus System — Technical Reference

This document describes the D-pad focus management system for Android TV, implemented in the `plugins/tv/` module suite (split from the former monolithic `plugins/tv-navigation.js` in v1.0.10). It is intended for developers working on the TV navigation PR or extending TV support.

> **Module map:** the `plugins/tv/` suite is summarized in `CHANGELOG.md` under `[1.0.10]` (the v1.0.10 monolith split) and `[Unreleased]` (the v1.0.11 `selectors.js` addition + the I4 perf / I5 selector work). Function-to-module references below are current as of the v1.0.11 bundle.

---

## Architecture Overview

The focus system has three core layers, plus a slim dispatcher and a listener/watcher layer:

1. **Spatial Navigation** (`plugins/tv/spatialNav.js`) — `findVerticalTarget()` / `findHorizontalTarget()` pick the nearest focusable element in the pressed direction using bounding-rect geometry. Each finder snapshots every candidate's rect once per keypress into an ephemeral `Map` to avoid repeated forced reflows (see *Spatial nav rect caching* below).
2. **Fingerprint Restore** (`plugins/tv/focusMemory.js`) — `getElementFingerprint()` / `restoreFromFingerprint()` save and restore focus position across router navigations (Back button).
3. **Overlay Focus Trapping** (`plugins/tv/overlayFocus.js`) — `handleOverlayNavigation()` / `getActiveOverlay()` trap D-pad navigation inside modals and drawers, with a focus-history stack (`tvContext.focusHistory`) for open/close restore.

The Nuxt plugin entry + the slim key dispatcher live in `plugins/tv/index.js`; router hooks, player/overlay watchers, the focus-out recovery handler, and the eventBus subscribers are all registered by `registerAllTvListeners()` in `plugins/tv/listeners.js`. Shared singleton state lives in `plugins/tv/context.js` (the `tvContext` object).

All TV behavior is gated behind the `android-tv` CSS class on `<html>` (injected by `MainActivity.kt` with a document-start script where the WebView supports it, again at `onPageStarted` and `onPageLoaded` via a Capacitor `WebViewListener`, and once with `webView.post`; `plugins/tv/index.js` looks for it for ~5s and also sets it itself when the device data says that this is a TV, because an injected class can miss the page on a cold start) or the `isAndroidTv` Vuex state.

### Spatial nav rect caching (I4, v1.0.11)

`getBoundingClientRect()` forces a synchronous layout. The two finders in `spatialNav.js` previously called it once per candidate *inside* their `filter` and `sort` comparators — O(n log n) forced reflows on every D-pad press, measurable input lag on low-power TV hardware (Chromecast with Google TV, Fire TV Stick). As of the v1.0.11 bundle, each finder snapshots every candidate's rect once into an ephemeral per-call `Map` and reads from the Map thereafter (one reflow per focusable; the Map is per-keypress, so no invalidation is needed). `restoreFromFingerprint()` in `focusMemory.js` applies the same idea — it hoists the invariant scroll-container rect out of its non-unique-ID position-match loop.

The rects are read before any computed style (`getFocusableRects()` in `visibility.js`): on a long page nearly everything is off screen, and the rect rules those elements out without a style read. All lookups made during one key press share one scan (`runWithPageScan()` in `spatialNav.js`). Lookups made from timers scan afresh.

### Two key listeners

An open ebook comes before both: `readerNav.js` takes every key while it is open (see *Ebook Reader* below).

- `handleKeyDownCapture` runs in the capture phase, before any element's own key handler. With the fullscreen player open and focus outside it, it swallows arrows and Enter and puts focus on the player's `.play-btn`, so the covered page never reacts. While a modal or the drawer is opening and focus is still behind it, Enter does nothing and an arrow goes into it. It ignores the repeats of a held Enter (see *A held Enter* below). It also counts key presses (see *Who has the focus* below). Back is not touched, so it still closes the player.
- `handleKeyDown` runs in the bubble phase and does the navigation. In a text field Left/Right (the caret) and Enter (submit, keyboard) are left to the browser, and so are Left/Right on a slider. Up/Down leave the field.

### A held Enter

A held button on a remote sends the key again and again. One press is one action: `handleKeyDownCapture` drops every repeated Enter (`event.repeat`), whether the control has its own Enter handler, is a plain button or sits in a modal. No component needs its own check for this on TV.

- A control that should go on while Enter is held gets `data-tv-repeat`: plus and minus of the playback speed and the sleep timers, and the jump and chapter buttons of the player.
- Text fields keep the browser's behavior.
- Repeats count only while focus is still where Enter went down (`tvContext.enterTarget`, `repeatsWhileHeld()` in `userActivity.js`), so a held OK never presses a control that the ring has just moved to.

Two components have a check of their own, because it also helps a hardware keyboard without the `android-tv` class: play/pause (`AudioPlayer.vue`) and the button of `ui/Dropdown.vue`.

### Who has the focus: checkpoints

Many focus moves happen on a timer: the refocus poll, the fingerprint restore, scroll-and-retry. Each takes a checkpoint when it starts (`takeCheckpoint()` in `userActivity.js`) and checks it before it acts. Any new timer that moves focus should do the same; `runUnlessUserMoves(action, delay)` does both for a single delayed move.

| What happened since | Effect |
|---|---|
| The route changed | Every pending focus move of the old page stops |
| The user pressed a key and is on a real element | The poll and the restore stop, focus stays where the user put it |
| The user moved right after a window, the side menu or the player opened or closed | Focus is no longer taken to its usual place there |
| The user pressed a key but focus is on `<body>` | The poll and the restore go on: there is nothing to take away |
| A modal is open | The poll and the restore stop |
| The drawer, the fullscreen player or the reader is open, or a text field has focus | The poll stops |
| Content arrived late, but the user has pressed arrows since the Enter that asked for it | The poll does not start moving focus |
| A server event reports new content while the user is on a card that is still there | The user stays on the card |

---

## Stable Selector Hooks (`data-*` contract, I5)

TV overlay/target detection uses dedicated `data-*` attributes rather than Tailwind utility-class selectors, so maintainer-side class renames don't silently break D-pad navigation. Resolved through `plugins/tv/selectors.js` (single source of truth):

| Hook | Set on | Read by |
|---|---|---|
| `data-tv-overlay="side-drawer"` | side-drawer panel in `components/app/SideDrawer.vue` (bound to `show` — present only while open) | `findVisibleSideDrawer()` → `getActiveOverlay()` (`overlayFocus.js`) + drawer-open watcher (`listeners.js`) |
| `data-tv-overlay="dropdown"` | the option list in `components/ui/Dropdown.vue` and `MultiSelect.vue` (present only while an option can have the focus) | `findOpenDropdown()` → `getActiveOverlay()` (`overlayFocus.js`) + the Back handler in `plugins/init.client.js` |
| `data-tv-grid` | the wrapping grid in `pages/bookshelf/authors.vue` and `pages/author/_id.vue`; its children are the cards | `findWrappedCard()` → `findWrappedVerticalTarget()` (`spatialNav.js`) |
| `data-tv-repeat` | controls that act repeatedly while Enter is held (plus/minus, player jumps) | `repeatsWhileHeld()` (`userActivity.js`) |
| `data-tv-target="checkbox"` | the visible box of `components/ui/Checkbox.vue` | the focus ring in `assets/css/tv-focus.css` |
| `data-tv-target="modal-back"` | a back arrow inside a modal | `focusOpenModal()` and `recoverFocusInOverlay()` (`overlayFocus.js`), which never pick it as the first control |
| `data-tv-target="play-button"` | primary Play `<ui-btn>` on item / episode / playlist / collection detail pages | `findPlayButton()` → `focusFirstContentElement()` (`focusEntry.js`) + redirect handler (`listeners.js`) |
| `data-tv-overlay="reader"` | root of `components/readers/Reader.vue` (rendered only while a book is open) | `findReader()` in `utils/openReader.js` → `readerNav.js`, `focusEntry.js`, Back in `init.client.js` |
| `data-tv-overlay="reader-toolbar"` | the reader's toolbar (bound to `showingToolbar` — present only while shown) | `readerNav.js`, `tv-focus.css` |
| `data-tv-target="reader-scroll"` | scroll container of a reader without pages (`MobiReader.vue`); Up/Down scroll it | `readerNav.js` |
| `data-tv-target="reader-info"` | the list in the comic info modal of `ComicReader.vue`; its rows can be taller than the list, so it jumps to a row instead of gliding | `readerNav.js` |
| `data-tv-target="modal-close"` | close buttons of the reader's contents and settings modals, so focus starts on the first real row | `readerNav.js` |
| `data-tv-group` | `components/ui/ToggleBtns.vue` root: its options count as one row | `readerNav.js` |
| `data-tv-selected` | the chosen option in `ToggleBtns.vue` and `components/modals/Dialog.vue` | `readerNav.js` |

When adding a new overlay or primary action that TV nav must find, add the documented `data-*` attribute rather than relying on a styling class.

### Page scroll containers

A page can only be scrolled with the D-pad if its scroll container has an id listed in `pageScrollContainerIds` (`plugins/tv/scrollHelpers.js`). A new page whose content can be taller than the screen needs an id there.

### Clickable elements

Anything with `@click` that is not a button or a link needs `tabindex="0"` to work with a remote. Outside modals it also needs `@keydown.enter.prevent`. Inside modals the engine turns Enter into a click, unless the element's own Enter handler has already handled the event (`event.defaultPrevented`).

A back arrow inside a modal also gets `data-tv-target="modal-back"`, so that it can be reached but is never the first control to get focus.

`ui/Checkbox.vue` is an invisible `<input type="checkbox">` inside a drawn box. The engine lets it take focus although its opacity is 0, switches it on Enter, and `tv-focus.css` puts the ring on the box. A checkbox inside a row with `tabindex="0"` is not a stop of its own.

---

## Focus Ring Color (User-Customizable)

The focus ring color is exposed as the `--tv-focus-color` CSS custom property defined on `:root.android-tv` in `assets/css/tv-focus.css`. All eight focus-ring presentations (border overlays, modal left-accents, drawer accents, generic outlines, settings dropdowns, player controls, etc.) reference `var(--tv-focus-color)` so a single property write retints every surface.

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
| Author detail | Click book card | Book detail | Author book card | ID (`#author-book-N`) | Yes | No |
| Playlist detail | Ellipsis → History | History page | Ellipsis button | Structural path | Yes | No |
| Item detail | Ellipsis → History | History page | Ellipsis button | Structural path | Yes | No |
| Episode detail | Ellipsis → History | History page | Ellipsis button | Structural path | Yes | No |
| Podcast page | Click episode title | Episode detail | Episode row element | Structural path / ID | Yes | No |

### Back Arrow vs Remote Back Button

Both the on-screen back arrow (Appbar) and the remote's hardware back button call `window.history.back()`. However, the `beforeEach` hook uses `document.activeElement` to determine the navigation context:

- **Remote back button**: Focus is on a content card when it fires (Capacitor listener, not a DOM element). The card passes the `isContentElement` check, and the fingerprint is preserved.
- **On-screen back arrow**: Focus is on the back arrow itself, which is inside `#appbar`. Without special handling, this would be classified as `isExplicitNavElement` (forward navigation from a nav link), causing the destination's saved fingerprint to be **deleted**.

The back arrow is excluded from the `isExplicitNavElement` check via `aria-label="Back"`, ensuring it behaves identically to the remote back button for fingerprint restoration.

### Scroll Restore Timing

Scroll position is restored **synchronously before each element lookup attempt** via `ensureScroll()`. This ensures the target element is in the viewport when `isVisible()` checks it. Previous approach (parallel timers for scroll and lookup) caused a regression where off-screen elements were rejected before scroll completed.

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

During rapid vertical scrolling, the virtualizer could `el.remove()` the currently focused card, which drops focus to `<body>` — and the **native Android-TV focus engine then re-homes focus to an edge column** (deterministically the last). This slips past the JS recovery: the focus-out handler only acts when focus falls to `<body>`, but the engine parks focus on a real, wrong-column card. Reading the column from live `activeElement` therefore drifts to that edge column. Column stability is maintained structurally instead (next section); `lastFocusRect` now only feeds the legacy geometric `findVerticalTarget` fallback.

### Column stability during fast scroll (native focus engine)

Shelf-grid cards encode their position in their id (`book-card-42` → absolute index 42; column = `index % itemsPerRow`), so vertical nav does not trust live geometry:

- **Intended column** (`tvContext.gridIntendedCol`) — the user's chosen column, set **only** on Left/Right and on entering the grid from the toolbar or tab bar, never from live focus, so a native hijack can't corrupt it. `gridItemsPerRow` is the card count of the fullest mounted shelf (monotonic max), because the row in focus can be a short last row.
- **Vertical nav** (`findShelfVerticalTarget` in `spatialNav.js`, tried before the geometric finder in `gridNav.js`) takes the **row** from where focus actually is but re-asserts the **intended column**: target = `(row ± 1) × itemsPerRow + intendedCol`, focused by id — so a hijack to the last column is undone on the next keypress. When focus fell to `<body>` the last remembered card stands in. When focus is on the toolbar or tab bar the move starts there, by geometry.
- **List view** is a grid with one card per row. Up/Down always land on the card, never on the play button inside it; Right goes to the play button and Left back to the card.
- **One guard timer** — `verticalNavInProgress` keeps the focus-out recovery quiet while the virtualizer re-attaches cards. Every Up/Down restarts the same timer (`verticalNavTimeoutId`), so an earlier press can't end the guard of a later one.
- **No card is taken off the page while it has focus.** `mountEntityCard()` (`mixins/bookshelfCardsHelpers.js`) leaves a card alone that is on its shelf already. It used to append it again, which removes and re-inserts the element and drops the focus. Only series, collection and playlist cards were affected, because the virtualizer removes book cards when they scroll out of view.
- **Focus never runs out of rows.** `LazyBookshelf` mounts only the rows on screen, and it hears about a scroll at most once per drawn frame. The row above the focused one is never mounted, because a focused card sits at the top of the container, just past the edge of the row above. The row below can be missing when a held key on a slow TV sends several presses per frame. `mountShelfCard()` (`spatialNav.js`) brings the edge of the target row into view and dispatches the scroll event itself, so the card exists before focus moves. Every key event that has a row to go to moves the focus at once, by one row, in both directions, and no move is left over for later.
- **A short last row** has no card in some columns. Down then takes its last card and leaves `gridIntendedCol` alone, so Up returns to the column.
- **A held Up stops at the first row** on Library, Series, Collections, Playlists and Authors. Repeats (`event.repeat`) do not leave the grid. Going on to the toolbar or tab bar takes a fresh press. That press first finishes the scroll to the top, because the bars are only a target there, and scans the page again (`forgetPageScan()`).
- **Last resort** — if the focused card is gone for good, the visible card nearest to where it was takes the focus (`focusNearestCard()` in `gridNav.js`).
- **Opening a book card whose data has not arrived yet does nothing**, by tap or with Enter (`clickCard()` in the card). It used to open `/item/undefined`, which ends on Home.
- **Resting correction** — a `focusin` watcher in `listeners.js` re-asserts the intended column every 100 ms for ~2 s after a hijack, out-persisting the engine. Each tick no-ops once focus is already correct, only runs at rest (the keydown re-assert owns the column mid-scroll), and is time-boxed by `tvContext.lastVerticalNavAt` so it never overrides a deliberate first-card reset.
- The geometric `findVerticalTarget` fallback (grid-exit ArrowUp → toolbar) **must not write `gridIntendedCol`** — doing so poisoned the intended column with the engine's hijacked column, which was the original bug.

All grid state (`gridIntendedCol`, `gridIntendedX`, `lastGridIndex`, `lastGridPrefix`, `gridItemsPerRow`, `lastVerticalNavAt`, `gridCorrectionInterval`/`Until`) lives on `tvContext` and resets on route change, when the user switches between grid and list view, and when the shelf gets new content: another library, sort or filter (`resetGridMemory()`).

### The author pages: wrapped grids

Authors and an author's own page show all their cards at once in a wrapping flex grid (`data-tv-grid`), with the last row centered. Their cards have no index in the id, and the ones in the last row are not in the columns of the other rows. `findWrappedVerticalTarget()` therefore takes the rows from the cards' own positions (`offsetTop`), not from what is on screen, and remembers the chosen column as a position: `tvContext.gridIntendedX`, the middle of the card. The rules for it are those of `gridIntendedCol`: set by Left/Right and on entering the grid, never by Up/Down.

Authors follows the same rules as the shelves, the stop at the first row included. On an author's own page (`itemPage.js`) a held Up goes on past the first row and scrolls the biography back into view, and while the first book is still below the screen, Down scrolls through the biography. The Down that brings the first row onto the screen then shows it whole and leaves the focus there; the next one goes to the second row. Home does not use this: its rows scroll sideways on their own, so there is no fixed column, and a held Up goes on to the bars.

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
| More Info (from ellipsis) | Modal → Modal transition | Debounced — keeps original focus saved | Pop returns to original ellipsis, not intermediate modal |

The side drawer only slides out of view when it closes. It gives up the focus at once, so that OK does not press a button in it that is no longer in view.

### Modal Transitions

When one modal closes and another opens in quick succession (e.g., ellipsis → More Info), a debounce timer prevents the focus history from being corrupted. The original pre-modal element is preserved.

When both happen in the same tick (More menu → Add to Playlist), the second modal can open before the first one closes. `mixins/modalState.js` therefore keeps track of every open modal: `isModalOpen` and the `modal-open` class are cleared only when the last one closes. Whenever another modal is on top than before, it emits `top-modal-changed` on the event bus, and the engine focuses the first displayed item of that modal that is not a back arrow, unless the user has gone into it already. This is the only thing that gives a modal its first focus, except while a book is open: then the engine leaves it to `readerNav.js`. Do not rely on `isModalOpen` for it: the flag stays true when a modal opens over another one, or when one closes and another opens in the same tick.

**The modal on top** is `findTopModal()` in `plugins/tv/selectors.js`: the last modal in `<body>` that is not closing. The engine and the ebook reader both use it; do not query `body > .modal` yourself. `FullscreenModal.vue` slides out for 250 ms and carries `data-modal-closing` during that time. It gives up the focus at once, so the next key goes to what is below it.

The mixin also cleans up when a modal is destroyed while it is open, because its page or layout went away: the element leaves `<body>` at once, without the closing animation, and the flag and the class follow the same rule. The modal underneath only gets a new focus if the destroyed one had it. A modal that was never shown changes nothing.

### Inside an Open Overlay

- When a modal opens, `focusOpenModal()` focuses its first control that is laid out (`offsetWidth`) and is not a back arrow. A hidden one can't take focus, and the size on screen says nothing yet, because the modal is still growing from `scale(0)`.
- When the focused control goes away (a list is replaced by a form) or is disabled, `recoverFocusInOverlay()` finds a new place at once: the neighbor of a disabled control, otherwise the first text field, otherwise the first control that is not a back arrow.
- An overlay without any control in it (More Info) scrolls with Up/Down.

### Dropdown Lists

An open dropdown is an overlay: the engine keeps Up/Down inside the list and turns Enter into a click. The component moves the focus itself, only when `isAndroidTv` is set: into the list when it opens, back to the button when it closes. Back emits `close-dropdown` before anything else is closed.

`MultiSelect` opens its list when its text field gets focus, so there OK stays with the field (typing, keyboard). Down goes into the list, Enter switches an option on or off, Back returns to the field with the list closed.

### Focus-out Recovery

When the focused element disappears or is disabled, `registerFocusOutHandler()` finds it a new place after 200 ms: the player if it is fullscreen, else the page's Play button, else the first content element. A Play button that is disabled because playback is starting is waited for. When the page has nothing to focus yet, `refocusAfterContentChange()` goes on looking for about six seconds, under its usual rules, so it stops when the user has moved, an overlay is open or the page has changed. The recovery stays out of the way while an overlay is open or has just closed, because the overlay watchers restore focus themselves.

If focus is on `<body>` anyway, Up/Down on Home and on detail pages focus the visible control closest to where focus was lost (`findNearestControl()`).

---

## Ebook Reader

`plugins/tv/pageHandlers/readerNav.js`, registered by `registerReaderNav(store)` in `plugins/tv/index.js` **before** any other key listener. It does not go through `handleKeyDown`: while a book is open, a capture-phase `keydown` listener takes every key and stops it, so no other TV handler and no element on the hidden page sees one.

"A book is open" is `isReaderOpen(store)` in `utils/openReader.js`: `store.state.showReader` is true **and** the reader is on the page. The Back handler in `init.client.js` uses the same check. Do not test the store flag alone: only the default layout has a `Reader`, so on `/connect` nothing could act on the key.

### Keys

The innermost open layer gets the key. `currentLayer()` works it out from the store and the `data-tv-*` hooks on every press; there is no separate state to go stale.

| Layer | Left / Right | Up / Down | Enter | Back |
|---|---|---|---|---|
| Page | Previous / next page | Up opens the toolbar | Opens the toolbar | Closes the book |
| Page (MOBI, no pages) | — | Scroll | Opens the toolbar | Closes the book |
| Toolbar | Move between buttons | Down closes it | Activates | Closes the toolbar |
| Modal (contents, settings, comic pages, comic info) | Change a slider or toggle | Move between rows, wrapping at the ends | Activates | Closes the modal |

Page and toolbar actions are sent to `Reader.vue` as `ebook-remote` events on `$eventBus` (`next`, `prev`, `show-toolbar`, `hide-toolbar`). Back arrives through Capacitor's `backButton` in `init.client.js`, which emits `close-modal` or `close-ebook`; on TV, `Reader.vue` answers `close-ebook` by closing the toolbar first if it is open.

Held keys: the general rule in `index.js` never sees a key while a book is open, so the reader has its own, with the same result: a held Enter acts once. Opening the toolbar does not go on to press its close button. The reader also drops the repeats of whichever key was held as the book closed, arrows included, so closing does not press Read again or move focus on the page. A held Left/Right turns one page per 300 ms.

### Focus

Exactly one element (`owned`) may have focus while a book is open: the reader root, a toolbar button or a modal row. Anything else that takes focus is corrected at once from `focusin` / `focusout` / window `blur`. That covers the native focus engine, and the focus-out and content-change timers in `listeners.js`, so none of those need to know about the reader. The first focus of a modal does: it checks `isReading()` and leaves the modal to the reader. A modal row that gets the focus is scrolled into view in its list.

- **Iframes.** EPUB and MOBI pages are iframes. When one takes focus, key events go only to its own document. Focus is pulled back to the reader on window `blur`, and each iframe's document also has the reader's key listener, for a key that arrives before that. epubjs adds iframes as chapters load, so a `MutationObserver` finds them.
- **Closing.** Focus returns to the element that opened the book, and is held there for one second or until the next key press, because recovery timers from a just-closed modal may still be running. If the page was redrawn meanwhile, the element's fingerprint is used. If the route has changed, neither is used. A modal that is still open after the book is gone keeps the focus.
- **Layout change.** A new sign-in can replace the default layout while a book is open. `Reader.vue` then clears `showReader` as it is destroyed, and its open menus go with it (see *Modal Transitions*), so the sign-in page gets the remote.
- **Fullscreen player.** It is drawn above the reader. While it is up, the reader steps aside: the player gets the keys, and Back closes the player before the book.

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
3. `display !== 'none'`, `visibility !== 'hidden'`, `opacity !== '0'`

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
