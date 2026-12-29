// A fake Audiobookshelf server, in the test process. Every request the app makes goes through handle(); a request
// nobody wrote a reply for is recorded and fails the test.
//
// The replies have the fields of server 3.0.1 that the app reads. Where each one was read, in advplyr/audiobookshelf at v3.0.1:
//   /api/authorize                server/Auth.js getUserLoginResponsePayload, models/User.js toOldJSONForBrowser
//   /api/libraries[/:id]          controllers/LibraryController.js findAll, findOne, models/Library.js toOldJSON
//   /api/libraries/:id/personalized  LibraryController.js getUserPersonalizedShelves, LibraryItem.js getPersonalizedShelves
//   /api/libraries/:id/items      LibraryController.js getLibraryItems, models/LibraryItem.js + Book.js toOldJSONMinified
//   /api/libraries/:id/series     LibraryController.js getAllSeriesForLibrary, utils/queries/seriesFilters.js
//   /api/libraries/:id/collections, /playlists    LibraryController.js, models/Collection.js, models/Playlist.js
//   /api/items/:id                LibraryItemController.js findOne, toOldJSONExpanded
//   /api/items/:id/cover, /ebook  LibraryItemController.js getCover, getEBookFile (and the CORS rule in Server.js)
//   /api/me/progress/:id          MeController.js createUpdateMediaProgress, models/MediaProgress.js getOldMediaProgress
import { Activity } from './activity.mjs'

export const SERVER = 'http://abs.test:13378'
export const TOKEN = 'made-up-access-token'
export const VERSION = '3.0.1'
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const T0 = 1700000000000

// The server's ids are UUIDs, and its cover and ebook routes refuse anything else
const uuid = (kind, i) => `${kind}-0000-4000-8000-${String(i).padStart(12, '0')}`
const LIBRARY_ID = uuid('11b00000', 1)
export const USER_ID = uuid('05e00000', 1)
export const USERNAME = 'tester'
const AUTHOR = { id: uuid('a0000000', 1), name: 'Ann Author' }
const pad = (i) => String(i).padStart(3, '0')

const library = {
  id: LIBRARY_ID,
  name: 'Books',
  folders: [{ id: uuid('f01d0000', 1), fullPath: '/audiobooks', libraryId: LIBRARY_ID, addedAt: T0 }],
  displayOrder: 1,
  icon: 'audiobookshelf',
  mediaType: 'book',
  provider: 'google',
  settings: {
    coverAspectRatio: 1,
    disableWatcher: false,
    autoScanCronExpression: null,
    skipMatchingMediaWithAsin: false,
    skipMatchingMediaWithIsbn: false,
    audiobooksOnly: false,
    epubsAllowScriptedContent: false,
    hideSingleBookSeries: false,
    onlyShowLaterBooksInContinueSeries: false,
    metadataPrecedence: ['folderStructure', 'audioMetatags', 'nfoFile', 'txtFiles', 'opfFile', 'absMetadata'],
    markAsFinishedPercentComplete: null,
    markAsFinishedTimeRemaining: 10
  },
  lastScan: T0,
  lastScanVersion: VERSION,
  createdAt: T0,
  lastUpdate: T0
}

const user = {
  id: USER_ID,
  username: USERNAME,
  email: null,
  type: 'root',
  mediaProgress: [],
  seriesHideFromContinueListening: [],
  bookmarks: [],
  isActive: true,
  isLocked: false,
  lastSeen: T0,
  createdAt: T0,
  permissions: { download: true, update: true, delete: true, upload: true, createEreader: true, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true, selectedTagsNotAccessible: false },
  librariesAccessible: [],
  itemTagsSelected: [],
  hasOpenIDLink: false
}

const serverSettings = {
  id: 'server-settings',
  scannerFindCovers: false,
  scannerCoverProvider: 'google',
  scannerParseSubtitle: false,
  scannerPreferMatchedMetadata: false,
  scannerDisableWatcher: false,
  storeCoverWithItem: false,
  storeMetadataWithItem: false,
  metadataFileFormat: 'json',
  rateLimitLoginRequests: 10,
  rateLimitLoginWindow: 600000,
  allowIframe: false,
  backupPath: '/metadata/backups',
  backupSchedule: false,
  backupsToKeep: 2,
  maxBackupSize: 1,
  loggerDailyLogsToKeep: 7,
  loggerScannerLogsToKeep: 2,
  homeBookshelfView: 1,
  bookshelfView: 1,
  podcastEpisodeSchedule: '0 * * * *',
  sortingIgnorePrefix: false,
  sortingPrefixes: ['the', 'a'],
  chromecastEnabled: false,
  dateFormat: 'MM/dd/yyyy',
  timeFormat: 'HH:mm',
  language: 'en-us',
  allowedOrigins: [],
  logLevel: 1,
  version: VERSION,
  buildNumber: 1,
  authLoginCustomMessage: null,
  authActiveAuthMethods: ['local'],
  timeZone: 'UTC'
}

