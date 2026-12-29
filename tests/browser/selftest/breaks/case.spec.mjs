import { test } from '../../support/app.mjs'

test('a test of the app', async ({ app }) => {
  await app.start()
  if (process.env.ABS_CASE !== 'break-not-noticed') throw new Error('broken on purpose')
})
