import { test, expect, NOWHERE } from '../support/app.mjs'
import { SHELVES, Shelf } from '../support/shelf.mjs'
import { dropFocusedCard, installFocusEngine } from '../support/focus-engine.mjs'

// Fast scrolling on the virtualized shelves, where cards come and go under the focus. Strict on purpose: the right
// column every time, and the focus never lost, not even for one drawn frame.
//
// The held button is also tried on wooden shelves, the layout that is off in a fresh install: its rows are lower.
for (const [name, wooden] of [...Object.keys(SHELVES).map((name) => [name, false]), ['books', true]]) {
  const title = wooden ? `${name} on wooden shelves` : name
  test.describe(() => {
    test.use({ deviceSettings: { enableAltView: !wooden } })

    test(`${title}: a held Down and a held Up keep the column`, async ({ app }) => {
      const shelf = new Shelf(app, name)
      await shelf.open({ wooden })
      const most = shelf.rows * 3

      await app.hold('ArrowDown', () => shelf.row() === shelf.rows - 1, { most })
      shelf.check('during a held Down')
      expect.soft(shelf.row(), 'a held Down reaches the last row').toBe(shelf.rows - 1)
      await app.hold('ArrowDown', (sent) => sent === 5) // still holding at the end of the list
      await shelf.checkAtRest('a held Down')
      expect.soft(shelf.row(), 'the focus stays in the last row').toBe(shelf.rows - 1)

      // Let go at the first row. If the focus is off the shelf by then, the app moved it there itself: no key was pressed.
      await app.hold('ArrowUp', () => shelf.row() === 0 || (shelf.row() === null && app.focus !== NOWHERE), { most })
      shelf.check('during a held Up')
      await shelf.checkAtRest('a held Up')
      expect.soft(shelf.row(), 'a held Up reaches the first row and stays there').toBe(0)
      expect(shelf.report(), 'moments when the ring was not where it belongs').toEqual([])
    })

    // Counted in rows per key event, not in seconds. The two holds going up have an odd and an even number of key events,
    // because an app that moves on every other one is only late after one of them.
    test(`${title}: a held button moves one row per key event, and nothing moves after release`, async ({ app }) => {
      const shelf = new Shelf(app, name)
      await shelf.open({ wooden })
      const wrong = []
      for (const [key, times, step] of [
        ['ArrowDown', 12, 1],
        ['ArrowUp', 5, -1],
        ['ArrowUp', 4, -1]
      ]) {
        const what = `${key} held for ${times} key events`
        let row = shelf.row()
        await app.hold(key, (sent) => {
          const now = shelf.row()
          if (now === null) wrong.push(`${what}: key event ${sent} left the shelf without the ring`)
          else if (now !== row + step) wrong.push(`${what}: key event ${sent} moved the ring ${now - row} rows, not ${step}`)
          row = now ?? row + step
          return sent === times
        })
        const released = app.focus
        const from = app.trace.length
        await app.settle(3000)
        const later = new Set(app.trace.slice(from).map((t) => t.focus))
        later.delete(released)
        if (later.size) wrong.push(`${what}: after release on ${released} the focus moved on to ${[...later].join(', ')}`)
      }
      expect(wrong, 'key events that did not move the ring one row, and moves nobody asked for').toEqual([])
    })
  })
}

