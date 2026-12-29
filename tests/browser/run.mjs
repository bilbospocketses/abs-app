// Runs the browser tests and says green or red with its exit code.
//
//   node run.mjs             every test, against the web build named by ABS_WEB_BUILD (default: the repo's dist)
//   node run.mjs --breaks    every deliberate break: the tests it names must go red
//   node run.mjs -- <args>   passes arguments to Playwright, for a look at one test. Never counts as a green run.
//
// There is no time limit. The strict reporter reports every step; when no step has begun or ended for a long while the
// run is stuck, and it is stopped with a note of what was going on.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const STUCK_AFTER = 300
// The self-test sets a shorter limit. It counts from the start of the first test only, because how long Playwright takes
// to get there depends on the machine.
const STUCK_AFTER_IN_TESTS = Number(process.env.ABS_STUCK_SECONDS || STUCK_AFTER)
const args = process.argv.slice(2)
const breaks = args.includes('--breaks')
const extra = args.includes('--') ? args.slice(args.indexOf('--') + 1) : []
const unknown = args.slice(0, args.includes('--') ? args.indexOf('--') : undefined).filter((a) => a !== '--breaks')
if (unknown.length) {
  console.error(`unknown argument: ${unknown.join(' ')}`)
  process.exit(2)
}

const playwright = path.join(HERE, 'node_modules/@playwright/test/cli.js')
if (!fs.existsSync(playwright)) {
  console.error(`Playwright is not installed: run "npm ci" in ${HERE}`)
  process.exit(2)
}
const child = spawn(process.execPath, [playwright, 'test', '--config', path.join(HERE, 'playwright.config.mjs'), ...extra], {
  cwd: HERE,
  env: { ...process.env, ABS_BREAKS: breaks ? '1' : '' },
  stdio: ['ignore', 'inherit', 'inherit', 'ipc']
})

let last = { at: Date.now(), what: 'Playwright was started' }
let limit = STUCK_AFTER
let verdict = null
let stuck = false
child.on('message', (message) => {
  if (message.progress) last = { at: Date.now(), what: message.what }
  if (message.inTests) limit = STUCK_AFTER_IN_TESTS
  if (message.verdict) verdict = message.verdict
})

// Every process below the given one, with its command line (Linux)
function below(pid) {
  if (!fs.existsSync('/proc')) return []
  const parents = new Map()
  for (const entry of fs.readdirSync('/proc').filter((e) => /^\d+$/.test(e))) {
    try {
      const parent = Number(fs.readFileSync(`/proc/${entry}/stat`, 'utf8').split(') ').at(-1).split(' ')[1])
      parents.set(parent, [...(parents.get(parent) || []), { pid: Number(entry), command: fs.readFileSync(`/proc/${entry}/cmdline`, 'utf8').replaceAll('\0', ' ').slice(0, 160) }])
    } catch {
      // it ended while we looked
    }
  }
  const all = []
  const walk = (parent) => (parents.get(parent) || []).forEach((p) => (all.push(p), walk(p.pid)))
  walk(pid)
  return all
}

function stop() {
  for (const { pid } of [...below(child.pid), { pid: child.pid }].reverse()) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // already gone
    }
  }
}

const watch = setInterval(() => {
  if (stuck || Date.now() - last.at < limit * 1000) return
  stuck = true
  console.error(`\nSTUCK: no step began or ended for ${limit} s. The last one was: ${last.what}\nRunning:`)
  for (const { pid, command } of below(child.pid)) console.error(`  ${pid} ${command}`)
  stop()
}, 1000)
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop)

child.on('exit', (code, signal) => {
  clearInterval(watch)
  // The only place that says GREEN, so the word and the exit code cannot differ
  const red = []
  if (stuck) red.push('the run was stuck')
  else if (!verdict) red.push('the run ended without a verdict')
  else if (verdict !== 'green') red.push('the reasons are above')
  if (code !== 0) red.push(`Playwright ended with ${signal ? `signal ${signal}` : `exit code ${code}`}`)
  if (extra.length) red.push(`a call with extra arguments never counts as a green run (${extra.join(' ')})`)
  console.log(red.length ? `RED: ${red.join('; ')}` : 'GREEN')
  process.exit(red.length ? 1 : 0)
})
