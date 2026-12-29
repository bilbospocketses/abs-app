import { test, expect, NOWHERE } from '../support/app.mjs'

test('arrow keys do nothing on a phone', async ({ app }) => {
  await app.start()
  await app.untilVisible('#book-card-0')
  await app.settle(6000) // longer than the TV code would wait for its class
  for (const key of ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft']) {
    const prevented = await app.page.evaluate((k) => {
      const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
      document.body.dispatchEvent(event)
      return event.defaultPrevented
    }, key)
    await app.press(key)
    expect(app.focus, 'arrow keys moved the focus').toBe(NOWHERE)
    expect(prevented, `the app swallowed ${key}`).toBe(false)
  }
  expect(await app.page.evaluate(() => document.documentElement.classList.contains('android-tv'))).toBe(false)
})
