# Changelog

All notable changes to the Android TV fork of audiobookshelf-app are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to a fork-specific patch/minor versioning convention (`android-tv-vX.Y.Z`) tracked separately from the upstream `package.json` version.

Entries below are quoted from `docs/PR_DESCRIPTION.md` where that file has a per-version section; pre-v1.0.6 versions are summarized from the GitHub release notes and `memory/todo_abs_app.md` Shipped section.

## [Unreleased]

### Fixed

- **fix(tv): leaving the app no longer breaks sign-in, folder choice, downloads or progress** — on Android TV the app closes itself when you leave it, and it also did so when it opened another screen itself. OpenID sign-in could not finish, a chosen download folder was lost, and a running download was dropped. The app now stays open, with audio paused, while it waits for a screen it opened or for a download, and closes when the last download ends. A download counts from the moment you press the button. If you already left the app, it closes right after the last download, so you do not see an error if one failed; the book is then not listed as downloaded, and you can download it again. Before closing it saves the current position on the device, so up to 15 seconds of progress, or a seek made while paused, is no longer lost. While the app waits in the background, nothing starts to play, not even with the play key of the remote or when a book you had just started is ready; press Play when you are back. If audio was still loading when you left, the time until you return does not count as listening. (`MainActivity.kt`, `DownloadItemManager.kt`, `AbsDownloader.kt`, `ApiHandler.kt`, `MediaProgressSyncer.kt`, `DbManager.kt`, `PlayerListener.kt`, `PlayerNotificationService.kt`)
- **fix: a failed download no longer hangs, blocks other downloads or damages your library** — this also changes phones and tablets. When a download to the app's own storage broke off or the server answered with an error, it could stay at "downloading" forever, or a cut-off file was added to the library. The broken file is now deleted. If any audio or ebook file of a book or podcast episode fails, or cannot be found in your folder afterwards, the whole download now counts as failed, on phones and tablets as well as on TV: the app shows an error, adds nothing to the library, and you can download it again. The files that did arrive stay on the device, in the app's own storage and in a folder you chose alike, and take up space until you download the book again. Before, a book in a folder you chose yourself was added without the files that failed, and without a word about it. If only the cover fails, the book is still added. Audio files of the types `.webm`, `.mpg` and `.mpeg` are now found in a folder you chose yourself; before, they never were. A podcast called "Daily" is no longer looked for in the folder of "The Daily", which made a good download fail. A file that cannot be started or moved no longer holds up the other downloads. Two books whose files have the same name, for example `1.mp3`, no longer get mixed up when they are downloaded to your own folder at the same time; before, one could end up with the audio of the other. A book that is already on the device is no longer deleted before it is downloaded again: a file is replaced only once its new copy is complete, and if a file fails, the book stays in the library as it was. A download started after closing and reopening the app no longer waits forever behind one that is still running, and a book with several files is no longer added to the library more than once. Each file now uses the login that its server has when that file starts, not the one from when you pressed download, which lasts only an hour; and the app no longer writes the login of a download to the device's log. (`DownloadItemManager.kt`, `DownloadItemPart.kt`, `InternalDownloadManager.kt`, `FolderScanner.kt`, `AbsDownloader.kt`, `MainActivity.kt`)
- **fix: downloading a series skips the books you already have** — also when they are in a folder you chose yourself. Before, those were downloaded again. (`pages/bookshelf/series/_id.vue`)
- **fix: the message for a failed download says that it failed** — it used to say that the download was complete. English only; the translations keep their old text for now. (`strings/en-us.json`)
- **fix: listening time is no longer counted twice, and each book keeps its own position** — this also changes phones and tablets. Time was counted twice after a failed sync, and a change of the device's clock while playing could add or take away listening time, here and on the server, or lose your position. On a slow connection, playing on before the server had answered a pause stopped the saving of your progress until you paused again, and closing the player then lost it; starting another book just after closing one could do the same. The position of a book could also be saved for the one you played before it: when you chose another book in Android Auto, or when you paused and played the old book while the new one was still loading. When the server could not start a book you chose, the one that kept playing was no longer saved until you paused it and played it again. A book started while the app was still waiting for the server to start another one was not saved until you paused it and played it again, and on a cast device a newly chosen book could start up to 30 seconds too early. (`MediaProgressSyncer.kt`, `DbManager.kt`, `AbsDatabase.kt`, `PlayerNotificationService.kt`, `AbsAudioPlayer.kt`)
- **fix: EPUB books open again** — a dependency update had moved `epubjs` from 0.3.93 to 0.4.2, an abandoned 2018 rewrite whose `ePub()` returns a Promise, so the reader failed before showing a page. Back on 0.3.93, and Dependabot's version updates skip 0.4.0 and later. A security update for `@xmldom/xmldom` can still propose 0.4.2, as the one that caused this did, so a PR like that has to be turned down by hand. The old `@xmldom/xmldom` 0.7 that 0.3.93 asks for is replaced by the maintained 0.8 line. No release shipped with the broken version. Compared with v1.0.11, scripts inside a book no longer run, and the table of contents also shows headings without a page of their own, such as "Part Two"; tapping one only closes the list. (`package.json`, `EpubReader.vue`, `.github/dependabot.yml`)
- **fix: the PDF reader no longer turns data from a PDF into code** — an old option in the PDF library is now switched off. Pages look the same. (`components/readers/PdfReader.vue`)
- **ci: Dependabot auto-merge runs again** — GitHub now blocks the `pull_request_target` trigger on public repositories by default, so every auto-merge run since 2026-12-11 failed at startup and green Dependabot PRs stayed open. The workflow now uses `pull_request` with the same explicit permissions. (`.github/workflows/dependabot-auto-merge.yml`)
- **ci: auto-merge holds 0.x minor bumps for review** — `epubjs` 0.3 to 0.4 counted as a minor bump and merged on a green build although it broke the EPUB reader. A Dependabot PR now merges itself only when every package in it is a known patch bump, or a known minor bump of a 1.x or later version. Every new commit on a PR calls off an earlier decision to merge and is judged again; when a person pushes to the PR, reopens it or re-runs the check, merging that commit is left to a person. (`.github/workflows/dependabot-auto-merge.yml`)
- **ci: every PR gets the required build check** — a PR that touched only `ios/` or `readme.md` skipped the build, so the required check never reported and the merge stayed blocked. (`.github/workflows/build-apk.yml`)