const metadata = (title, seriesName) => ({ seriesName, title, titleIgnorePrefix: title, subtitle: null, genres: [], publishedYear: '2020', publishedDate: null, publisher: null, description: 'A made-up test book.', isbn: null, asin: null, language: null, explicit: false, abridged: false, authorName: 'Ann Author', authorNameLF: 'Author, Ann', narratorName: 'Nat Narrator' })

export function makeBook(i, { ebook = false } = {}) {
  const title = `Test Book ${pad(i)}`
  return {
    id: uuid('17e00000', i),
    ino: String(1000 + i),
    oldLibraryItemId: null,
    libraryId: LIBRARY_ID,
    folderId: library.folders[0].id,
    path: `/audiobooks/${title}`,
    relPath: title,
    isFile: false,
    mtimeMs: T0,
    ctimeMs: T0,
    birthtimeMs: T0,
    addedAt: T0 - i,
    updatedAt: T0,
    isMissing: false,
    isInvalid: false,
    mediaType: 'book',
    media: { id: uuid('b0000000', i), metadata: metadata(title, `Series ${pad(i)} #1`), coverPath: `/metadata/items/${i}/cover.png`, tags: [], numTracks: 1, numAudioFiles: 1, numChapters: 1, duration: 3600, size: 1000, ebookFormat: ebook ? 'epub' : undefined },
    numFiles: ebook ? 2 : 1,
    size: 1000
  }
}

function expandBook(b) {
  const file = (name, ext, format) => ({ filename: name, ext, path: `${b.path}/${name}`, relPath: name, size: 1000, mtimeMs: T0, ctimeMs: T0, birthtimeMs: T0, ...(format && { format }) })
  const audioFile = { index: 1, ino: `${b.ino}1`, metadata: file('book.mp3', '.mp3'), addedAt: T0, updatedAt: T0, duration: 3600, bitRate: 64000, codec: 'mp3', channels: 1, chapters: [], exclude: false, invalid: false, error: null, format: 'MP2/3 (MPEG audio layer 2/3)', mimeType: 'audio/mpeg', metaTags: {} }
  const ebookFile = b.media.ebookFormat ? { ino: `${b.ino}2`, metadata: file('book.epub', '.epub', 'epub'), ebookFormat: 'epub', addedAt: T0, updatedAt: T0 } : null
  return {
    ...b,
    lastScan: T0,
    scanVersion: VERSION,
    media: {
      ...b.media,
      libraryItemId: b.id,
      audioFiles: [audioFile],
      chapters: [{ id: 0, start: 0, end: 3600, title: 'Chapter 1' }],
      ebookFile,
      metadata: { ...b.media.metadata, authors: [AUTHOR], narrators: ['Nat Narrator'], series: [{ id: uuid('5e000000', Number(b.ino) - 1000), name: b.media.metadata.seriesName.split(' #')[0], sequence: '1' }], descriptionPlain: 'A made-up test book.' },
      tracks: [{ ...audioFile, title: 'book.mp3', startOffset: 0, contentUrl: `/api/items/${b.id}/file/${audioFile.ino}` }]
    },
    rssFeed: null, // the app asks for include=rssfeed
    libraryFiles: [audioFile, ebookFile].filter(Boolean).map((f) => ({ ino: f.ino, metadata: f.metadata, isSupplementary: null, addedAt: T0, updatedAt: T0, fileType: f.ebookFormat ? 'ebook' : 'audio' }))
  }
}

export class FakeServer {
  constructor({ items = 120, epub = null } = {}) {
    this.activity = new Activity()
    this.epub = epub
    this.books = Array.from({ length: items }, (_, i) => makeBook(i, { ebook: i === 0 && !!epub }))
    const list = (kind, name, extra) => Array.from({ length: items }, (_, i) => ({ id: uuid(kind, i), libraryId: LIBRARY_ID, name: `${name} ${pad(i)}`, description: null, ...extra(this.books[i], i) }))
    this.series = list('5e000000', 'Series', (b, i) => ({ nameIgnorePrefix: `Series ${pad(i)}`, addedAt: T0, updatedAt: T0, books: [b] }))
    this.collections = list('c0000000', 'Collection', (b) => ({ lastUpdate: T0, createdAt: T0, books: [expandBook(b)] }))
    this.playlists = list('91a00000', 'Playlist', (b) => ({ userId: USER_ID, lastUpdate: T0, createdAt: T0, items: [{ libraryItemId: b.id, libraryItem: expandBook(b) }] }))
    this.user = { ...user, mediaProgress: [] }
    this.push = () => {} // sends a socket event to the page; the page's connection sets it
    this.requests = []
    this.unhandled = []
  }

  count(method, path) {
    return this.requests.filter((r) => r.method === method && r.path === path).length
  }

  // What the socket sends after a login: SocketAuthority.js authenticateSocket
  init() {
    return { userId: USER_ID, username: USERNAME, usersOnline: [] }
  }

