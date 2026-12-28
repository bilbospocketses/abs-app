// THIRD-PARTY-NOTICES.md names every part by others, and the APK carries it. Runs the scripts on a small made-up app.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { crc32 } from 'node:zlib'
import { fileURLToPath } from 'node:url'

const scripts = fileURLToPath(new URL('..', import.meta.url))
const MIT = 'Permission is hereby granted, free of charge,\nto any person.'
const NATIVE = 'android/app/build/third-party/release-parts.txt'

/** A small app in a folder of its own, with the real scripts in it */
function makeApp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'third-party-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  const app = {
    root,
    file: (name) => fs.readFileSync(path.join(root, name), 'utf8'),
    put(name, content) {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
      fs.writeFileSync(path.join(root, name), typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content))
    },
    addPackage(name, version, { license = 'MIT', text = `MIT License\n\nCopyright (c) 2020 ${name}\n\n${MIT}\n` } = {}) {
      app.put(`node_modules/${name}/package.json`, { name, version, license })
      if (text) app.put(`node_modules/${name}/LICENSE`, text)
    },
    bundle: (...names) => app.put('node_modules/.cache/nuxt/third-party-packages.json', names.map((name) => `node_modules/${name}`)),
    run(...args) {
      const { status, stdout, stderr } = spawnSync(process.execPath, [path.join(root, 'scripts/third-party-notices.mjs'), ...args], { encoding: 'utf8' })
      return { status, output: stdout + stderr }
    }
  }
  for (const name of ['third-party-notices.mjs', 'release/check-apk-licenses.sh']) {
    app.put(`scripts/${name}`, fs.readFileSync(path.join(scripts, name)))
    fs.chmodSync(path.join(root, 'scripts', name), 0o755)
  }
  app.put('scripts/third-party-parts.json', {
    npm: { inside: {}, fixes: {} },
    native: [{ license: 'MIT', copyright: ['Copyright Lib'], source: 'https://example.org/lib', parts: { 'org.lib:one': '1.0', 'org.lib:two': '1.0' } }],
    other: [{ name: 'a font', license: 'OFL', copyright: ['Copyright Font'], source: 'https://example.org/font' }],
    texts: { MIT: MIT.split('\n'), OFL: ['The font license.'] }
  })
  app.put('android/capacitor.settings.gradle', "project(':plugin').projectDir = new File('../node_modules/@cap/plugin/android')\n")
  app.addPackage('@cap/plugin', '7.0.0')
  app.addPackage('alpha', '1.0.0')
  app.addPackage('beta', '2.0.0', { license: 'ISC', text: 'ISC License\n\nCopyright Beta\n\nThe ISC terms.\n' })
  app.bundle('alpha', 'beta')
  assert.deepEqual([app.run('write').status, app.run('check').status, app.run('check', '--versions').status], [0, 0, 0])
  return app
}

const green = ({ status, output }) => assert.equal(status, 0, output)
function red({ status, output }, reason) {
  assert.equal(status, 1, output)
  assert.match(output, reason)
}

test('notices: write names every part with its version, license, copyright and source, and each text once', (t) => {
  const file = makeApp(t).file('THIRD-PARTY-NOTICES.md')
  for (const part of ['- `alpha` 1.0.0\n  - License: MIT; text: MIT\n  - Copyright (c) 2020 alpha\n', '- `@cap/plugin` 7.0.0\n', '- `beta` 2.0.0\n  - License: ISC; text: ISC\n  - Copyright Beta\n', '- `org.lib:one` 1.0\n  - License: MIT; text: MIT\n  - Copyright Lib\n  - Source: https://example.org/lib\n', '- `a font`\n  - License: OFL; text: OFL\n']) assert.ok(file.includes(part), part)
  assert.equal(file.split(MIT).length, 2)
})

