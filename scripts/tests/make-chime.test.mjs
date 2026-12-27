import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chime } from '../make-chime.mjs'

const raw = new URL('../../android/app/src/main/res/raw/', import.meta.url)
const HEAD = 44

test('chime: the sound in the app is the one the script makes', () => {
  const file = fs.readFileSync(new URL('bell.wav', raw))
  const made = chime()
  assert.deepEqual(file.subarray(0, HEAD), made.subarray(0, HEAD))
  assert.equal(file.length, made.length)
  // Another version of Node may round a sine differently in its last digit
  for (let at = HEAD; at < file.length; at += 2) {
    assert.ok(Math.abs(file.readInt16LE(at) - made.readInt16LE(at)) <= 1, `sample ${(at - HEAD) / 2}`)
  }
})

test('chime: it is the only sound of that name, so the app cannot take another', () => {
  assert.deepEqual(fs.readdirSync(raw).filter((name) => name.startsWith('bell')), ['bell.wav'])
})

test('chime: a WAV file with one channel of 16 bits, which starts and ends in silence', () => {
  const made = chime()
  assert.equal(made.toString('latin1', 0, 4) + made.toString('latin1', 8, 16), 'RIFFWAVEfmt ')
  assert.equal(made.readUInt32LE(4), made.length - 8)
  assert.deepEqual([made.readUInt16LE(20), made.readUInt16LE(22), made.readUInt32LE(24), made.readUInt16LE(34)], [1, 1, 32000, 16])
  assert.equal(made.readUInt32LE(40), made.length - HEAD)
  assert.equal(made.length - HEAD, 2.8 * 32000 * 2)
  assert.equal(made.readInt16LE(HEAD), 0)
  assert.equal(made.readInt16LE(made.length - 2), 0)
})
