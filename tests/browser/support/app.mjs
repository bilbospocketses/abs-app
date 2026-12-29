// The app as a test sees it: the real web build in a real Chromium, a remote to press, and a clock the test owns.
//
// Time. The page's clock (Date, setTimeout, requestAnimationFrame) stands still until a test moves it with tick(). Each
// step waits for the fakes to finish what they owe and for the browser to draw a real frame. So the app sees the same
// key timing on a fast machine and a slow one, and no test sleeps. Two things follow from it: every reply takes no app
// time at all, so a slow server is not tested here, and smooth scrolling and CSS transitions still run at the browser's
// own speed.
import { test as base, expect } from '@playwright/test'
import { FakeServer, SERVER, TOKEN } from './fake-server.mjs'
import { FakeNative, HEADERS } from './fake-native.mjs'
import { Activity } from './activity.mjs'
import { breakBuild, nativeBridge, readFile } from './web-build.mjs'
import { ALLOWED_ERRORS } from './allowed-errors.mjs'

export { expect }
const ORIGIN = 'http://localhost'
export const START_TIME = new Date('2026-01-01T12:00:00Z')
const FRAME = 16 // ms of app time per drawn frame
const MOST_ASKED = 2000 // times a page may ask for something while its clock stands still
export const NOWHERE = 'nowhere (the page body)'

export class App {
  constructor({ page, server, native, activity }) {
    Object.assign(this, { page, server, native, activity })
    this.now = 0 // ms of app time since the page opened
    this.askedBefore = 0 // how much the fakes were asked for when the clock last moved
    this.focus = NOWHERE
    this.trace = [] // the focus at every drawn frame
    this.opened = [] // web pages the app or a book opened: Android would hand them to a browser
  }

  // How much the fakes were ever asked for
  asked() {
    return this.activity.begun + this.server.activity.begun + this.native.activity.begun
  }

  // A page that asks for something again at every answer never comes to rest, and its clock would stand still for good
  checkRest() {
    const asked = this.asked() - this.askedBefore
    if (asked <= MOST_ASKED) return
    const call = this.native.calls.at(-1)
    throw new Error(`the page never comes to rest: it asked for something more than ${MOST_ASKED} times while its clock stood still. The last native call was ${call && `${call.pluginId}.${call.methodName}`}`)
  }

  async idle() {
    for (const { activity } of [this, this.server, this.native]) await activity.idle(() => this.checkRest())
  }

  // Draws frames until the page has everything it asked for and asks for nothing more. App time stands still.
  async rest() {
    for (;;) {
      const asked = this.asked()
      await this.idle()
      this.focus = await this.page.evaluate(() => window.__qa.frame())
      this.trace.push({ at: this.now, focus: this.focus })
      if (asked === this.asked()) return
      this.checkRest()
    }
  }

  // Lets app time pass, one drawn frame at a time
  async tick(ms = FRAME, perFrame = FRAME) {
    for (let left = ms; left > 0; left -= perFrame) {
      const step = Math.min(left, perFrame)
      await this.idle()
      this.askedBefore = this.asked()
      await this.page.clock.runFor(step)
      this.now += step
      await this.rest()
    }
  }

  // Lets a longer stretch of app time pass while nothing is pressed, with fewer frames drawn
  settle(ms) {
    return this.tick(ms, 3 * FRAME)
  }

  // Lets app time pass until something is true. The limit is app time, not real time.
  async until(what, check, { within = 15_000 } = {}) {
    const end = this.now + within
    for (;;) {
      if (await check()) return
      if (this.now >= end) throw new Error(`waited ${within} ms of app time, but it never happened: ${what}. Focus is on: ${this.focus}`)
      await this.tick()
    }
  }

  untilFocused(name) {
    return this.until(`focus on ${name}`, () => this.focus === name)
  }

  untilVisible(selector) {
    return this.until(`${selector} is visible`, () => this.page.locator(selector).first().isVisible())
  }

  async start() {
    await this.page.goto(`${ORIGIN}/`)
    await this.until('the app says it has started', () => this.native.called('AbsLogger', 'info').some((c) => c.options.message === 'mounted: fully initialized'))
  }

  // One press of a remote button, then one frame
  async press(...keys) {
    for (const key of keys) {
      await this.page.keyboard.press(key)
      await this.tick()
    }
  }

  // A held button, at Android's usual rate: the first repeat after 400 ms, then one every 50 ms. Goes on until done()
  // says so or `most` key events were sent. done() is asked after every key event.
  async hold(key, done, { most = Infinity } = {}) {
    await this.page.keyboard.down(key)
    await this.tick(400)
    let sent = 1
    while (sent < most && !done(sent)) {
      await this.page.keyboard.down(key)
      await this.tick(50)
      sent++
    }
    await this.page.keyboard.up(key)
  }

