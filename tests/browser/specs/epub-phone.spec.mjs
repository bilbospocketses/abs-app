import { test, expect } from '../support/app.mjs'
import { makeEpub, paragraphsOnScreen } from '../support/epub.mjs'

const LINK = 'https://books.test/page?a=1&b=2#part'
const book = makeEpub({
  opening: `<p>More of this is <a href="${LINK.replaceAll('&', '&amp;')}">on the web</a>.</p>`,
  script: `window.open('https://script.test/')`
})
const plainBook = makeEpub()

test.use({ hasTouch: true })
test.describe(() => {
  test.use({ epub: book.file })
  test('a tap on a web link in an EPUB opens that address, and a script in the book opens nothing', async ({ app }) => {
    const { page, server } = app
    await app.start()
    await app.untilVisible('#book-card-0')
    await app.settle(1000)
    await app.tap('#book-card-0')
    await app.until('the book page opens', () => app.path() === `/item/${server.books[0].id}`)
    await app.untilVisible('button:has-text("auto_stories")')
    await app.settle(1000)
    await app.tap('button:has-text("auto_stories")')

    // Where the link is on the screen, or null. The reader lays the page out twice, so look again before the tap.
    const findLink = async () => {
      for (const frame of page.frames().filter((f) => f !== page.mainFrame())) {
        const outer = await (await frame.frameElement()).boundingBox()
        const inner = await frame.evaluate(() => {
          const r = document.querySelector('a[href^="https:"]')?.getClientRects()[0]
          return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }
        })
        if (outer && inner) return { x: outer.x + inner.x, y: outer.y + inner.y }
      }
      return null
    }
    await app.until('the link is on the page', findLink)
    await app.settle(3000)
    expect(app.takeOpened(), 'what the book opened by itself').toEqual([])

    const link = await findLink()
    await page.touchscreen.tap(link.x, link.y)
    await app.settle(1000)
    expect(app.takeOpened(), 'what a tap on the link opened').toEqual([LINK])
  })
})

test.describe(() => {
  test.use({ epub: plainBook.file })
  test('the volume keys turn the pages of an EPUB', async ({ app }) => {
    const { page, server, native } = app
    const { id } = server.books[0]
    await app.start()
    await app.untilVisible('#book-card-0')
    await app.settle(1000)
    await app.tap('#book-card-0')
    await app.until('the book page opens', () => app.path() === `/item/${id}`)
    await app.untilVisible('button:has-text("auto_stories")')
    await app.settle(1000)
    await app.tap('button:has-text("auto_stories")')

    const onScreen = () => paragraphsOnScreen(page)
    await app.until('the first page of the book is on screen', async () => (await onScreen())[0] === 1)
    await app.settle(3000) // the reader lays the page out twice
    const first = await onScreen()
    expect(first[0], 'the first paragraph on the first page').toBe(1)
    expect(first.at(-1), 'the book is longer than one page').toBeLessThan(plainBook.paragraphs)

    await native.volumeKey('down')
    await app.until('the next page is on screen', async () => (await onScreen())[0] >= first.at(-1))
    expect((await onScreen()).at(-1)).toBeGreaterThan(first.at(-1))
    await app.until('the server is told the new place', () => server.requests.some((r) => r.method === 'PATCH' && r.path === `/api/me/progress/${id}` && r.data.ebookLocation.startsWith('epubcfi(')))

    await native.volumeKey('up')
    await app.until('the first page is back', async () => (await onScreen())[0] === 1)
    expect(await onScreen()).toEqual(first)
  })
})