  // The Home page of a library in which nothing was started yet. The server picks the books to discover at random.
  shelves() {
    const shelf = (id, label, type, all, entities) => ({ id, label, labelStringKey: `Label${label.replace(' ', '')}`, type, entities, total: all.length })
    const author = { ...AUTHOR, asin: null, description: null, imagePath: null, libraryId: LIBRARY_ID, addedAt: T0, updatedAt: T0, numBooks: this.books.length }
    return [shelf('recently-added', 'Recently Added', 'book', this.books, this.books.slice(0, 10)), shelf('recent-series', 'Recent Series', 'series', this.series, this.series.slice(0, 10)), shelf('discover', 'Discover', 'book', this.books, this.books.slice(10, 20)), shelf('newest-authors', 'Newest Authors', 'authors', [author], [author])]
  }

  // Saves a reader's place, tells the page about it over the socket, and only then answers
  saveProgress(book, change) {
    const { mediaProgress } = this.user
    let progress = mediaProgress.find((mp) => mp.libraryItemId === book.id)
    if (!progress) {
      progress = { id: uuid('9a000000', mediaProgress.length), userId: USER_ID, libraryItemId: book.id, episodeId: null, mediaItemId: book.media.id, mediaItemType: 'book', duration: 0, progress: 0, currentTime: 0, isFinished: false, hideFromContinueListening: false, ebookLocation: null, ebookProgress: 0, lastUpdate: T0, startedAt: T0, finishedAt: null }
      mediaProgress.push(progress)
    }
    Object.assign(progress, change)
    this.push('user_updated', this.user)
  }

  async handle(request) {
    const done = this.activity.begin()
    try {
      return this.reply(request)
    } finally {
      done()
    }
  }

  reply({ method = 'GET', url, headers = {}, data }) {
    const u = new URL(url)
    const p = u.pathname
    const rec = { method: method.toUpperCase(), path: p, query: u.search, data }
    this.requests.push(rec)
    const json = (body) => ({ status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, url, data: body })
    const is = (verb, path) => rec.method === verb && p === path
    const get = (pattern) => rec.method === 'GET' && p.match(pattern)

    if (get(/^\/api\/items\/[0-9a-f-]{36}\/cover$/)) return { status: 200, headers: { 'content-type': 'image/png' }, url, data: PNG } // public, no login needed
    const authorization = headers.Authorization || headers.authorization
    if (authorization !== `Bearer ${TOKEN}`) {
      this.unhandled.push(`HTTP ${rec.method} ${p}: not logged in`)
      return { status: 401, headers: {}, url, data: 'Unauthorized' }
    }

    const lib = `/api/libraries/${LIBRARY_ID}`
    if (is('POST', '/api/authorize')) return json({ user: this.user, userDefaultLibraryId: LIBRARY_ID, serverSettings, ereaderDevices: [], Source: 'docker' })
    if (is('GET', '/api/libraries')) return json({ libraries: [library] })
    if (is('GET', lib) && u.searchParams.get('include') === 'filterdata') {
      return json({ filterdata: { authors: [], genres: [], tags: [], series: [], narrators: [], languages: [], publishers: [], publishedDecades: [], bookCount: this.books.length, authorCount: 1, seriesCount: this.series.length, podcastCount: 0, numIssues: 0, loadedAt: T0 }, issues: 0, numUserPlaylists: this.playlists.length, library })
    }
    if (is('GET', `${lib}/personalized`)) return json(this.shelves())
    for (const [name, all] of Object.entries({ items: this.books, series: this.series, collections: this.collections, playlists: this.playlists })) {
      if (!is('GET', `${lib}/${name}`)) continue
      const limit = Number(u.searchParams.get('limit') || 0)
      const page = Number(u.searchParams.get('page') || 0)
      const filter = u.searchParams.get('filter') || ''
      const seriesId = filter.startsWith('series.') && Buffer.from(decodeURIComponent(filter.slice(7)), 'base64').toString()
      const found = seriesId ? this.series.find((s) => s.id === seriesId).books : all
      // Express hands the query back as text, and so does the server
      return json({ results: limit ? found.slice(page * limit, (page + 1) * limit) : found, total: found.length, limit: String(limit), page: String(page) })
    }

    const one = (list, m) => (m ? list.find((x) => x.id === m[1]) : undefined)
    const book = one(this.books, get(/^\/api\/items\/([^/]+)$/))
    if (book && u.searchParams.get('expanded') === '1') return json(expandBook(book))
    const series = one(this.series, get(/^\/api\/series\/([^/]+)$/))
    if (series) return json({ ...series, books: undefined })
    const group = one(this.collections, get(/^\/api\/collections\/([^/]+)$/)) || one(this.playlists, get(/^\/api\/playlists\/([^/]+)$/))
    if (group) return json(group)
    const withEbook = one(this.books, get(/^\/api\/items\/([^/]+)\/ebook$/))
    if (withEbook?.media.ebookFormat) return { status: 200, headers: { 'content-type': 'application/epub+zip' }, url, data: this.epub }
    const read = rec.method === 'PATCH' && one(this.books, p.match(/^\/api\/me\/progress\/([^/]+)$/))
    if (read) {
      this.saveProgress(read, data)
      return { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' }, url, data: 'OK' }
    }

    this.unhandled.push(`HTTP ${rec.method} ${p}${rec.query}`)
    return { status: 404, headers: {}, url, data: 'Not Found' }
  }
}
