import { test, expect } from '../support/app.mjs'
import { makeEpub } from '../support/epub.mjs'

const book = makeEpub()

test.describe(() => {
  test.use({ epub: book.file })
  test('an EPUB opens, shows its text and turns pages', async ({ app }) => {
    const { page, server, native } = app
    const { id } = server.books[0]
    await app.start()
    await app.untilFocused('book-card-0')
    await app.press('Enter')
    await app.until('the book page opens', () => app.path() === `/item/${id}`)
    await app.untilFocused('play-button')
    await app.press('ArrowRight') // the Read button
    await app.press('Enter')

    // The numbers of the paragraphs a reader can see now, in order
    const onScreen = async () => {
      const seen = []
      for (const frame of page.frames().filter((f) => f !== page.mainFrame())) {
        const outer = await (await frame.frameElement()).boundingBox()
        if (!outer) continue
        const inner = await frame.evaluate(() => [...document.querySelectorAll('p')].flatMap((p) => [...p.getClientRects()].map((r) => ({ text: p.textContent, x: r.x + r.width / 2, y: r.y + r.height / 2 }))))
        const { width, height } = page.viewportSize()
        for (const p of inner) if (outer.x + p.x > 0 && outer.x + p.x < width && outer.y + p.y > 0 && outer.y + p.y < height) seen.push(p.text)
      }
      return [...new Set(seen.map((text) => Number(text.match(/^Paragraph (\d+)\b/)?.[1])))].sort((a, b) => a - b)
    }

    await app.until('the first page of the book is on screen', async () => (await onScreen())[0] === 1)
    const first = await onScreen()
    expect(first.length, 'paragraphs on the first page').toBeGreaterThan(1)
    expect(first.at(-1), 'the book is longer than one page').toBeLessThan(book.paragraphs)
    await app.settle(1000)

    await native.volumeKey('down')
    await app.until('the next page is on screen', async () => (await onScreen())[0] >= first.at(-1))
    const second = await onScreen()
    expect(second.at(-1)).toBeGreaterThan(first.at(-1))
    await app.until('the server is told the new place', () => server.requests.some((r) => r.method === 'PATCH' && r.path === `/api/me/progress/${id}` && r.data.ebookLocation.startsWith('epubcfi(')))

    await native.volumeKey('up')
    await app.until('the first page is back', async () => (await onScreen())[0] === 1)
    expect(await onScreen()).toEqual(first)
  })
})