Found in a review of the TV navigation engine. The `fix(tv)` entries are TV-only.

- **fix(tv): focus no longer gets lost behind the fullscreen player** — after setting or canceling a sleep timer, the remote moved around on the hidden page and Back was the only way out. Focus now stays in the player, and if it ever ends up behind it, the next key press brings it back. (`plugins/tv/focusEntry.js`, `listeners.js`, `index.js`)
- **fix(tv): the app no longer takes focus away while you are doing something else** — search results that arrived while you were typing cut off the rest of the word, a slow Library load pulled you back from the tab you had moved to, and a server scan sent you back to the first author. (`plugins/tv/focusEntry.js`, `userActivity.js`)
- **fix: "Add to Playlist" and "Open RSS Feed" from the More menu work with the remote, and Back closes them** — Back used to leave the page and keep the window open on top of the next one. The Back button problem also affected phones and tablets and is fixed there too. (`components/modals/Modal.vue`, `FullscreenModal.vue`, `mixins/modalState.js`)
- **fix(tv): Down from the tab bar goes to the toolbar and then to the first row** — it used to jump straight to the second row. (`plugins/tv/spatialNav.js`, `pageHandlers/gridNav.js`)
- **fix(tv): the Library list view works with the remote** — rows can be focused and opened, Right reaches the play button and Left goes back to the row. (`components/cards/LazyListBookCard.vue`, `plugins/tv/`)
- **fix(tv): Back from a book returns to the same book after you change the sort or filter** — it used to go to the first book. (`plugins/tv/focusMemory.js`)
- **fix(tv): leaving a page that is still loading no longer disturbs the next page** — the next page could scroll by itself and move focus. (`plugins/tv/focusMemory.js`, `listeners.js`)
- **fix(tv): item history, playlists and collections with a long description, and the list of running downloads can be scrolled** — item history and running downloads stopped at the first screen, and a long description kept you from reaching the items below it. (`plugins/tv/scrollHelpers.js` and the four pages)
- **fix(tv): focus comes back when playback fails to start** — on a book page, and on Home, Up and Down now always find a control again. (`plugins/tv/listeners.js`, `pageHandlers/itemPage.js`)
- **fix(tv): bookmarks can be opened, edited, deleted and created with the remote** — the same goes for choosing a podcast in the search results and episodes in a podcast feed. (`components/modals/BookmarksModal.vue`, `BookmarkItem.vue`, `PodcastEpisodesFeedModal.vue`, `pages/bookshelf/add-podcast.vue`)
- **fix(tv): the remote no longer controls the page hidden behind an open ebook** — Enter could start playback behind the book. (`plugins/tv/pageHandlers/readerNav.js`)
- **fix: an open ebook no longer gets in the way of signing in again** — if the server asked for a new sign-in while a book was open, for example when the connection came back during offline reading, the app still thought the book was open. The first Back on the sign-in page did nothing, an open table of contents stayed on top of the page, and the old book opened again after signing in. The book and its menus now close with the page they belong to, on phones, tablets and TV. (`components/readers/Reader.vue`, `mixins/modalState.js`, `utils/openReader.js`, `plugins/init.client.js`)
- **fix: Back works again after the app leaves a fullscreen player** — if the server asked for a new sign-in while the player filled the screen, the app still thought the player was there, and Back could do nothing afterwards. Also on phones and tablets. (`components/app/AudioPlayer.vue`, `utils/openReader.js`, `plugins/init.client.js`)
- **fix(tv): a quick second OK no longer presses what is behind a window that is just opening** (`plugins/tv/index.js`)
- **fix(tv): the Filter window opens with the focus ring on its first option** — with no filter set there was no ring until you pressed an arrow. The custom sleep time windows in Settings no longer open on the back arrow. (`plugins/tv/overlayFocus.js`)
- **fix(tv): with two windows open, the remote works in the one on top** — it used to work in the one below, and in a window that was already closing. (`plugins/tv/selectors.js`, `overlayFocus.js`, `mixins/modalState.js`)
- **fix: a window closes when the page it belongs to goes away** — it used to stay on top of the next page. Another window that is still open stays, and Back closes it. Also on phones and tablets. (`mixins/modalState.js`)
- **fix(tv): quick Up/Down presses in a grid no longer jump to the first row** — and quick presses no longer move further after you let go. (`plugins/tv/pageHandlers/gridNav.js`, `itemPage.js`)
- **fix(tv): fast scrolling up works like fast scrolling down** — in Series, Collections and Playlists the ring disappeared after two or three rows and came back on the first card of the list, so OK or Back went to the wrong one. In the Library it moved only one row for every two steps and went on after the button was released, up into the toolbar and the search button. Now every step is one row, the ring stays on a card in your column, and it stops when you let go. Holding Up stops at the first row; press Up again for the toolbar or the tabs. On a slow TV, holding Down no longer loses the ring either. (`mixins/bookshelfCardsHelpers.js`, `plugins/tv/spatialNav.js`, `pageHandlers/gridNav.js`)
- **fix(tv): Authors scrolls like the other lists** — holding Up ran past the first row into the top bar, a quick press could move the ring half a second late, and going down into the last row and up again ended in another column. Now holding Up stops at the first row there too, every press moves one row at once, and the ring returns to your column. The books on an author's own page keep the column as well. (`pages/bookshelf/authors.vue`, `pages/author/_id.vue`, `plugins/tv/spatialNav.js`, `pageHandlers/gridNav.js`, `itemPage.js`)
- **fix(tv): no more late moves at the ends of a list** — two quick presses of Down into a last row that is not full, or of Up out of the second row, moved the ring only once, and then again about half a second after you had let go. (`plugins/tv/spatialNav.js`, `pageHandlers/gridNav.js`)
- **fix(tv): dropdown lists work with the remote** — on Local Folders no media type could be chosen, so no folder could be added. OK opens the list, Up and Down move in it, OK chooses and Back closes it without leaving the page. The folder and genre lists of the new-podcast form work too, and that form now scrolls, so its Submit button can be reached, and so can its Back row. (`components/ui/Dropdown.vue`, `MultiSelect.vue`, `plugins/init.client.js`, `plugins/tv/overlayFocus.js`, `scrollHelpers.js`)
- **fix(tv): checkboxes work with the remote** — "Auto download episodes" for a new podcast and the options of an RSS feed, including the ones on its Advanced tab. (`components/ui/Checkbox.vue`, `RssFeedMetadataBuilder.vue`, `plugins/tv/`)
- **fix(tv): the focus ring no longer disappears inside a window** — after opening the form for a bookmark or a custom sleep time, or when a button is grayed out, it is on a sensible control at once. The back arrows of the custom sleep time and the New Playlist form can be reached, and More Info scrolls with Up and Down. (`plugins/tv/overlayFocus.js`, the sleep timer windows, `BookmarksModal.vue`, `AddCreateModal.vue`)
- **fix: opening a book that is still loading no longer sends you to Home** — with a tap on a phone or OK on a TV. It does nothing until the book is there. (`components/cards/LazyBookCard.vue`, `LazyListBookCard.vue`)
- **fix(tv): holding OK acts once** — a held button on a remote sends the key again and again, and every repeat counted. Play/pause and the switches in Settings flipped back and forth, the Library jumped between grid and list view, and playing an episode, connecting to a server or submitting a new podcast happened several times. Plus and minus for the playback speed and the sleep timer, and the jump and chapter buttons of the player, still go on while you hold them. Submitting a new podcast twice in a row also sends it only once now, on phones too, and there holding Enter on a hardware keyboard no longer flips play/pause or a dropdown list back and forth. (`plugins/tv/index.js`, `userActivity.js`, `components/forms/NewPodcastForm.vue`, `components/app/AudioPlayer.vue`, `components/ui/Dropdown.vue`)
- **fix: the whole time cell of a chapter can be tapped again** — on phones and tablets only the digits themselves reacted. (`components/tables/ChaptersTable.vue`)
- **fix(tv): one press of Enter does one thing** — switching server, disconnecting and picking a library ran twice. (`plugins/tv/overlayFocus.js`)
- **fix(tv): text fields and sliders get their own keys** — Enter submits a form in a window, and Left/Right move the text cursor or the slider. (`plugins/tv/overlayFocus.js`, `index.js`)
- **fix(tv): closing a window goes straight back to the button that opened it** — focus used to visit the first book on the way. (`plugins/tv/listeners.js`, `index.js`)
- **fix(tv): the top bar works on the Logs and Stats pages** — Left and Right did nothing there on Logs, and Stats pulled focus back down into the page. (`plugins/tv/pageHandlers/logsContainer.js`, `statsPage.js`, `listeners.js`)
- **fix(tv): Up from a last row that is not full keeps the column** (`plugins/tv/spatialNav.js`)
- **fix(tv): Down goes straight down after you change the library, the sort or the filter** — in a library with fewer books per row it skipped rows, and after a new sort it moved sideways into the column you were in before. (`plugins/tv/listeners.js`)
- **fix(tv): a quick Down in a window that is just opening is no longer undone** — the ring jumped back to the first item. (`plugins/tv/listeners.js`)
- **perf(tv): faster key response on long pages** — with 500 podcast episodes, one key press now checks about 35 elements in detail instead of about 2,500. (`plugins/tv/visibility.js`, `spatialNav.js`)
- **chore(tv): removed code that never ran** — the author page handler (`pageHandlers/authorPage.js`), and two saved focus fields that nothing read.

