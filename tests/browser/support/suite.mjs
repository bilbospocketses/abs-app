// The suite that runs: a folder with spec files, a suite.json and a breaks.mjs. ABS_SPECS names another one than specs;
// the self-test uses that.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const SPECS = path.resolve(HERE, '..', process.env.ABS_SPECS || 'specs')
export const SUITE = JSON.parse(fs.readFileSync(path.join(SPECS, 'suite.json'), 'utf8'))
export const BREAKS = SUITE.breaks ? (await import(pathToFileURL(path.join(SPECS, 'breaks.mjs')).href)).BREAKS : {}
