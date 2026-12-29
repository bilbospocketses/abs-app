import { test, expect } from '../support/app.mjs'

test('a book that is not downloaded is streamed and can be downloaded', async ({ app }) => {
  const { id } = app.server.books[0]
  await app.start()
  await app.untilFocused('book-card-0')
  await app.press('Enter')
  await app.until('the book page opens', () => app.path() === `/item/${id}`)
  await app.untilFocused('play-button')
  await app.settle(1000)

  const page = await app.page.evaluate(() => ({ text: document.getElementById('item-page').innerText, play: document.querySelector('[data-tv-target="play-button"]').innerText }))
  expect(page.play, 'the play button streams the book').toContain('Stream')
  expect(page.text, 'the page says nothing about a downloaded copy').not.toMatch(/linked to/i)
  await app.press('ArrowRight')
  expect(await app.page.evaluate(() => document.activeElement.innerText.trim()), 'the button after it downloads the book').toBe('download')
})
