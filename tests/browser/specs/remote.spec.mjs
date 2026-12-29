import { test, expect } from '../support/app.mjs'

test('Back from a book returns to the card it was opened from', async ({ app }) => {
  const { page, server } = app
  await app.start()
  await app.untilFocused('book-card-0')
  await app.press('ArrowUp') // to the tab bar
  expect(app.focus).toBe('/bookshelf')
  await app.press('ArrowRight', 'Enter') // the Library tab
  await app.until('the Library page opens', () => app.path() === '/bookshelf/library')
  await app.untilFocused('book-card-0')

  const perRow = await page.locator('#shelf-0 [id^="book-card-"]').count()
  expect(perRow).toBeGreaterThan(2)
  await app.press('ArrowRight', 'ArrowRight')
  await app.untilFocused('book-card-2')
  let index = 2
  for (let row = 1; row <= 6; row++) {
    await app.press('ArrowDown')
    index += perRow
    await app.untilFocused(`book-card-${index}`)
  }
  await app.until('the first rows are gone from the page', async () => (await page.locator('#book-card-0').count()) === 0)

  await app.press('Enter')
  const { id } = server.books[index]
  await app.until('the book opens', () => app.path() === `/item/${id}`)
  await app.untilFocused('play-button')
  expect(server.count('GET', `/api/items/${id}`), 'one Enter opens the book once').toBe(1)

  await app.back()
  await app.until('the Library page is back', () => app.path() === '/bookshelf/library')
  await app.untilFocused(`book-card-${index}`)
  await app.settle(3000)
  expect(app.focus, 'the focus stays on the card').toBe(`book-card-${index}`)
  expect(await app.isFocusOnScreen(), 'the card is fully on screen').toBe(true)
})

test.describe(() => {
  test.use({ nativeTvClass: false })
  // Needs PR 94. MainActivity.kt puts the android-tv class on the page, and on a bad cold start it gets lost.
  test('the remote works when the native TV class never arrives', async ({ app }) => {
    await app.start()
    await app.untilFocused('book-card-0')
    await app.press('ArrowUp')
    expect(app.focus).toBe('/bookshelf')
  })
})
