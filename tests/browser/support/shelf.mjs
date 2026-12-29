// The four virtualized shelf pages, and what "the focus ring stays where it belongs" means on them.
import { expect, NOWHERE } from './app.mjs'

// tab: how many presses of Right from the Home tab. opens: the page a card leads to.
export const SHELVES = {
  books: { tab: 1, card: 'book-card-', opens: '/item/' },
  series: { tab: 2, card: 'series-card-', opens: '/bookshelf/series/' },
  collections: { tab: 3, card: 'collection-card-', opens: '/collection/' },
  playlists: { tab: 5, card: 'playlist-card-', opens: '/playlist/' }
}

export class Shelf {
  constructor(app, name) {
    this.app = app
    this.name = name
    Object.assign(this, SHELVES[name])
    this.items = app.server[name]
  }

  // Start the app, go to the shelf with the remote, and move to a column: the third, or the last if there are fewer
  async open({ column = 2, wooden = false } = {}) {
    const { app } = this
    await app.start()
    await app.untilFocused('book-card-0')
    await app.press('ArrowUp', ...Array(this.tab).fill('ArrowRight'), 'Enter')
    await app.untilFocused(`${this.card}0`)
    await app.settle(1500) // a page that just opened still scrolls itself to the top and picks the first card for a while
    expect(await app.page.locator('#shelf-0').evaluate((shelf) => shelf.classList.contains('bookshelfRow')), 'the shelves are wooden').toBe(wooden)
    this.perRow = await app.page.locator('#shelf-0 [tabindex="0"]').count()
    this.rows = Math.ceil(this.items.length / this.perRow)
    expect(this.items.length, 'enough items to need a virtualized shelf').toBeGreaterThanOrEqual(100)
    this.column = Math.min(column, this.perRow - 1)
    await app.press(...Array(this.column).fill('ArrowRight'))
    expect(app.focus).toBe(`${this.card}${this.column}`)
    this.problems = []
    this.from = app.trace.length
  }

  index() {
    return this.app.focus.startsWith(this.card) ? Number(this.app.focus.slice(this.card.length)) : null
  }

  row() {
    return this.index() === null ? null : Math.floor(this.index() / this.perRow)
  }

  // Where the ring is now, in words
  where() {
    return this.index() === null ? this.app.focus : `in column ${(this.index() % this.perRow) + 1}`
  }

  // The column the ring belongs in on the row of this card: the one the user chose, or the last card of a row too short
  // to have it
  columnAt(index) {
    const inRow = Math.min(this.perRow, this.items.length - Math.floor(index / this.perRow) * this.perRow)
    return Math.min(this.column, inRow - 1)
  }

  // Looks at every frame drawn since the last call and writes down each stretch in which the ring was not where it
  // belongs: on a card of this shelf, in the column the user chose.
  check(during) {
    let last = null
    let stretch = null
    for (const { at, focus } of this.app.trace.slice(this.from)) {
      let wrong = null
      if (focus === NOWHERE) wrong = 'focus lost'
      else if (!focus.startsWith(this.card)) wrong = `focus left the shelf for ${focus}`
      else {
        const index = Number(focus.slice(this.card.length))
        if (index % this.perRow !== this.columnAt(index)) wrong = `wrong column: ${focus} is in column ${(index % this.perRow) + 1}, not ${this.columnAt(index) + 1}`
      }
      if (wrong && stretch?.wrong === wrong) stretch.until = at
      else if (wrong) this.problems.push((stretch = { wrong, during, after: last, from: at, until: at }))
      else stretch = null
      if (focus !== NOWHERE) last = focus
    }
    this.from = this.app.trace.length
  }

  // At rest, the ring must be on a card the user can see
  async checkAtRest(during) {
    await this.app.settle(3000) // longer than any timer the app starts after a key press
    this.check(`after ${during}`)
    if (this.index() !== null && !(await this.app.isFocusOnScreen())) this.problems.push({ wrong: `${this.app.focus} has the focus but is not fully on screen`, during: `after ${during}` })
  }

  report() {
    return this.problems.map((p) => `${p.wrong}, ${p.during}` + (p.from === undefined ? '' : ` (${p.until - p.from + 16} ms, last seen on ${p.after})`))
  }
}
