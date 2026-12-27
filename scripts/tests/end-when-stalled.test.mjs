// A request that gets nothing more must end, one that goes on must not.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import axios from 'axios'
import { endWhenStalled } from '../../utils/endWhenStalled.js'

test('stalled: the limit starts again with every piece, and ends the request without one', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const seen = []
  const config = { onDownloadProgress: (event) => seen.push(event) }
  endWhenStalled(config, 1000)
  for (let piece = 0; piece < 5; piece++) {
    t.mock.timers.tick(999)
    config.onDownloadProgress(piece)
  }
  assert.equal(config.signal.aborted, false)
  assert.deepEqual(seen, [0, 1, 2, 3, 4])
  t.mock.timers.tick(1000)
  assert.equal(config.signal.aborted, true)
})

test('stalled: nothing is ended after the request is over', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const config = {}
  const stop = endWhenStalled(config, 1000)
  stop()
  t.mock.timers.tick(5000)
  assert.equal(config.signal.aborted, false)
  assert.equal(config.onDownloadProgress, undefined)
})

test('stalled: axios really ends a request whose answer stops half way', async () => {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'Content-Length': 1000 })
    response.write('half')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const config = { url: `http://127.0.0.1:${server.address().port}/`, proxy: false }
    endWhenStalled(config, 50)
    await assert.rejects(axios(config), (error) => axios.isCancel(error))
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
