// Breaks for the self-test: one per run, picked by ABS_CASE. case.spec.mjs has the test each of them names.
const ONE_PLACE = [/openAs:"epub"/, 'openAs:"epub" ']
const cases = {
  'break-noticed': { edits: [ONE_PLACE], because: /broken on purpose/ },
  'break-not-noticed': { edits: [ONE_PLACE], because: /broken on purpose/ },
  'break-noticed-for-another-reason': { edits: [ONE_PLACE], because: /broken in some other way/ },
  'break-fits-nowhere': { edits: [[/this text is in no build/, '']], because: /broken on purpose/ },
  'break-fits-many-places': { edits: [[/function/, 'function']], because: /broken on purpose/ },
  'break-without-its-test': { edits: [ONE_PLACE], because: /broken on purpose/, test: 'a test that does not exist' }
}
const { test = 'a test of the app', ...one } = cases[process.env.ABS_CASE]

export const BREAKS = { [process.env.ABS_CASE]: { what: 'a break for the self-test', tests: [test], ...one } }
