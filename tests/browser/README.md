# Browser tests

These tests run the app's real web build in a headless Chromium and use it the way a person does: with arrow keys, Enter and Back. They run on every pull request as the check `browser-tests`.

They cannot show anything that lives in the Android code: real playback, the on-screen keyboard, or how one brand of TV behaves.

## Run them

```
npm ci && npm run generate               # in the repo: writes the web build to dist
npm ci --prefix tests/browser
node tests/browser/node_modules/@playwright/test/cli.js install chromium
node tests/browser/run.mjs               # every test
node tests/browser/run.mjs --breaks      # every deliberate break
node tests/browser/selftest/run-selftest.mjs
node tests/browser/run.mjs -- -g "EPUB"  # one test; never counts as a green run
```

- `ABS_WEB_BUILD=<folder>` tests another web build, such as `assets/public` from an unzipped APK (unzip all of `assets`: Capacitor's `native-bridge.js` lies next to `public`).
- `ABS_WORKERS=<n>` sets how many browsers run at once (3 by default).
- The browser must be the one the pinned Playwright version expects. GitHub gets it from the image in `browser-tests.yml`.
- After a failed test of the app (the step "Test the app" on GitHub), screenshots and traces are in `tests/browser/out/results`, and on GitHub in the artifact `browser-tests-failure`. For a deliberate break the reason is in the log, and `node tests/browser/run.mjs --breaks -- --project <name of the break>` runs one of them.

## How it works

- **The page** is the untouched web build with Capacitor's own `native-bridge.js`. TV tests run with Chromium's own arrow-key navigation switched on, as Android does for a device without a touch screen.
- **Android** is faked where the page hands a message to it (`support/fake-native.mjs`). It answers like a fresh install on a Google TV; a test can change a setting.
- **The server** is faked in the test process (`support/fake-server.mjs`). Its replies follow the source of Audiobookshelf 3.0.1; the file says where each was read.
- **Anything unexpected fails the test:** a native call or a request without a written answer, a request to elsewhere, a web page opened, an error thrown in the page, an error in the browser's console. The last one matters most: Vue catches what a component throws and only logs it. The few console errors that are allowed are listed in `support/allowed-errors.mjs`, each with its reason. One that no longer happens fails the test too, so the list stays true.
- **A page that never comes to rest** fails the test as well: one that asks for something more than 2000 times while its clock stands still.
- **Time** belongs to the test. The page's clock stands still until the test moves it, one drawn frame at a time, so a slow machine sees the same key timing as a fast one. There are no sleeps and no retries. Two limits follow from that: every reply comes at once, so a slow server is not tested, and smooth scrolling and CSS transitions still run at the browser's own speed.
- **No time limit.** `run.mjs` stops a run only when no step has begun or ended for five minutes, and prints what was going on.

## What green means

`support/strict-reporter.mjs` decides. A run is red if a test failed or was skipped, if none ran, or if there are fewer than the number in `specs/suite.json`. When you add a test, raise that number.

**Every test needs a deliberate break** in `specs/breaks.mjs`: a small edit of the built JavaScript that must turn the test red, for the reason written there. A break that no longer matches the build is an error. If you change code that a break edits, update the break too.

## The tests

| Tests |
|---|
| Back returns to the card a book was opened from; arrow keys do nothing on a phone; a book that is not downloaded offers Stream and Download |
| The remote works when the native TV class never arrives |
| An EPUB opens, shows its text and turns pages with Right and Left, and the volume keys are left alone on a TV; on a phone the volume keys turn the pages; a tap on a web link in it opens that address, and a script in it opens nothing |
| Fast scrolling, on each of books, series, collections and playlists: a held button, bursts of presses, Enter right after a scroll, one row per key event and none after release, a short last row. The held button also on wooden shelves |
| A held OK acts once, and goes on only on plus and minus |
| The column survives a TV that moves the focus itself, on each of the four |

The last one uses a model of a TV (`support/focus-engine.mjs`), because Chromium on a computer never moves the focus by itself. The model follows the description in `docs/TV_FOCUS_SYSTEM.md`; it was not measured on a TV.