### Changed

- **ci: GitHub now builds and signs every release** — pushing an `android-tv-vX.Y.Z` tag builds the app, signs it, checks it and publishes the release, so the provenance attestation now truly covers the build. A manual dry run does the same with throwaway keys and publishes nothing. The old workflow, which attested APKs built on a workstation, is gone. How to release: `docs/RELEASING.md`. (`.github/workflows/release.yml`, `scripts/release/`)
- **ci: dependency updates to the release workflow wait for a person** — a Dependabot PR that changes `release.yml` or `scripts/release/` no longer merges itself, because the release job runs those files next to the signing keys. (`.github/workflows/dependabot-auto-merge.yml`)
- **build: releases move to a new signing key** — updates install over the current app as usual on every supported Android version. Android 13 and later check the new release key; Android 12L and older keep checking the old one.
- **build: released apps show the fork's own version** — the side drawer, Android's app info and the server's session list now show, for example, 1.0.12 instead of upstream's 0.13.0-beta. The internal version code now rises with every release. (`android/app/build.gradle`, `nuxt.config.js`)
- **fix(tv): the volume buttons keep changing the volume while an EPUB is open** — turning pages with the volume buttons is on by default, so on Android TV an open EPUB could take over the remote's volume buttons. It is now always off on TV, and its two rows are gone from the reader settings there. Phones and tablets keep the setting, and saved values are not changed. (`components/readers/Reader.vue`)
- **deps: security updates for the network library and the build tools** — `axios`, which downloads EPUB, comic and MOBI books from the server, moves from 0.21.4 to 0.36.0, and `defu` and `ws` move along with it. The build tools get fixed versions of `minimatch`, `picomatch`, `postcss-selector-parser`, `postcss-url` and `sucrase`. No attack on the app through any of these is known. Nothing looks or works differently. (`package.json`, `package-lock.json`)
- **deps: update the Android network library** — `okhttp` moves from 4.9.2 to 4.12.0, with a newer `okio` underneath. Nothing looks or works differently. (`android/app/build.gradle`)
- **docs: open the whole upstream series instead of gating it in waves** — `docs/PR_DECOMPOSITION_PLAN.md` no longer describes the three sequential waves it was originally planned around. PRs 1-4 opened 2026-06-06 and sat 11 weeks with zero maintainer engagement, so the pacing bought nothing and kept the remaining six PRs invisible. The wave-structure section is replaced by a submission structure describing the series as fully open, with the 1/2/3 layering reframed as a merge-order dependency graph rather than a gate; the table's `Wave` column became `Layer`; the shared-file rebase pairs, the PR5/PR6 stack, and the two companion PRs are documented; the effort estimate became a status table; and a private local filesystem path was dropped from the reference list. (fork PR #66)
- **docs: mark `docs/PR_DESCRIPTION.md` as a superseded historical draft** — it holds pre-submission draft copy under the retired 9-PR numbering and wave structure. All twelve PR descriptions are now live upstream, so the drafts are no longer the source of truth; a banner points at the live PRs rather than duplicating them into a second file that would drift again.

