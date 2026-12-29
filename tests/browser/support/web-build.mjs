// The web build under test: the folder `npm run generate` writes (dist), or assets/public out of an unpacked APK.
// Named by ABS_WEB_BUILD; without it, the repo's own dist.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BREAKS } from './suite.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
export const WEB_BUILD = path.resolve(process.env.ABS_WEB_BUILD || path.join(REPO, 'dist'))

const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.json': 'application/json' }

export function checkBuild() {
  if (!fs.existsSync(path.join(WEB_BUILD, 'index.html')) || !fs.existsSync(path.join(WEB_BUILD, '_nuxt'))) throw new Error(`no web build in ${WEB_BUILD}: run "npm run generate" in the repo, or set ABS_WEB_BUILD`)
  nativeBridge()
}

// Capacitor's script that connects the page to Android: beside the web build in an APK, in the npm package otherwise
export function nativeBridge() {
  const places = [path.join(WEB_BUILD, '../native-bridge.js'), path.join(REPO, 'node_modules/@capacitor/android/capacitor/src/main/assets/native-bridge.js')]
  const found = places.find((p) => fs.existsSync(p))
  if (!found) throw new Error(`Capacitor's native-bridge.js is in none of these places: ${places.join(', ')}`)
  return fs.readFileSync(found, 'utf8')
}

// Capacitor serves index.html for any path without an extension
export function readFile(pathname, broken) {
  const rel = path.extname(pathname) ? decodeURIComponent(pathname) : '/index.html'
  const file = path.join(WEB_BUILD, rel)
  if (!file.startsWith(WEB_BUILD + path.sep) || !fs.existsSync(file)) return null
  return { contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: broken?.get(file) || fs.readFileSync(file) }
}

// Applies one deliberate break to the built JavaScript. Every edit must match exactly one place: a break that no longer
// fits the code would "prove" a test that was never challenged.
const brokenBuilds = new Map()
export function breakBuild(name) {
  if (!name) return null
  if (!BREAKS[name]) throw new Error(`BREAK ERROR: no break is called "${name}"`)
  if (brokenBuilds.has(name)) return brokenBuilds.get(name)
  const dir = path.join(WEB_BUILD, '_nuxt')
  const scripts = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => path.join(dir, f))
  const changed = new Map()
  for (const [pattern, replacement] of BREAKS[name].edits) {
    let hits = 0
    for (const file of scripts) {
      const source = (changed.get(file) || fs.readFileSync(file)).toString('utf8')
      const n = (source.match(new RegExp(pattern, 'g')) || []).length
      if (!n) continue
      hits += n
      changed.set(file, Buffer.from(source.replace(pattern, replacement)))
    }
    if (hits !== 1) throw new Error(`BREAK ERROR: "${name}" matches ${hits} places in this build, not 1, so it proves nothing: ${pattern}`)
  }
  brokenBuilds.set(name, changed)
  return changed
}
