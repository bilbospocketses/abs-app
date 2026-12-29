// The tiny suites ../run-selftest.mjs judges the judge with: one per run, picked by ABS_CASE
import { test as plain } from '@playwright/test'
import { test, expect, START_TIME } from '../../support/app.mjs'
import { ALLOWED_ERRORS } from '../../support/allowed-errors.mjs'

const passes = () => plain('this test passes', () => expect(1).toBe(1))
const inTheApp = (body) =>
  test('a test of the app', async ({ app }) => {
    await app.start()
    await body(app)
  })
// A link, because the app's window.open never opens anything here
const clickPopupLink = (app, url) => app.page.evaluate((href) => Object.assign(document.createElement('a'), { href, target: '_blank' }).click(), url)

const cases = {
  passes,
  skipped: () => {
    passes()
    plain.skip('this test is skipped', () => {})
  },
  'skips-itself': () => plain('this test skips itself', () => plain.skip(true, 'on purpose')),
  'no-tests': () => {},
  'extra-arguments': passes,
  hangs: () => plain('this test hangs', () => new Promise(() => {})),
  'page-error': () =>
    inTheApp(async (app) => {
      await app.page.evaluate(() => void Promise.reject(new Error('nobody catches this')))
      await app.tick()
    }),
  // Vue catches this one: it never reaches the page as an error
  'vue-error': () =>
    inTheApp((app) =>
      app.page.evaluate(
        () =>
          void window.$nuxt.$watch(
            () => {
              throw new Error('thrown inside Vue')
            },
            () => {}
          )
      )
    ),
  // Every start of the app logs the one error that is allowed everywhere
  'allowed-error': () => inTheApp(() => {}),
  'allowed-error-gone': () => {
    test.use({ allowedErrors: { list: [...ALLOWED_ERRORS, { text: 'nobody logs this any more', url: '', why: 'for the self-test' }] } })
    inTheApp(() => {})
  },
  // Asks again at every answer: at once, or in the next drawn frame. The first never leaves the fakes without work, the
  // second does every time.
  'never-idle': () =>
    inTheApp(async (app) => {
      await app.page.evaluate(() => {
        const again = () => window.Capacitor.nativePromise('Network', 'getStatus', {}).then(again)
        again()
      })
      await app.tick()
    }),
  'never-rests': () =>
    inTheApp(async (app) => {
      await app.page.evaluate(() => {
        const again = () =>
          window.Capacitor.nativePromise('Network', 'getStatus', {})
            .then(() => window.__qa.frame())
            .then(again)
        again()
      })
      await app.tick()
    }),
  'native-call': () => inTheApp((app) => app.page.evaluate(() => window.Capacitor.nativePromise('App', 'exitApp', {}).catch(() => {}))),
  'server-request': () => inTheApp((app) => app.page.evaluate(() => window.Capacitor.nativePromise('CapacitorHttp', 'request', { url: 'http://abs.test:13378/api/unknown', headers: { Authorization: 'Bearer made-up-access-token' } }))),
  elsewhere: () => inTheApp((app) => app.page.evaluate(() => fetch('http://elsewhere.test/').catch(() => {}))),
  'elsewhere-web-socket': () => inTheApp((app) => app.page.evaluate(() => void new WebSocket('ws://elsewhere.test/socket'))),
  'elsewhere-popup': () =>
    inTheApp(async (app) => {
      const url = 'http://elsewhere.test/popup'
      const asked = app.page.context().waitForEvent('request', (request) => request.url() === url)
      await clickPopupLink(app, url)
      await asked
    }),
  // The last step of the test, and nothing waits for the popup to ask for its page
  'popup-at-the-end': () => inTheApp((app) => clickPopupLink(app, 'http://elsewhere.test/popup')),
  // A machine so slow that the page's clock runs for 200 ms before it is stopped. The page must not see any
  // of that in Date or in a timer.
  'slow-clock': () => {
    const slow = test.extend({
      page: async ({ page }, use) => {
        const pauseAt = page.clock.pauseAt.bind(page.clock)
        page.clock.pauseAt = async (time) => {
          const clock = () => page.evaluate(() => Date.now())
          const installed = await clock()
          while ((await clock()) < installed + 200);
          await pauseAt(time)
        }
        await use(page)
      }
    })
    slow('a test of the app', async ({ app }) => {
      const start = START_TIME.getTime()
      await app.page.addInitScript(() => {
        window.__times = { first: Date.now() }
        setTimeout(() => (window.__times.timer = Date.now()), 1000)
      })
      await app.start()
      await app.settle(1000)
      expect(await app.page.evaluate(() => window.__times), 'the time at the first script, and when its timer of 1 s fired').toEqual({ first: start, timer: start + 1000 })
      expect(await app.page.evaluate(() => Date.now()), "the page's clock and the test's").toBe(start + app.now)
    })
  },
  'never-happens': () => inTheApp((app) => app.until('something impossible', () => false))
}
cases[process.env.ABS_CASE]()