  // A button held on a TV so slow that `keys` key events arrive before it draws the next frame. They are sent in one go,
  // so that no frame can slip in between.
  async holdOnSlowTv(key, { frames, keys }) {
    for (let i = 0; i < frames; i++) {
      await this.page.evaluate(
        ({ key, keys }) => {
          for (let k = 0; k < keys; k++) document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, repeat: true, bubbles: true, cancelable: true }))
        },
        { key, keys }
      )
      await this.tick(50 * keys, 50 * keys)
    }
  }

  // One tap of a finger in the middle of an element (needs hasTouch)
  async tap(selector) {
    const { x, y } = await this.page.evaluate((element) => {
      const r = element.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    }, await this.page.locator(selector).first().elementHandle())
    await this.page.touchscreen.tap(x, y)
    await this.tick()
  }

  // The web pages opened since the last call. One that no test asks about fails the test.
  takeOpened() {
    return this.opened.splice(0)
  }

  // The remote's Back button arrives as an event from Android, not as a key
  async back() {
    await this.native.emit('App', 'backButton', { canGoBack: true })
    await this.tick()
  }

  // Is the element with the focus fully inside the page's scrolling area? One look, no waiting. It measures the element
  // itself: the app can have an old card with the same id on the page.
  isFocusOnScreen() {
    return this.page.evaluate((id) => {
      if (document.activeElement.id !== id) return false
      const element = document.activeElement.getBoundingClientRect()
      const area = document.getElementById('bookshelf-wrapper')?.getBoundingClientRect()
      return !!area && element.top >= area.top - 1 && element.bottom <= area.bottom + 1
    }, this.focus)
  }

  path() {
    return new URL(this.page.url()).pathname
  }
}

// The pages open beside the test's own. Asked of the browser itself, because Playwright tells of a popup only later, and a
// popup opened by the last step of a test would be missed.
async function otherPages(page) {
  const own = await page.context().newCDPSession(page)
  const { targetInfo } = await own.send('Target.getTargetInfo')
  const browser = await page.context().browser().newBrowserCDPSession()
  const { targetInfos } = await browser.send('Target.getTargets')
  await browser.detach()
  return targetInfos.filter((t) => t.type === 'page' && t.browserContextId === targetInfo.browserContextId && t.targetId !== targetInfo.targetId).map((t) => t.url || 'no address yet')
}

