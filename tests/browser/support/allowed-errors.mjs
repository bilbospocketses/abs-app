// The only errors that may show up in the browser's console. Vue catches what a component throws and only logs it there,
// so any other one fails the test.
//
// text must match exactly, and url too, unless it is a pattern: the names of the built files change. An entry with
// `tests` counts in those tests only, one without it in every test. Each test checks its own entries: one that did not
// happen in it fails it. So the list cannot go stale, and a run of one test checks it as well as a run of all.
//
// An error of the app itself does not belong here. Fix it, or tell someone who can.
const EPUB_TESTS = ['an EPUB opens, shows its text and turns pages', 'the volume keys turn the pages of an EPUB', 'a tap on a web link in an EPUB opens that address, and a script in the book opens nothing']

export const ALLOWED_ERRORS = [
  {
    text: 'Failed to load resource: the server responded with a status of 404 (Not Found)',
    url: 'http://localhost/libs/sortable.js',
    why: 'nuxt.config.js asks for this file and the repo has never had it. Harmless, but it is asked for at every start.'
  },
  {
    text: "Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set.",
    url: 'about:srcdoc',
    tests: EPUB_TESTS,
    why: "A book's page may not run scripts, on purpose. The test browser logs this for every page shown in such a frame, even an empty one, and once more for each script in it."
  },
  {
    text: 'Permissions policy violation: unload is not allowed in this document.',
    url: /^http:\/\/localhost\/_nuxt\/\w+\.js$/,
    tests: EPUB_TESTS,
    why: 'epubjs wants to clean up when the page goes away, and Chromium no longer offers that event. Nothing is left to clean up then.'
  }
]