test('notices: a part that the file does not name is red', (t) => {
  const app = makeApp(t)
  for (const name of ['alpha', 'org.lib:two', 'a font']) {
    const file = app.file('THIRD-PARTY-NOTICES.md')
    app.put('THIRD-PARTY-NOTICES.md', file.replace(`- \`${name}\``, '- `else`'))
    red(app.run('check'), new RegExp(`ERROR: ${name} is in the app but not in THIRD-PARTY-NOTICES.md`))
    app.put('THIRD-PARTY-NOTICES.md', file)
  }
  green(app.run('check'))
  fs.rmSync(path.join(app.root, 'THIRD-PARTY-NOTICES.md'))
  red(app.run('check'), /THIRD-PARTY-NOTICES.md is not there/)
})

test('notices: a new npm package is red until write has run', (t) => {
  const app = makeApp(t)
  app.addPackage('gamma', '1.0.0')
  app.bundle('alpha', 'beta', 'gamma')
  red(app.run('check'), /gamma is in the app but not in/)
  green(app.run('write'))
  green(app.run('check', '--versions'))
})

test('notices: a new Capacitor plugin is red', (t) => {
  const app = makeApp(t)
  app.addPackage('@cap/new', '1.0.0')
  app.put('android/capacitor.settings.gradle', "projectDir = new File('../node_modules/@cap/plugin/android')\nprojectDir = new File('../node_modules/@cap/new/android')\n")
  red(app.run('check'), /@cap\/new is in the app but not in/)
})

test('notices: a new Android library is red, and write waits for its license', (t) => {
  const app = makeApp(t)
  app.put(NATIVE, 'org.lib:lib-bom:9\norg.lib:one:1.0\norg.lib:two:1.0\n')
  green(app.run('check', '--versions'))
  app.put(NATIVE, 'org.lib:one:1.1\norg.lib:two:1.0\norg.new:three:3.0\n')
  red(app.run('check'), /org.new:three is new in the Android app/)
  const before = app.file('THIRD-PARTY-NOTICES.md')
  red(app.run('write'), /Nothing was written/)
  assert.equal(app.file('THIRD-PARTY-NOTICES.md'), before)
})

test('notices: a changed license is red, by its name and by its text', (t) => {
  const app = makeApp(t)
  app.addPackage('alpha', '1.0.1', { license: 'BUSL-1.1' })
  red(app.run('check'), /alpha: the license is BUSL-1.1, and THIRD-PARTY-NOTICES.md says MIT/)
  app.addPackage('alpha', '1.0.1', { text: 'MIT License\n\nCopyright (c) 2020 alpha\n\nOnly for friends.\n' })
  red(app.run('check'), /alpha: the license text is not the one in/)
  app.addPackage('alpha', '1.0.1', { text: `The MIT License (MIT)\r\n\r\nCopyright (c) 2021 alpha\r\n\r\n${MIT.replaceAll('\n', '\r\n  ')}` })
  green(app.run('check'))
})

test('notices: a package without a license text, or whose looked-up license changed, is red', (t) => {
  const app = makeApp(t)
  app.addPackage('bare', '1.0.0', { text: null })
  app.bundle('alpha', 'beta', 'bare')
  red(app.run('write'), /bare 1.0.0 has no license text/)
  const data = JSON.parse(app.file('scripts/third-party-parts.json'))
  data.npm.fixes.bare = { of: 'MIT', copyright: ['Copyright Bare'], text: 'MIT' }
  app.put('scripts/third-party-parts.json', data)
  green(app.run('write'))
  app.addPackage('bare', '1.0.1', { license: 'GPL-2.0-only', text: null })
  red(app.run('check'), /bare: its license was MIT and is now GPL-2.0-only/)
})

test('notices: a package whose license file has no terms is red', (t) => {
  const app = makeApp(t)
  app.bundle('alpha', 'beta', 'hollow')
  for (const text of ['MIT License\n', 'The MIT License (MIT)\n\nCopyright (c) 2020 hollow\nAll rights reserved.\n']) {
    app.addPackage('hollow', '1.0.0', { text })
    red(app.run('write'), /hollow 1.0.0 has no terms in its license file/)
    red(app.run('check'), /hollow 1.0.0 has no terms in its license file/)
  }
})

