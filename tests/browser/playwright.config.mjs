// Started by run.mjs, which also watches that the run keeps moving.
import { defineConfig } from '@playwright/test'
import { BREAKS, SPECS } from './support/suite.mjs'
import { checkBuild } from './support/web-build.mjs'

checkBuild()
const breaks = process.env.ABS_BREAKS === '1'

// A TV has no touch screen, and for such a device Android's WebView switches on Chromium's own arrow-key navigation.
// The app has to work with it on, so the TV tests run with it on. A phone does not have it.
const tv = { tv: true, launchOptions: { args: ['--enable-spatial-navigation'] } }
const phone = { tv: false }
const PHONE_FILES = /phone\.spec\.mjs$/
const exactly = (titles) => new RegExp(`(${titles.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`)

export default defineConfig({
  testDir: SPECS,
  outputDir: process.env.ABS_OUT || './out/results',
  forbidOnly: true,
  retries: 0,
  fullyParallel: true,
  workers: Number(process.env.ABS_WORKERS || 3),
  // No time limits: run.mjs stops a run that no longer moves, and waits inside a test are measured in app time
  timeout: 0,
  reporter: [['list'], ['./support/strict-reporter.mjs', { breaks }]],
  use: {
    viewport: { width: 960, height: 540 }, // what a 1080p TV gives the app
    deviceScaleFactor: 2,
    screenshot: breaks ? 'off' : 'only-on-failure',
    trace: breaks ? 'off' : 'retain-on-failure'
  },
  projects: breaks
    ? Object.entries(BREAKS).map(([name, b]) => ({ name, grep: exactly(b.tests), use: { ...(b.phone ? phone : tv), deliberateBreak: name } }))
    : [
        { name: 'tv', testIgnore: PHONE_FILES, use: tv },
        { name: 'phone', testMatch: PHONE_FILES, use: phone }
      ]
})
