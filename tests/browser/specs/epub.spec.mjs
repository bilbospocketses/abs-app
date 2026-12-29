import { test, expect } from '../support/app.mjs'
import { makeEpub, paragraphsOnScreen } from '../support/epub.mjs'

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

    const onScreen = () => paragraphsOnScreen(page)
    await app.until('the first page of the book is on screen', async () => (await onScreen())[0] === 1)
    const first = await onScreen()
    expect(first.length, 'paragraphs on the first page').toBeGreaterThan(1)
    expect(first.at(-1), 'the book is longer than one page').toBeLessThan(book.paragraphs)
    await app.settle(1000)

    // The volume buttons of a TV only change the volume, so the app must not ask Android for them
    const volumeKeysTaken = () => native.called('VolumeButtons', 'watchVolume').length
    expect(volumeKeysTaken(), 'times the app took the volume keys on a TV').toBe(0)

    await app.press('ArrowRight')
    await app.until('the next page is on screen', async () => (await onScreen())[0] >= first.at(-1))
    const second = await onScreen()
    expect(second.at(-1)).toBeGreaterThan(first.at(-1))
    await app.until('the server is told the new place', () => server.requests.some((r) => r.method === 'PATCH' && r.path === `/api/me/progress/${id}` && r.data.ebookLocation.startsWith('epubcfi(')))

    await app.press('ArrowLeft')
    await app.until('the first page is back', async () => (await onScreen())[0] === 1)
    expect(await onScreen()).toEqual(first)
    expect(volumeKeysTaken(), 'times the app took the volume keys on a TV').toBe(0)
  })
})
