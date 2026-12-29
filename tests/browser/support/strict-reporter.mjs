// Judges the tests that ran, and tells run.mjs that the run is still moving. It prints the reasons against a run, but
// never the word GREEN: only run.mjs knows whether the run counts.
//
// Normal run: green only if every test ran and passed at the first try, none was skipped, there are at least as many as
// the number in suite.json, and every test is named by a deliberate break.
// Breaks run: each project is the app with one deliberate break; green only if every test in it failed for the reason
// the break gives.
import { BREAKS, SUITE } from './suite.mjs'

const say = (line) => console.log(line)
const tell = (message) => process.send?.(message)
const plain = (text) => text.replace(/\u001b\[[0-9;]*m/g, '')

export default class StrictReporter {
  constructor({ breaks = false } = {}) {
    this.breaks = breaks
    this.errors = []
    this.steps = 0
  }

  printsToStdio() {
    return false
  }

  progress(what, more) {
    tell({ progress: ++this.steps, what, ...more })
  }

  onBegin(_config, suite) {
    this.suite = suite
    this.progress('the run began')
  }

  onTestBegin(test) {
    this.progress(`started: ${test.title}`, { inTests: true })
  }

  onStepBegin(test, _result, step) {
    this.progress(`${test.title}: ${step.title}`)
  }

  onStepEnd(test, _result, step) {
    this.progress(`${test.title}: ${step.title}, done`)
  }

  onTestEnd(test) {
    this.progress(`ended: ${test.title}`)
  }

  onError(error) {
    this.errors.push(plain(error.message || String(error.value)))
  }

  onEnd(result) {
    const tests = this.suite?.allTests() || []
    const bad = this.breaks ? this.judgeBreaks(tests) : this.judge(tests)
    bad.push(...this.errors.map((e) => `error outside a test: ${e}`))
    // In a breaks run every test fails, so "failed" is what Playwright should say
    if (result.status !== 'passed' && !(this.breaks && result.status === 'failed')) bad.push(`Playwright ended with "${result.status}"`)
    for (const line of bad) say(`  ${line}`)
    tell({ verdict: bad.length ? 'red' : 'green' })
    return { status: bad.length ? 'failed' : 'passed' }
  }

  judge(tests) {
    const bad = []
    const count = { passed: 0, failed: 0, skipped: 0, flaky: 0 }
    for (const test of tests) {
      const outcome = test.outcome()
      const kind = !test.results.length || outcome === 'skipped' ? 'skipped' : outcome === 'flaky' || test.results.length > 1 ? 'flaky' : test.results[0].status === 'passed' ? 'passed' : 'failed'
      count[kind]++
      if (kind !== 'passed') bad.push(`${kind}: ${test.title}`)
    }
    say(`\nSTRICT passed=${count.passed} failed=${count.failed} skipped=${count.skipped} flaky=${count.flaky} of ${tests.length}, at least ${SUITE.tests} expected`)
    if (!tests.length) bad.push('no test ran')
    if (tests.length < SUITE.tests) bad.push(`${tests.length} tests are fewer than the ${SUITE.tests} in suite.json`)
    if (tests.length > SUITE.tests) say(`  suite.json says ${SUITE.tests} tests and there are ${tests.length}: raise the number, so losing one is noticed`)
    if (SUITE.breaks) {
      const titles = new Set(tests.map((t) => t.title))
      const covered = new Set(Object.values(BREAKS).flatMap((b) => b.tests))
      for (const title of titles) if (!covered.has(title)) bad.push(`no deliberate break in breaks.mjs turns this test red: ${title}`)
      for (const title of covered) if (!titles.has(title)) bad.push(`breaks.mjs names a test that does not exist: ${title}`)
    }
    return bad
  }

  judgeBreaks(tests) {
    const bad = []
    for (const [name, { what, tests: titles, because }] of Object.entries(BREAKS)) {
      say(`\nBREAK ${name}: ${what}`)
      for (const title of titles) {
        const [result, ...more] = tests.filter((t) => t.title === title && t.parent.project().name === name).flatMap((t) => t.results)
        const message = plain((result?.errors || []).map((e) => e.message || '').join('\n'))
        const verdict = !result || more.length ? 'did not run once' : message.includes('BREAK ERROR') ? message.split('\n')[0] : result.status === 'passed' ? 'passed, although the app is broken' : result.status !== 'failed' ? `ended as ${result.status}` : because.test(message) ? null : `failed, but not because ${because}: ${message.split('\n')[0]}`
        say(`  ${verdict || 'red, as it should be'}: ${title}`)
        if (verdict) bad.push(`${name}: ${verdict}: ${title}`)
      }
    }
    return bad
  }
}
