#!/usr/bin/env node
// Names the parts by others that are inside the app, with their licenses, in THIRD-PARTY-NOTICES.md.
//   third-party-notices.mjs write              makes the file
//   third-party-notices.mjs check              fails when a part is missing, or its license changed
//   third-party-notices.mjs check --versions   fails for any other difference as well, such as a version
// The parts come from the web build (npm run generate), from Capacitor's list of plugins, from the
// Android build when it has run (LIST below), and from third-party-parts.json, which has what no list names.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const [command, option, ...more] = process.argv.slice(2)
if (!['write', 'check'].includes(command) || more.length || (option && (command !== 'check' || option !== '--versions'))) {
  console.error('usage: third-party-notices.mjs write | check [--versions]')
  process.exit(2)
}

process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const FILE = 'THIRD-PARTY-NOTICES.md'
const DATA = 'scripts/third-party-parts.json'
const LIST = 'android/app/build/third-party/release-parts.txt'
const read = (name) => fs.readFileSync(name, 'utf8').replace(/\r\n?/g, '\n')
const problems = []

/** What a license text says, without its layout */
const words = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

const isTitle = (line) => /^(mit|\(?(the )?(mit|isc|bsd)?[ -]*licen[cs]e\b.{0,20})$/i.test(line) ||/^this software is released under the mit license:$/i.test(line) || /^[=-]{3,}$/.test(line)

/** Takes the title and the copyright lines off the top of a license text */
function splitText(text) {
  const lines = text.trim().split('\n')
  const copyright = []
  while (lines.length) {
    const line = lines[0].replace(/^[\s#*>]+/, '').trim()
    if (/^(copyright\b|\(c\)|©)/i.test(line)) copyright.push(line)
    // More about the holder: "All rights reserved.", an address, or a list of names
    else if (copyright.length && /^(all rights reserved\.?|https?:\S+|- .{1,90})$/i.test(line)) copyright.push(line.replace(/^- /, ''))
    else if (line && !isTitle(line)) break
    lines.shift()
  }
  return { copyright, body: lines.join('\n').trimEnd() }
}

const data = JSON.parse(read(DATA))
const texts = new Map() // name of the text -> the text
for (const [name, text] of Object.entries(data.texts)) texts.set(name, typeof text === 'string' ? read(text).trim() : text.join('\n'))
const apache = texts.has('Apache-2.0') && words(texts.get('Apache-2.0').split('END OF TERMS AND CONDITIONS')[0])

/** The name of a package's license text. A text that is not there yet is added. */
function textFor(license, body) {
  const same = words(body)
  for (const [name, text] of texts) if (words(text) === same) return name
  let name = license
  for (let n = 2; texts.has(name); n++) name = `${license} (wording ${n})`
  texts.set(name, body)
  return name
}

function npmPart(folder, where) {
  if (!fs.existsSync(`${folder}/package.json`)) return void problems.push(`${folder} is in the app but not installed: run npm ci, then npm run generate`)
  const pack = JSON.parse(read(`${folder}/package.json`))
  const plain = (value) => (typeof value === 'object' && value ? value.type : value)
  const license = [pack.license ?? pack.licenses].flat().map(plain).filter(Boolean).join(' or ')
  const part = { name: pack.name, version: pack.version, where, license }

  const fix = data.npm.fixes[pack.name]
  if (fix) {
    if (fix.of !== license) problems.push(`${pack.name}: its license was ${fix.of} and is now ${license || 'not named'}. Look it up and correct ${DATA}`)
    return known({ ...part, license: fix.license ?? license, copyright: fix.copyright, text: fix.text, note: fix.note })
  }
  const file = fs.readdirSync(folder).sort().find((name) => /^(licen[cs]e|copying)(\.(md|txt|markdown))?$/i.test(name))
  if (!file || !license) return void problems.push(`${pack.name} ${pack.version} has no license ${file ? 'name' : 'text'}. Look it up and add it to "fixes" in ${DATA}`)

  const text = read(`${folder}/${file}`)
  const terms = words(text.split('END OF TERMS AND CONDITIONS')[0])
  const isApache = apache && terms.endsWith(apache)
  const split = isApache ? { copyright: text.split('\n').map((line) => line.trim()).filter((line) => /^copyright (?!\[|\{|(owner|license|statement|notice)\b)/i.test(line)) } : splitText(text)
  if (!isApache && !words(split.body)) return void problems.push(`${pack.name} ${pack.version} has no terms in its license file. Look them up and add it to "fixes" in ${DATA}`)
  const notice = fs.existsSync(`${folder}/NOTICE`) ? read(`${folder}/NOTICE`).trim().split(/\n{2,}/).map((paragraph) => paragraph.replace(/\s+/g, ' ')) : []
  const author = typeof pack.author === 'object' ? pack.author.name : pack.author
  const copyright = [...split.copyright, ...notice]
  if (!copyright.length) copyright.push(`No copyright line in the package.${author ? ` Author: ${author}` : ''}`)
  return { ...part, copyright, text: [isApache ? 'Apache-2.0' : textFor(license, split.body)] }
}

function webParts() {
  const list = 'node_modules/.cache/nuxt/third-party-packages.json'
  if (!fs.existsSync(list)) {
    console.error(`${list} is not there: run npm run generate first`)
    process.exit(1)
  }
  const plugins = [...read('android/capacitor.settings.gradle').matchAll(/new File\('\.\.\/(node_modules\/(?:@[^/']+\/)?[^/']+)/g)].map((match) => match[1])
  const inside = Object.fromEntries(Object.entries(data.npm.inside).map(([name, where]) => [`node_modules/${name}`, where]))
  const folders = new Set([...JSON.parse(read(list)), ...plugins, ...Object.keys(inside)])
  return [...folders].map((folder) => npmPart(folder, inside[folder])).filter(Boolean)
}

/** Every license text a part of the data file names has to be there. A part without any says "text": [] */
const known = (part) => {
  const text = [part.text ?? part.license].flat()
  for (const name of text) if (!texts.has(name)) problems.push(`${part.name}: there is no text "${name}" in ${DATA}`)
  return { ...part, text }
}

function nativeParts() {
  const built = fs.existsSync(LIST)
  if (built) {
    // A "bom" is only a list of versions.
    const list = new Map(read(LIST).split('\n').filter(Boolean).map((line) => line.split(':')).filter(([, name]) => !name.endsWith('-bom')).map(([group, name, version]) => [`${group}:${name}`, version]))
    const seen = new Set(data.native.flatMap(({ parts }) => Object.keys(parts)))
    for (const name of list.keys()) if (!seen.has(name)) problems.push(`${name} is new in the Android app. Look its license up and add it to "native" in ${DATA}`)
    for (const group of data.native) group.parts = Object.fromEntries(Object.keys(group.parts).filter((name) => list.has(name)).map((name) => [name, list.get(name)]))
    data.native = data.native.filter(({ parts }) => Object.keys(parts).length)
  } else {
    console.log(`note: ${LIST} is not there, so the Android libraries are those in ${DATA}`)
  }
  return data.native.flatMap(({ parts, ...rest }) => Object.entries(parts).map(([name, version]) => known({ ...rest, name, version })))
}

function render(sections) {
  const out = [
    '# Third-party notices',
    '',
    'This app is under the GNU General Public License, version 3, see the file LICENSE. It is a fork of [audiobookshelf-app](https://github.com/advplyr/audiobookshelf-app) by advplyr and its contributors. It contains the parts by others named here, each under its own license. Every license text is there once, after the parts.',
    '',
    'Made by `scripts/third-party-notices.mjs`. Do not change it by hand.'
  ]
  for (const [title, parts] of sections) {
    out.push('', `## ${title}`, '')
    for (const part of parts.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1))) {
      out.push(`- \`${part.name}\`${part.version ? ` ${part.version}` : ''}${part.where ? `, ${part.where}` : ''}`)
      out.push(`  - License: ${part.license}${part.text.length ? `; text: ${part.text.join(' + ')}` : ''}`)
      for (const line of part.copyright) out.push(`  - ${line}`)
      if (part.note) out.push(`  - ${part.note}`)
      if (part.source) out.push(`  - Source: ${part.source}`)
      if (part.terms) out.push(`  - Terms: ${part.terms}`)
    }
  }
  const used = new Set(sections.flatMap(([, parts]) => parts.flatMap(({ text }) => text)))
  out.push('', '## License texts')
  for (const [name, text] of texts) if (used.has(name)) out.push('', `### ${name}`, '', '````text', text, '````')
  return out.join('\n') + '\n'
}

/** The parts and texts that the file names */
function parse(file) {
  const [list, ...rest] = file.split('\n## License texts\n')
  const parts = new Map()
  for (const [, name, version, license, text] of list.matchAll(/^- `([^`]+)`(?: ([^\s,]+))?.*\n {2}- License: (.*?)(?:; text: (.*))?$/gm)) {
    parts.set(name, [...(parts.get(name) ?? []), { version, license, text: text?.split(' + ') ?? [] }])
  }
  const found = new Map([...rest.join('').matchAll(/^### (.*)\n\n````text\n([\s\S]*?)\n````$/gm)].map(([, name, text]) => [name, words(text)]))
  return { parts, texts: found }
}

const sections = [
  ['Web app, from npm', webParts()],
  ['Android libraries', nativeParts()],
  ['Copied files, fonts, drawings, and parts inside the parts above', data.other.map(known)]
]
const wanted = render(sections)

if (command === 'write') {
  if (!problems.length) {
    fs.writeFileSync('THIRD-PARTY-NOTICES.md', wanted)
    fs.writeFileSync('scripts/third-party-parts.json', JSON.stringify(data, null, 2) + '\n')
  }
} else if (!fs.existsSync(FILE)) {
  problems.push(`${FILE} is not there`)
} else {
  const file = read(FILE)
  const named = parse(file)
  const all = sections.flatMap(([, parts]) => parts)
  for (const part of all) {
    const candidates = named.parts.get(part.name)
    if (!candidates) {
      problems.push(`${part.name} is in the app but not in ${FILE}`)
      continue
    }
    const licensed = candidates.filter(({ license }) => license === part.license)
    if (!licensed.length) problems.push(`${part.name}: the license is ${part.license}, and ${FILE} says ${candidates.map(({ license }) => license).join(', ')}`)
    else if (!licensed.some(({ text }) => text.map((name) => named.texts.get(name)).join() === part.text.map((name) => words(texts.get(name))).join())) problems.push(`${part.name}: the license text is not the one in ${FILE}`)
    if (option && !candidates.some(({ version }) => version === part.version)) problems.push(`${part.name}: the version is ${part.version}, and ${FILE} says ${candidates.map(({ version }) => version).join(', ')}`)
  }
  if (option) {
    const names = new Set(all.map(({ name }) => name))
    for (const name of named.parts.keys()) if (!names.has(name)) problems.push(`${name} is in ${FILE} but no longer in the app`)
    if (!problems.length && file !== wanted) problems.push(`${FILE} is not what "write" makes`)
  }
}

if (problems.length) {
  for (const problem of problems) console.error(`ERROR: ${problem}`)
  console.error(command === 'write' ? 'Nothing was written.' : `Then run "node scripts/third-party-notices.mjs write" and commit ${FILE} and ${DATA}.`)
  process.exit(1)
}
console.log(`OK: ${sections.map(([title, parts]) => `${parts.length} ${title}`).join('; ')}`)