for (const name of Object.keys(SHELVES)) {
  test(`${name}: bursts of fast presses keep the column`, async ({ app }) => {
    const shelf = new Shelf(app, name)
    await shelf.open()
    const burst = async (key, times) => {
      const before = shelf.row()
      for (let i = 0; i < times; i++) {
        await app.page.keyboard.press(key)
        await app.tick(100)
      }
      const what = `${times} fast presses of ${key}`
      shelf.check(`during ${what}`)
      await shelf.checkAtRest(what)
      const moved = key === 'ArrowDown' ? shelf.row() > before : shelf.row() < before
      expect.soft(moved, `${what} from row ${before + 1} moved that way (now ${shelf.row() === null ? `on ${app.focus}` : `in row ${shelf.row() + 1}`})`).toBe(true)
    }

    await burst('ArrowDown', 9)
    await burst('ArrowUp', 4)
    await burst('ArrowDown', 6)
    // Another column, chosen in the middle of the shelf
    const sideways = shelf.column === shelf.perRow - 1 ? 'ArrowLeft' : 'ArrowRight'
    shelf.column += sideways === 'ArrowLeft' ? -1 : 1
    await app.press(sideways)
    await burst('ArrowDown', 5)
    await burst('ArrowUp', 7)
    expect(shelf.report(), 'moments when the ring was not where it belongs').toEqual([])
  })

  test.describe(() => {
    test.use({ items: 119 }) // one short of a full last row, on a shelf of five columns and on one of two
    test(`${name}: a short last row does not change the column`, async ({ app }) => {
      const shelf = new Shelf(app, name)
      await shelf.open({ column: Infinity }) // the last column, which the last row does not have
      expect(shelf.columnAt(shelf.items.length - 1), 'the last row is too short for this column').toBeLessThan(shelf.column)
      await app.hold('ArrowDown', () => shelf.row() === shelf.rows - 1, { most: shelf.rows * 3 })
      await shelf.checkAtRest('a held Down')
      expect.soft(shelf.row(), 'a held Down reaches the short last row').toBe(shelf.rows - 1)
      await app.hold('ArrowUp', (sent) => sent === 6)
      await shelf.checkAtRest('a held Up')
      expect.soft(shelf.row(), 'a held Up leaves the last row').toBeLessThan(shelf.rows - 1)
      expect(shelf.report(), 'moments when the ring was not where it belongs').toEqual([])
    })
  })

  // The drift that v1.0.11 fixed needs a TV to happen, so this one runs with a model of what a TV does, and provokes it
  // after every frame. The ring jumps to the last column each time, but once the scrolling stops it must be back.
  test(`${name}: the column survives a TV that moves the focus itself`, async ({ app }) => {
    const shelf = new Shelf(app, name)
    await shelf.open({ column: 0 })
    await installFocusEngine(app.page)
    for (const [key, frames, way] of [
      ['ArrowDown', 6, 1],
      ['ArrowUp', 3, -1]
    ]) {
      const before = shelf.row()
      for (let frame = 0; frame < frames; frame++) {
        await app.holdOnSlowTv(key, { frames: 1, keys: 3 })
        await dropFocusedCard(app.page)
        await app.rest()
        expect(shelf.where(), 'where the modeled TV moves the focus').toBe(`in column ${shelf.perRow}`)
      }
      await app.settle(3000)
      expect(shelf.where(), `the column at rest after a held ${key}`).toBe(`in column ${shelf.column + 1}`)
      expect(Math.sign(shelf.row() - before), `the way a held ${key} went, from row ${before + 1} to row ${shelf.row() + 1}`).toBe(way)
      expect(await app.isFocusOnScreen(), `${app.focus} is fully on screen`).toBe(true)
    }
  })

  for (const [direction, up] of [
    ['down', 0],
    ['up', 5]
  ]) {
    test(`${name}: Enter right after a fast scroll ${direction} opens the card with the ring`, async ({ app }) => {
      const shelf = new Shelf(app, name)
      await shelf.open()
      await app.hold('ArrowDown', (sent) => sent === 13)
      if (up) await app.hold('ArrowUp', (sent) => sent === up)

      expect.soft(app.focus, 'some card has the ring when Enter is pressed').not.toBe(NOWHERE)
      // If none has, that is a failure already. Go on when the ring is back, to see what Enter does then.
      await app.until('a card has the ring', () => shelf.index() !== null)
      const index = shelf.index()
      await app.press('Enter')
      await app.until('Enter opens a page', () => app.path().startsWith(shelf.opens))
      expect(app.path(), `Enter opened something else than ${shelf.card}${index}`).toBe(shelf.opens + shelf.items[index].id)
    })
  }
}
