// The day names on the history page, on the days around a clock change. Runs the page's own code.
process.env.TZ = 'America/New_York'

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { addDays, format } from 'date-fns'

const page = readFileSync(new URL('../../pages/media/_id/history.vue', import.meta.url), 'utf8')
const script = page.slice(page.indexOf('<script>') + '<script>'.length, page.lastIndexOf('</script>'))
const component = new Function(script.replace(/^import .*$/gm, '').replace('export default', 'return'))()

function dayNames(now, eventTimes) {
  test.mock.timers.enable({ apis: ['Date'], now })
  try {
    const groups = component.computed.groupedMediaEvents.call({
      mediaEvents: eventTimes.map((time) => ({ name: 'Play', timestamp: time.valueOf() })),
      // As in plugins/init.client.js
      $formatDate: (date, pattern) => format(date, pattern),
      $addDaysToToday: (days) => addDays(new Date(), days)
    })
    return Object.keys(groups)
  } finally {
    test.mock.timers.reset()
  }
}

test('history: an ordinary day', () => {
  const now = new Date(2026, 5, 10, 12, 0)
  assert.deepEqual(dayNames(now, [now, new Date(2026, 5, 9, 0, 5), new Date(2026, 5, 8, 23, 55)]), ['Today', 'Yesterday', 'Jun 08, 2026'])
})

test('history: just after midnight, the day after the clocks went forward', () => {
  const now = new Date(2026, 2, 9, 0, 30)
  assert.deepEqual(dayNames(now, [now, new Date(2026, 2, 8, 12, 0), new Date(2026, 2, 7, 12, 0)]), ['Today', 'Yesterday', 'Mar 07, 2026'])
})

test('history: late on the day the clocks go back', () => {
  const now = new Date(2026, 10, 1, 23, 30)
  assert.deepEqual(dayNames(now, [now, new Date(2026, 9, 31, 12, 0), new Date(2026, 9, 30, 12, 0)]), ['Today', 'Yesterday', 'Oct 30, 2026'])
})