### Added

- **feat(tv): read ebooks with the remote** — on Android TV a book used to open, but the remote kept working on the hidden page behind it. Now Left and Right turn pages, Up or Enter opens the toolbar, and Back closes the innermost thing first: a menu, then the toolbar, then the book. The table of contents, the reader settings and the comic page and info menus can all be used with the remote. MOBI books have no pages, so Up and Down scroll them. Closing the book puts focus back on the Read button. EPUB, PDF, comic and MOBI; phones and tablets are unchanged. (`plugins/tv/pageHandlers/readerNav.js`, `components/readers/*`, `plugins/init.client.js`, `assets/css/tv-focus.css`)

## [1.0.11] — 2026-06-06

The **v1.0.11 bundle** — TV init hardening (I2), spatial-nav performance (I4), selector robustness (I5), loading-dot color, and a side-drawer fix that hides the browser-only "Go to Web Client" action on Android TV. Verified via the full 13-batch on-device smoke on the Google TV Streamer 4K.

### Fixed

- **fix(tv): CSS-injection race (I2)** — inject the `android-tv` class at `WebViewClient.onPageStarted` (via a Capacitor `WebViewListener` registered on the bridge) so it lands before the Nuxt TV plugin boots, replacing the previous `webView.post {}` that raced page-script execution. The `webView.post` injection is retained as an idempotent backup, and `plugins/tv/index.js` now polls ~5s for the class as a JS-side fallback. (`MainActivity.kt`, `plugins/tv/index.js`)
- **fix(tv): grid focus column drift on fast vertical scroll** — on the virtualized bookshelf grids (library / series / collections / playlists), a fast Down-scroll could land focus in the wrong column (deterministically the last column) instead of the one you started in. Root cause: the `LazyBookshelf` virtualizer `el.remove()`s the focused card mid-scroll, and the **native Android-TV focus engine** then re-homes focus to an edge column — invisibly to our JS recovery, which only acts when focus falls to `<body>`. Fix (TV-only, in `plugins/tv/`): track the user's **intended column** in memory (`tvContext.gridIntendedCol`, set only on Left/Right + first focus), and on each Up/Down take the row from where focus actually is but **re-assert the intended column** (`findShelfVerticalTarget` → `(row ± 1) × itemsPerRow + intendedCol`, focused by id). A `focusin` watcher (`plugins/tv/listeners.js`) then re-asserts the intended column every 100 ms for ~2 s after a hijack — out-persisting the engine — each tick a no-op once focus is already correct, gated to the at-rest moment and time-boxed so it never touches a deliberate first-card reset. Geometry still handles grid-exit (ArrowUp → toolbar) and non-shelf pages (authors).
- **fix(tv): hide "Go to Web Client" in the side drawer on Android TV** — Android TV devices typically have no web browser, so the side drawer's "Go to Web Client" action dead-ended when invoked. It is now gated behind the existing `isAndroidTv` store state in `components/app/SideDrawer.vue` and hidden on TV; phone and tablet are unchanged.

