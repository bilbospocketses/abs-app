import { test, expect } from '../support/app.mjs'

// One press of OK is one action, however long the button is held, except on controls marked data-tv-repeat.

async function openSettings(app) {
  await app.start()
  await app.untilFocused('book-card-0')
  await app.page.evaluate(() => window.$nuxt.$router.push('/settings'))
  await app.until('the Settings page opens', () => app.path() === '/settings')
  await app.settle(1500)
}

// Presses a key until the control with the focus is the one wanted
async function walkTo(app, key, what, isIt, most = 40) {
  for (let i = 0; i < most; i++) {
    if (await app.page.evaluate(isIt)) return
    await app.press(key)
    await app.settle(200)
  }
  throw new Error(`${most} presses of ${key} do not reach ${what}. Focus is on: ${app.focus}`)
}

const holdOk = (app, times) => app.hold('Enter', (sent) => sent === times)

test('a held OK switches a setting once', async ({ app }) => {
  const saved = () => app.native.called('AbsDatabase', 'updateDeviceSettings')
  await openSettings(app)
  await walkTo(app, 'ArrowDown', 'the switch for the wooden bookshelf', () => document.activeElement === document.querySelector('#settings-page .w-10 [tabindex="0"]'))

  await holdOk(app, 8)
  await app.settle(1000)
  expect(saved().length, 'times a held OK switched the setting').toBe(1)
  expect(app.native.deviceData.deviceSettings.enableAltView, 'the plain layout is off').toBe(false)

  await holdOk(app, 5)
  await app.settle(1000)
  expect(saved().length, 'times two held presses switched the setting').toBe(2)
  expect(app.native.deviceData.deviceSettings.enableAltView, 'the plain layout is on again').toBe(true)
})

test.describe(() => {
  test.use({ deviceSettings: { autoSleepTimer: true } }) // shows the setting that has a window with plus and minus
  test('a held OK keeps plus and minus going', async ({ app }) => {
    const { page } = app
    const minutes = () => page.evaluate(() => Number(document.querySelector('.modal p.font-mono')?.textContent.match(/\d+/)[0]))
    await openSettings(app)
    await walkTo(app, 'ArrowDown', 'the length of the sleep timer', () => document.activeElement.matches('.settings-dropdown') && document.activeElement.querySelector('input').value === '15 min')
    await app.press('Enter')
    await app.untilVisible('.modal li[role="option"]')
    await app.settle(1000)
    await walkTo(app, 'ArrowDown', 'Custom time', () => document.activeElement.matches('.modal li:last-child'))
    await app.press('Enter')
    await app.untilVisible('.modal [data-tv-target="modal-back"]')
    await app.settle(1000)
    expect(await minutes(), 'minutes before').toBe(1)

    await walkTo(app, 'ArrowDown', 'minus or plus', () => /^(add|remove)$/.test(document.activeElement.textContent.trim()), 5)
    await walkTo(app, 'ArrowRight', 'plus', () => document.activeElement.textContent.trim() === 'add', 5)
    await holdOk(app, 7)
    expect(await minutes(), 'minutes after OK was held on plus for 7 key events').toBe(8)
    await walkTo(app, 'ArrowLeft', 'minus', () => document.activeElement.textContent.trim() === 'remove', 5)
    await holdOk(app, 4)
    expect(await minutes(), 'minutes after OK was held on minus for 4 key events').toBe(4)
  })
})
