// A model of the one thing a TV does that Chromium on a computer does not: when the focused card is taken off the page,
// Android puts the focus on a card of the last column. That is what docs/TV_FOCUS_SYSTEM.md ("Virtualizer Considerations")
// says, and what the v1.0.11 column fix is for. It does not say in which row; the nearest one is an assumption, and no
// test depends on it. All this is written from that description, not measured, so only the emulator tests can say whether
// a TV really behaves like this.

const CARDS = '[tabindex="0"]'

export async function installFocusEngine(page) {
  await page.evaluate((CARDS) => {
    const number = (shelf) => Number(shelf.id.slice('shelf-'.length))
    let row = null
    document.addEventListener('focusin', ({ target }) => {
      const shelf = target.closest('[id^="shelf-"]')
      row = shelf && number(shelf)
    })
    new MutationObserver((changes) => {
      const cardRemoved = changes.some((c) => [...c.removedNodes].some((n) => /-card-\d+$/.test(n.id || '')))
      if (!cardRemoved || row === null || document.activeElement !== document.body) return
      const [nearest] = [...document.querySelectorAll('[id^="shelf-"]')].filter((s) => s.querySelector(CARDS)).sort((a, b) => Math.abs(number(a) - row) - Math.abs(number(b) - row))
      const cards = [...(nearest?.querySelectorAll(CARDS) || [])].sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)
      cards.at(-1)?.focus({ preventScroll: true })
    }).observe(document.getElementById('bookshelf-wrapper'), { childList: true, subtree: true })
  }, CARDS)
}

// Takes the focused card off the page and puts it back, which is what makes the TV move the focus. The app used to do this
// itself while scrolling. It should not any more, so a test that needs it has to do it.
export function dropFocusedCard(page) {
  return page.evaluate(() => {
    const card = document.activeElement
    if (/^shelf-/.test(card.parentElement?.id || '')) card.parentElement.appendChild(card)
  })
}