### Changed

- **perf(tv): spatial-nav rect caching (I4)** — `findVerticalTarget` / `findHorizontalTarget` (`plugins/tv/spatialNav.js`) snapshot each candidate's `getBoundingClientRect()` once per keypress into an ephemeral `Map`, eliminating the repeated forced reflows previously incurred inside the filter + `sort` comparators (O(n log n) layout flushes per D-pad press). Also hoisted an invariant container rect out of the `restoreFromFingerprint` loop in `plugins/tv/focusMemory.js`.
- **refactor(tv): stable selector hooks (I5)** — replaced fragile Tailwind utility-class selectors for the side drawer and primary Play button with `data-tv-overlay="side-drawer"` / `data-tv-target="play-button"`, resolved via a new shared `plugins/tv/selectors.js` (`findVisibleSideDrawer()` / `findPlayButton()`). Drawer hook bound to open-state; play-button hooks on item / episode / playlist / collection detail pages. (`components/app/SideDrawer.vue`, 4 detail pages, `plugins/tv/{overlayFocus,listeners,focusEntry,selectors}.js`)

### Added

- **feat(tv): loading-overlay dots follow the focus color** — on Android TV, `components/ui/LoadingIndicator.vue` dots use `var(--tv-focus-color)` via a `tv-focus-dots` hook + one TV-gated rule in `assets/css/tv-focus.css`, matching the user's chosen focus-ring color live (zero JS). Phone/tablet unchanged (green).

