// The download of a whole series. Runs the page's own code.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const page = readFileSync(new URL('../../pages/bookshelf/series/_id.vue', import.meta.url), 'utf8')
const script = page.slice(page.indexOf('<script>') + '<script>'.length, page.lastIndexOf('</script>'))
const load = new Function('Dialog', 'AbsDownloader', 'cellularPermissionHelpers', 'alert', script.replace(/^import .*$/gm, '').replace('export default', 'return'))

/** pages: what the server answers for each page of the list, null for a failed request */
function openPage({ pages, saved = [], confirm = true }) {
  const seen = { alerts: [], toasts: [], questions: [], downloads: [] }
  const component = load(
    { confirm: async ({ message }) => (seen.questions.push(message), { value: confirm }) },
    { downloadLibraryItem: async ({ libraryItemId }) => void seen.downloads.push(libraryItemId) },
    {},
    (message) => seen.alerts.push(message)
  )
  const view = {
    ...component.data(),
    ...component.methods,
    isIos: false,
    series: { libraryId: 'lib' },
    seriesId: 'ser',
    $encode: (text) => text,
    $strings: { MessageSeriesLoadFailed: 'load failed' },
    $getString: (key, values = []) => [key, ...values].join(' '),
    $bytesPretty: (bytes) => `${bytes} B`,
    $toast: { error: (message) => seen.toasts.push(message) },
    $db: { getLocalFolders: async () => [], getLocalLibraryItems: async () => saved.map((libraryItemId) => ({ libraryItemId })) },
    $nativeHttp: {
      get: async (url) => {
        const answer = pages[Number(new URL(url, 'http://server').searchParams.get('page'))]
        if (!answer) throw new Error('No connection')
        return answer
      }
    }
  }
  return { view, seen }
}

const books = (from, to) => Array.from({ length: to - from }, (_, i) => ({ id: `book${from + i}`, numFiles: 1, size: 10 }))
const twoPages = [
  { total: 25, results: books(0, 20) },
  { total: 25, results: books(20, 25) }
]
const nothing = { alerts: [], toasts: [], questions: [], downloads: [] }

test('series: every missing book of every page', async () => {
  const { view, seen } = openPage({ pages: twoPages, saved: ['book3', 'book24'] })
  await view.download()
  assert.equal(seen.questions.length, 1)
  assert.match(seen.questions[0], /MessageSeriesDownloadConfirm 23 23 230 B/)
  assert.deepEqual(seen.downloads, books(0, 24).map((book) => book.id).filter((id) => id !== 'book3'))
})

test('series: without a connection it does not say that all is downloaded', async () => {
  const { view, seen } = openPage({ pages: [] })
  await view.download()
  assert.deepEqual(seen, { ...nothing, toasts: ['load failed'] })
})

test('series: a page that fails later is not left out silently', async () => {
  const { view, seen } = openPage({ pages: [twoPages[0], null] })
  await view.download()
  assert.deepEqual(seen, { ...nothing, toasts: ['load failed'] })
})

test('series: a second try after a failed one asks for each book once', async () => {
  const pages = [twoPages[0], null]
  const { view, seen } = openPage({ pages })
  await view.download()
  pages[1] = twoPages[1]
  await view.download()
  assert.equal(seen.downloads.length, 25)
  assert.equal(new Set(seen.downloads).size, 25)
})

test('series: two presses at once ask once', async () => {
  const { view, seen } = openPage({ pages: twoPages })
  await Promise.all([view.download(), view.download()])
  assert.equal(seen.questions.length, 1)
  assert.equal(seen.downloads.length, 25)
})

test('series: all books are there already', async () => {
  const { view, seen } = openPage({ pages: twoPages, saved: books(0, 25).map((book) => book.id) })
  await view.download()
  assert.deepEqual(seen, { ...nothing, alerts: ['MessageSeriesAlreadyDownloaded'] })
})

test('series: no means no download', async () => {
  const { view, seen } = openPage({ pages: twoPages, confirm: false })
  await view.download()
  assert.deepEqual(seen.downloads, [])
})