export const test = base.extend({
  tv: [true, { option: true }],
  nativeTvClass: [true, { option: true }], // false: the class MainActivity.kt puts on the page never arrives
  epub: [null, { option: true }],
  items: [120, { option: true }], // how many books, series, collections and playlists the server has
  deviceSettings: [{}, { option: true }], // where the device differs from a fresh install
  deliberateBreak: [null, { option: true }],
  allowedErrors: [{ list: ALLOWED_ERRORS }, { option: true }], // only the self-test uses another list

  app: async ({ page, tv, nativeTvClass, epub, items, deviceSettings, deliberateBreak, allowedErrors }, use, testInfo) => {
    const broken = breakBuild(deliberateBreak)
    const server = new FakeServer({ items, epub })
    const native = new FakeNative({ server, isAndroidTv: tv, deviceSettings })
    const activity = new Activity()
    const pageErrors = []
    const strays = []
    page.on('pageerror', (error) => pageErrors.push(error.stack || String(error)))
    // Both events come from every frame, so also from a book's page
    const allowed = allowedErrors.list.filter((entry) => !entry.tests || entry.tests.includes(testInfo.title))
    const seen = new Set()
    const loggedErrors = []
    page.on('console', (message) => {
      if (message.type() !== 'error') return
      const { url } = message.location()
      const entry = allowed.find((e) => e.text === message.text() && (e.url instanceof RegExp ? e.url.test(url) : e.url === url))
      if (entry) seen.add(entry)
      else loggedErrors.push(`${message.text()} (${url})`)
    })

    await page.addInitScript(() => {
      // Kept from before the clock is taken over: a real drawn frame, and what has focus in it
      const realFrame = window.requestAnimationFrame.bind(window)
      const focus = () => {
        const a = document.activeElement
        if (!a || a === document.body) return null
        return a.id || a.getAttribute('href') || a.getAttribute('aria-label') || a.dataset.tvTarget || a.outerHTML.slice(0, 120)
      }
      window.__qa = { frame: () => new Promise((resolve) => realFrame(() => resolve(focus() || 'nowhere (the page body)'))) }
    })
    // The clock runs until it is paused, and it cannot be paused in its past. So it starts an hour early: the app's page
    // opens later and never sees that hour in Date or a timer, only in performance.timeOrigin.
    await page.clock.install({ time: START_TIME.getTime() - 3_600_000 })
    await page.clock.pauseAt(START_TIME)

    // Only for the page itself. A book's page is a sandboxed frame without scripts: Android's WebView runs nothing in it,
    // but Playwright would, and the bridge takes over addEventListener with a function that cannot run there.
    await native.attach(page)
    await page.addInitScript((headers) => {
      if (window !== window.top) return
      window.androidBridge = { postMessage: (message) => window.__nativePost(message) }
      window.WEBVIEW_SERVER_URL = 'http://localhost'
      window.Capacitor = { DEBUG: false, isLoggingEnabled: false, Plugins: {}, PluginHeaders: headers }
    }, HEADERS)
    await page.addInitScript(`if (window === window.top) {\n${nativeBridge()}\n}`)
    if (tv && nativeTvClass) {
      await page.addInitScript(() => {
        if (window !== window.top) return
        // MainActivity.kt does this with a script that runs at the start of every document, before the page's own
        const add = () => document.documentElement && (document.documentElement.classList.add('android-tv'), true)
        if (!add()) new MutationObserver((_, observer) => add() && observer.disconnect()).observe(document, { childList: true })
      })
    }

    // Whatever the routes of the page below do not take: a WebSocket to another host, and all that a popup asks for
    await page.context().route('**/*', async (route) => {
      strays.push(`${route.request().method()} ${route.request().url()}, from a popup`)
      await route.abort()
    })
    await page.context().routeWebSocket(/.*/, async (ws) => {
      strays.push(`WebSocket ${ws.url()}`)
      await ws.close()
    })
    await page.route('**/*', async (route) => {
      const done = activity.begin()
      try {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin === ORIGIN) {
          const file = readFile(url.pathname, broken)
          if (file) return await route.fulfill(file)
          // See allowed-errors.mjs
          if (url.pathname === '/libs/sortable.js') return await route.fulfill({ status: 404, body: '' })
          strays.push(`${request.method()} ${url.href}: not in the web build`)
          return await route.fulfill({ status: 404, body: '' })
        }
        // The page itself may ask the server only for covers and ebooks: 3.0.1 allows no other route cross-origin
        if (url.origin === SERVER && request.method() === 'GET' && /^\/api\/items\/[0-9a-f-]{36}\/(cover|ebook)$/.test(url.pathname)) {
          const reply = await server.handle({ method: 'GET', url: url.href, headers: request.headers() })
          return await route.fulfill({ status: reply.status, headers: { ...reply.headers, 'access-control-allow-origin': ORIGIN, 'access-control-allow-credentials': 'true' }, body: reply.data })
        }
        strays.push(`${request.method()} ${url.href}`)
        return await route.abort()
      } catch (error) {
        if (!page.isClosed()) throw error
      } finally {
        done()
      }
    })

    // Socket.IO over a WebSocket: enough of the protocol to connect and log in. The long ping interval keeps the
    // connection quiet however much app time a test uses.
    await page.routeWebSocket(
      (url) => url.host === new URL(SERVER).host,
      (ws) => {
        ws.send('0' + JSON.stringify({ sid: 'engine-1', upgrades: [], pingInterval: 3_600_000, pingTimeout: 3_600_000, maxPayload: 1e6 }))
        server.push = (event, data) => ws.send('42' + JSON.stringify([event, data]))
        ws.onMessage((message) => {
          if (message === '40') return ws.send('40' + JSON.stringify({ sid: 'socket-1' }))
          if (message === '42' + JSON.stringify(['auth', TOKEN])) return ws.send('42' + JSON.stringify(['init', server.init()]))
          strays.push(`WebSocket message ${message}`)
        })
      }
    )

    // In every frame, so also in a book's page
    const app = new App({ page, server, native, activity })
    await page.exposeBinding('__opened', (_source, url) => void app.opened.push(url))
    await page.addInitScript(() => {
      window.open = (url) => (window.__opened(String(url)), null)
    })
    await use(app)

    // What must also be true of a passing test: nothing in the page threw or logged an error, and nothing asked for
    // something unexpected. What the last step of the test set off still counts.
    const passed = !testInfo.errors.length
    if (passed) await app.rest()
    expect.soft(pageErrors, 'errors thrown in the page').toEqual([])
    expect.soft(loggedErrors, "errors in the browser's console").toEqual([])
    if (passed) {
      const gone = allowed.filter((entry) => !seen.has(entry)).map((entry) => `${entry.text} (${entry.url})`)
      expect.soft(gone, 'errors on the list of allowed ones that did not happen: take them off').toEqual([])
    }
    expect.soft(server.unhandled, 'server requests with no fake reply').toEqual([])
    expect.soft(native.unhandled, 'native calls with no fake answer').toEqual([])
    expect.soft(strays, 'requests to anywhere else').toEqual([])
    expect.soft(app.opened, 'web pages opened that no test asked about').toEqual([])
    if (passed) expect.soft(await otherPages(page), "pages open at the end that are not the test's own").toEqual([])
  }
})