## [1.0.10] — 2026-06-02 — Internal refactor: modularize tv-navigation.js into plugins/tv/

### Internal (no user-visible changes)

- **refactor:** Split `plugins/tv-navigation.js` (1,675-line monolith) into 18 focused modules under `plugins/tv/`. Behavior-preserving file split — every function moves with same name + signature, module-level mutable state migrated 1:1 into a `tvContext` singleton object. New structure:
  - `plugins/tv/index.js` (138 LOC) — Nuxt plugin entry + slim `handleKeyDown` dispatcher
  - `plugins/tv/context.js` (65 LOC) — singleton state (9 properties)
  - `plugins/tv/listeners.js` (406 LOC) — `registerAllTvListeners` orchestrator + 5 sub-registration functions (router, player watchers, focus-out, overlay watchers, eventBus subscribers)
  - 8 kit modules: `visibility.js`, `scrollHelpers.js`, `focusColor.js`, `focusMemory.js`, `spatialNav.js`, `overlayFocus.js`, `focusEntry.js` (plus `context.js`)
  - 8 page handlers under `plugins/tv/pageHandlers/`: `playerNav`, `episodeRow`, `logsContainer`, `navBarEscape`, `statsPage`, `itemPage`, `authorPage`, `gridNav`
- **chore(plugins):** `nuxt.config.js` plugin entry path updated from `@/plugins/tv-navigation.js` to `@/plugins/tv/index.js`.
- **Why:** Foundation for upstream PR submission series (9 PRs replacing #1843). Single source of truth for fork + upstream PRs; eliminates dual-maintenance overhead the monolithic structure would have required. Verified clean via `npm run generate` + `assembleRelease` after each major extraction milestone. Full design rationale at `docs/superpowers/specs/2026-05-18-pr-decomposition-and-fork-modularization-design.md`; implementation plan at `docs/superpowers/plans/2026-05-18-v1.0.10-modularize-tv-navigation.md`.

### Security (parallel hardening pass landed 2026-05-19; repo-level, not part of the APK but at the same release timeframe)

- **chore(security):** Enabled GitHub secret scanning + push protection (settings only, no code change).
- **chore(security):** Enabled Dependabot vulnerability alerts + Dependabot security updates.
- **chore(security):** Configured CodeQL default setup for `javascript-typescript`, `java-kotlin`, and `actions` (scan results visible in repo Security tab).
- **chore(security):** Added `.github/dependabot.yml` on master — three ecosystems with per-ecosystem target branches (npm + gradle → `android-tv-dpad-navigation` where active dev happens; `github-actions` → master). Weekly Monday 08:00 ET, 5-PR/ecosystem cap.
- **chore(security):** Created two repository rulesets:
  - "Protect android-tv-dpad-navigation" (enforcing): deletion + non-fast-forward + linear history + required signatures + pull request (0 reviewers required, self-approve OK).
  - "Protect release tags" (enforcing): deletion + non-fast-forward on `android-tv-v*`.
- **chore(security):** Added `.github/workflows/attest-release-apk.yml` — generates Sigstore SLSA-v1.0 build-provenance attestation on every `android-tv-v*` release published. Downstream installers can verify with `gh attestation verify <apk> --repo bilbospocketses/abs-app`. Triggers on `release: published` (not on tag push) so the existing local-APK-build flow is preserved (CI does NOT build the APK — it attests the one you uploaded with the release).
- **Note on workflow hardening (Phase 3, considered then reverted):** A pass to SHA-pin Actions + add per-job permissions in the 5 inherited workflow files was shipped as PR #13 and immediately reverted as PR #15. Rationale: the workflow files are upstream-owned; modifying them creates ongoing upstream-sync merge cost without value visible to the upstream maintainer in the 9-PR TV series. The hardening is deferred to a goodwill upstream PR (`todo_abs_app.md` item 17) once the maintainer relationship is established via the 9-PR series acceptance.

## [1.0.9] — 2026-05-14 — Upstream v0.13.0-beta sync (cover image + progress sync fixes)

### Changed
- Synced upstream `advplyr/audiobookshelf-app` to `v0.13.0-beta` (40 commits).
- Cover image color sampling now uses CapacitorHttp, fixing the case where the WebView strips the origin header from cover requests.
- Focus-regain progress sync no longer double-fetches when the app returns to the foreground while connected to a server.
- 30+ second socket reconnects now reconcile media-open progress on resume.
- Removed several debug log statements (upstream cleanup).

### Added
- Belarusian and Bulgarian language options (upstream).
- Podcast episode results included in search (upstream).

## [1.0.8] — 2026-04-25 — User-Customizable Focus Ring Color (TV-only)

Adds a TV-only Settings control that lets the user pick the D-pad focus-ring color from a curated set of 7 high-contrast presets, plus the underlying refactor that makes the runtime override possible. Zero effect on phone / tablet / iOS.

### Added

- **`components/ui/TvFocusColorPicker.vue` (new)** — Horizontal swatch row of 7 buttons (ABS Green default · Sky · Amber · Red · Violet · Yellow · White). The currently-in-use swatch carries a `★` glyph (white char with black halo so it reads on every fill including white). D-pad focus draws a black inner edge + outer band in `var(--tv-focus-color)` via box-shadow — the black band keeps the indicator readable when the focused swatch is the same color as the focus ring itself, and box-shadow takes no layout space so swatches don't shift between focused/unfocused states. Component is TV-agnostic; the parent handles `isAndroidTv` gating.
- **`pages/settings.vue`** — new v-if=isAndroidTv "TV Settings" section at the top of the page hosting `<TvFocusColorPicker>`. Adds `isAndroidTv` and `tvFocusColor` computeds plus a `setTvFocusColor` method that dispatches `updateUserSettings`. The `mt-10` spacer on the next section header is gated to TV only so phone layout is byte-identical to before. Section header / row label are hardcoded English on this fork (not routed through `$strings`) to avoid touching `strings/en-us.json`; i18n migration deferred until after upstream PR acceptance.
- **`store/user.js`** — new `tvFocusColor: '#1ad691'` key on the initial `state.settings` object. Rides the existing `updateUserSettings` / `loadUserSettings` / `$localStore.setUserSettings` pipeline alongside `playbackRate`, `collapseSeries`, etc. Persistence model is the same single device-wide `'userSettings'` Capacitor Preferences key every other setting uses — not per-user, matching the existing app contract.
- **`plugins/tv-navigation.js`** — new `VALID_TV_FOCUS_HEXES` allowlist + `applyTvFocusColor(value, store)` helper at module scope. Inside `registerTvListeners`, an initial-apply call handles the case where `loadUserSettings` finishes before TV nav init runs, then a `user-settings` event-bus subscriber writes the chosen hex into `--tv-focus-color` on `<html>` for every later change. Stored values not in the allowlist self-heal back to default by dispatching a corrective `updateUserSettings`.

### Changed

- **`assets/css/tv-focus.css`** — the hardcoded `#1ad691` literal was repeated 8 times across every focus-ring presentation (border overlays, modal left-accents, drawer accents, generic outlines, settings dropdowns, player controls, etc.). Extracted to a single `--tv-focus-color` CSS custom property defined on `:root.android-tv`. All 8 sites now reference `var(--tv-focus-color)` so a single setProperty call retints every surface.

### Verification

- 26-item manual test checklist passed on Google TV Streamer 4K, including a non-default-color regression pass over all 8 I8 focus surfaces and a smoke run of the v1.0.5/v1.0.6 42-item TV checklist with the picker landed.

## [1.0.7] — 2026-04-21 — Post-v1.0.6 Regression Fixes (TV-only)

Three pre-existing regressions surfaced during the v1.0.5+v1.0.6 QA pass — each was present in v1.0.5 and earlier but not caught until a thorough 42-item manual test run. All three fixes are TV-gated and have zero effect on phone/tablet/iOS.

### Fixed

- **History option no longer breaks the fullscreen player** (`components/app/AudioPlayer.vue`) — Selecting History from the fullscreen audio player's ellipsis menu on TV collapsed the player into a stale mini-player state (mini player was retired in an earlier release). Fix: hide History from the fullscreen ellipsis on TV via an `isAndroidTv` guard on the menu-item conditional. History remains accessible from book detail pages, the normal entry point.
- **Library sort modal D-pad wrap-around** (`plugins/tv-navigation.js`) — D-pad Down from the last option in a long sort modal (13-option library sort) wrapped to whatever option happened to be visible in the viewport (typically a middle item) instead of the first option. Root cause: the overlay focusable filter was rejecting scrolled-off-screen items via a viewport check, so the "wrap to index 0" landed on index 0 of the trimmed visible set rather than the full list. Fix: added an `ignoreViewport` option to `isVisible` and `getAllFocusable`; `handleOverlayNavigation` now passes `{ ignoreViewport: true }` so the full logical list is the navigable set regardless of scroll position. `scrollIntoView` (already called after focus) brings the newly-focused item into view. Main-page navigation is unchanged — bookshelf scroll still filters by viewport.
- **Playlist row play-button fingerprint preserved across player close** (`plugins/tv-navigation.js`) — Starting playback from an individual book's play button inside a playlist, then closing the fullscreen player, landed focus on the playlist's primary "Play Playlist" button instead of the row the user started from. Root cause: two interacting problems. (a) No fingerprint was being saved for the pre-playback focus since the route doesn't change when the fullscreen player opens (it's an overlay). (b) Three separate code paths raced to call `focusFirstContentElement()` on close, and Android TV's native focus engine aggressively re-focused a nearby button (the primary Play) the instant the player's focused element unmounted. Fix: save fingerprint synchronously via a dedicated `store.watch` on `playerStartingPlaybackMediaId` (committed inside `playClick` before any async). Added `focusAfterPlayerClose` helper that unconditionally restores the saved fingerprint if one exists (overriding the native engine's recovery guess), falling back only when no fingerprint was saved AND no element is currently focused. Routed all three player-close paths (Back button, MutationObserver, session watch) through the helper so the race no longer matters.

## [1.0.6] — 2026-04-20 — Screensaver Prevention During Playback (TV-only)

Addresses a user-reported issue where the Chromecast with Google TV / Android TV Ambient Mode screensaver engaged during playback and killed audio after ~10 minutes of inactivity. Per Android TV developer guidance, audio should continue through Ambient Mode automatically — but CCwGTV firmware behavior diverges from the docs and stops playback regardless. This fix works around that platform quirk.

### Fixed

- **`components/app/AudioPlayer.vue`** — new `updateKeepAwake(shouldKeepAwake)` helper, TV-gated via the `isAndroidTv` Vuex state. Wired into `onPlayingUpdate` (chokepoint for every play↔pause transition) and `endPlayback` (chokepoint for all session teardown: close, failure, fullscreen-collapse-close, component destroy).
- Uses `@capacitor-community/keep-awake` — already in the dependency tree via the e-reader (`Reader.vue`). No new dependencies.
- Try/catch around plugin calls; plugin errors are logged but never disrupt playback.
- Behavior on phone / tablet / iOS: unchanged — the `isAndroidTv` gate returns early.
- Behavior during paused playback on TV: wake lock released; screensaver engages normally; standard Android TV "Home after ~30 min" behavior applies, matching every other TV media app.

## [1.0.5] — 2026-04-13 — Audit Fix Pack (TV-only)

Full audit fix pack landed: H1, H2+M1, H3, H4, M2, M3+M4, M10+M14. Refocus interval stacking + focusLossTimer cleanup are the headline fixes. See PR #1843 squash structure (`14034b87`) for the consolidated view.

## [1.0.4] — 2026-04-10 — Back Arrow Fingerprint Fix (TV-only)

Back arrow now correctly restores fingerprint focus on Android TV.

## [1.0.3] — 2026-04-10 — Connect Page D-pad Overhaul (TV-only)

Connect page reworked for D-pad navigation.

## [1.0.2] — 2026-04-09 — Server/User Screen, Bug Fixes, Player Changes, Docs (TV-only)

Server / user screen polish, miscellaneous bug fixes, audio player changes, and TV documentation expansions.

## [1.0.0] — 2026-04-07 — Initial Android TV PR Submission

Initial Android TV support submitted to `advplyr/audiobookshelf-app#1843`. Leanback launcher integration, device detection, CSS-class-based TV scoping, spatial D-pad navigation, focus ring styling, focus memory across navigation, overlay focus trapping, fullscreen audio player with full D-pad nav, author detail page, app termination on TV exit, TV user guide, CastOptionsProvider crash guard. See `docs/PR_DESCRIPTION.md` for the full file-by-file breakdown.