test('notices: a part of the data file whose license has no text there is red, unless it says so', (t) => {
  const app = makeApp(t)
  const data = JSON.parse(app.file('scripts/third-party-parts.json'))
  for (const part of [data.native[0], data.other[0]]) {
    const { license } = part
    part.license = 'Apache 2.0'
    app.put('scripts/third-party-parts.json', data)
    for (const args of [['write'], ['check'], ['check', '--versions']]) red(app.run(...args), /(org.lib:one|a font): there is no text "Apache 2.0" in/)
    part.text = []
    app.put('scripts/third-party-parts.json', data)
    green(app.run('write'))
    green(app.run('check', '--versions'))
    delete part.text
    part.license = license
  }
  data.npm.fixes.alpha = { of: 'MIT', copyright: ['Copyright Alpha'], text: 'MTI' }
  app.put('scripts/third-party-parts.json', data)
  red(app.run('write'), /alpha: there is no text "MTI" in/)
})

test('notices: another version is red only with --versions', (t) => {
  const app = makeApp(t)
  app.addPackage('alpha', '1.0.1')
  green(app.run('check'))
  red(app.run('check', '--versions'), /alpha: the version is 1.0.1, and THIRD-PARTY-NOTICES.md says 1.0.0/)
  green(app.run('write'))
  green(app.run('check', '--versions'))

  app.put(NATIVE, 'org.lib:one:1.1\n')
  green(app.run('check'))
  red(app.run('check', '--versions'), /org.lib:one: the version is 1.1, .*says 1.0\n(.*\n)*ERROR: org.lib:two is in .* but no longer in the app/)
  green(app.run('write'))
  green(app.run('check', '--versions'))
  // The versions of the list stay when it is gone, as in the check job of the release
  fs.rmSync(path.join(app.root, NATIVE))
  green(app.run('check', '--versions'))
})

test('notices: a file changed by hand is red with --versions', (t) => {
  const app = makeApp(t)
  app.put('THIRD-PARTY-NOTICES.md', app.file('THIRD-PARTY-NOTICES.md').replace('Copyright Lib', 'Copyright Me'))
  red(app.run('check', '--versions'), /is not what "write" makes/)
})

test('notices: without the list of the web build there is no answer', (t) => {
  const app = makeApp(t)
  fs.rmSync(path.join(app.root, 'node_modules/.cache'), { recursive: true })
  red(app.run('check'), /run npm run generate first/)
})

/** A zip file with these files in it, not compressed */
function zip(files) {
  const parts = []
  const directory = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    const fields = Buffer.alloc(26)
    fields.writeUInt16LE(20, 0)
    fields.writeUInt32LE(crc32(data), 10)
    fields.writeUInt32LE(data.length, 14)
    fields.writeUInt32LE(data.length, 18)
    fields.writeUInt16LE(name.length, 22)
    const place = Buffer.alloc(14)
    place.writeUInt32LE(offset, 10)
    const local = Buffer.concat([Buffer.from('PK\x03\x04'), fields, Buffer.from(name), data])
    directory.push(Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), fields, place, Buffer.from(name))
    parts.push(local)
    offset += local.length
  }
  const list = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06', 'latin1')
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(list.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, list, end])
}

test('apk: it has to carry both files as they are in the repo', (t) => {
  const app = makeApp(t)
  app.put('LICENSE', 'The license of the app.\n')
  const notices = app.file('THIRD-PARTY-NOTICES.md')
  const both = { 'assets/public/LICENSE': 'The license of the app.\n', 'assets/public/THIRD-PARTY-NOTICES.md': notices }
  const check = (files) => {
    app.put('app.apk', files ? zip({ 'assets/public/index.html': '<html>', ...files }) : 'no zip file')
    const { status, stdout, stderr } = spawnSync(path.join(app.root, 'scripts/release/check-apk-licenses.sh'), [path.join(app.root, 'app.apk')], { encoding: 'utf8' })
    return { status, output: stdout + stderr }
  }
  green(check(both))
  for (const name of Object.keys(both)) {
    const { [name]: _, ...without } = both
    red(check(without), new RegExp(`${name} in app.apk is missing`))
    red(check({ ...both, [name]: '' }), new RegExp(`${name} in app.apk is empty`))
    red(check({ ...both, [name]: `${both[name]} ` }), new RegExp(`${name} in app.apk is not the repo's`))
  }
  red(check(null), /assets\/public\/LICENSE in app.apk is missing/)
})
