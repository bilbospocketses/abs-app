// Tests the judge. Each case is a tiny suite that must come out green or red, and red for the right reason: a judge that
// says green to everything looks exactly like an app without bugs.
//
// The exit code is the verdict. In every case the last line must agree with it, and the word GREEN may stand in the
// output only if the exit code is 0.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CASES = [
  { name: 'passes', green: true, says: 'STRICT passed=1 failed=0 skipped=0 flaky=0 of 1' },
  { name: 'skipped', says: 'skipped: this test is skipped' },
  { name: 'skips-itself', says: 'skipped: this test skips itself' },
  { name: 'no-tests', says: 'no test ran' },
  { name: 'page-error', says: 'errors thrown in the page' },
  { name: 'vue-error', says: "errors in the browser's console" },
  { name: 'allowed-error', green: true, says: 'STRICT passed=1 failed=0 skipped=0 flaky=0 of 1' },
  { name: 'allowed-error-gone', says: 'errors on the list of allowed ones that did not happen: take them off' },
  { name: 'native-call', says: 'native calls with no fake answer' },
  { name: 'server-request', says: 'server requests with no fake reply' },
  { name: 'elsewhere', says: 'requests to anywhere else' },
  { name: 'elsewhere-web-socket', says: /requests to anywhere else[^]*"WebSocket ws:\/\/elsewhere\.test\/socket"/ },
  { name: 'elsewhere-popup', says: /requests to anywhere else[^]*"GET http:\/\/elsewhere\.test\/popup, from a popup"/ },
  { name: 'popup-at-the-end', says: /Error: pages open at the end that are not the test's own/ },
  { name: 'slow-clock', green: true, says: 'STRICT passed=1 failed=0 skipped=0 flaky=0 of 1' },
  { name: 'never-happens', says: 'waited 15000 ms of app time, but it never happened: something impossible' },
  { name: 'never-idle', says: 'the page never comes to rest: it asked for something more than 2000 times while its clock stood still' },
  { name: 'never-rests', says: 'the page never comes to rest: it asked for something more than 2000 times while its clock stood still' },
  { name: 'hangs', says: /STUCK: no step began or ended for 5 s\. The last one was: (started: )?this test hangs/, stuckSeconds: '5' },
  // Every test runs and passes, and still a call with extra arguments is no green run. That is the only reason given.
  { name: 'extra-arguments', extra: ['--workers=1'], says: /STRICT passed=1 failed=0 skipped=0 flaky=0 of 1,[^]*\nRED: a call with extra arguments never counts as a green run \(--workers=1\)\n$/ },
  { name: 'too few tests', specs: 'too-few', says: '1 tests are fewer than the 2 in suite.json' },
  { name: 'a test without a break', specs: 'too-few', says: 'no deliberate break in breaks.mjs turns this test red: nobody challenges this test' },
  // The other way of judging: with --breaks, a test must fail
  { name: 'break-noticed', specs: 'breaks', green: true, says: 'red, as it should be: a test of the app' },
  { name: 'break-not-noticed', specs: 'breaks', says: 'passed, although the app is broken: a test of the app' },
  { name: 'break-noticed-for-another-reason', specs: 'breaks', says: 'failed, but not because /broken in some other way/' },
  { name: 'break-fits-nowhere', specs: 'breaks', says: 'matches 0 places in this build, not 1' },
  { name: 'break-fits-many-places', specs: 'breaks', says: 'BREAK ERROR: "break-fits-many-places" matches ' },
  { name: 'break-without-its-test', specs: 'breaks', says: 'did not run once: a test that does not exist' }
]

function run({ name, specs = 'cases', stuckSeconds, extra = [] }) {
  const env = { ...process.env, ABS_CASE: name, ABS_SPECS: path.join(HERE, specs), ABS_OUT: path.join(HERE, '../out/selftest'), ABS_WORKERS: '1' }
  if (stuckSeconds) env.ABS_STUCK_SECONDS = stuckSeconds
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(HERE, '../run.mjs'), ...(specs === 'breaks' ? ['--breaks'] : []), ...(extra.length ? ['--', ...extra] : [])], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    let stdout = ''
    child.stdout.on('data', (data) => ((output += data), (stdout += data)))
    child.stderr.on('data', (data) => (output += data))
    child.on('close', (code) => resolve({ code, output, lastLine: stdout.trimEnd().split('\n').at(-1) }))
  })
}

let wrong = 0
for (const expected of CASES) {
  const { code, output, lastLine } = await run(expected)
  const said = expected.says instanceof RegExp ? expected.says.test(output) : output.includes(expected.says)
  const green = code === 0
  const problems = []
  if (green !== !!expected.green) problems.push(`exit code ${code}`)
  if (!said) problems.push('it does not say what it should')
  if (!lastLine.startsWith(green ? 'GREEN' : 'RED: ')) problems.push(`exit code ${code}, but the last line is "${lastLine}"`)
  if (!green && output.includes('GREEN')) problems.push(`exit code ${code}, but the output says GREEN`)
  const ok = !problems.length
  console.log(`${ok ? 'ok   ' : 'WRONG'} ${expected.name}: ${expected.green ? 'green' : 'red'}, "${expected.says}"`)
  if (!ok) {
    wrong++
    console.log(`${problems.join('\n')}\n${output}`)
  }
}
console.log(wrong ? `SELFTEST RED: ${wrong} of ${CASES.length} cases` : `SELFTEST GREEN: ${CASES.length} cases`)
process.exit(wrong ? 1 : 0)
