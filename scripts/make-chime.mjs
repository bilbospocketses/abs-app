#!/usr/bin/env node
// Makes the chime of the sleep timer from sine tones, so no recording by anyone is in the app:
//   node scripts/make-chime.mjs > android/app/src/main/res/raw/bell.wav
import { pathToFileURL } from 'node:url'

const RATE = 32000 // samples in a second
const SECONDS = 2.8
const PITCH = 659.255 // Hz, the note E5
const PEAK = 0.085 // of full scale: about as loud as the bell it took the place of, -28.9 LUFS in the loudest 400 ms
const ATTACK = 0.004 // seconds until a tone is there
const FADE = 0.2 // seconds at the end, so that it does not click

// The tones of the bell: multiple of the pitch, strength, seconds until it has fallen to 1/e
const TONES = [
  [1, 1, 0.75],
  [2, 0.45, 0.45],
  [3, 0.18, 0.28],
  [4.2, 0.1, 0.16]
]

/** The chime as a WAV file, one channel of 16 bits */
export function chime() {
  const count = Math.round(SECONDS * RATE)
  const fade = Math.round(FADE * RATE)
  const mix = new Float64Array(count)
  for (let i = 0; i < count; i++) {
    const t = i / RATE
    for (const [multiple, strength, fall] of TONES) {
      mix[i] += strength * Math.min(1, t / ATTACK) * Math.exp(-t / fall) * Math.sin(2 * Math.PI * PITCH * multiple * t)
    }
    mix[i] *= Math.min(1, (count - 1 - i) / fade)
  }
  const top = mix.reduce((most, value) => Math.max(most, Math.abs(value)), 0)

  const file = Buffer.alloc(44 + count * 2)
  file.write('RIFF', 0, 'latin1')
  file.writeUInt32LE(file.length - 8, 4)
  file.write('WAVEfmt ', 8, 'latin1')
  file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20) // plain samples
  file.writeUInt16LE(1, 22) // one channel
  file.writeUInt32LE(RATE, 24)
  file.writeUInt32LE(RATE * 2, 28)
  file.writeUInt16LE(2, 32)
  file.writeUInt16LE(16, 34)
  file.write('data', 36, 'latin1')
  file.writeUInt32LE(count * 2, 40)
  mix.forEach((value, i) => file.writeInt16LE(Math.round((value / top) * PEAK * 32767), 44 + i * 2))
  return file
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.stdout.write(chime())
