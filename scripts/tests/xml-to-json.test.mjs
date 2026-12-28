import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { xmlToJson } from '../../utils/xmlToJson.js'

const ROOT = '<ComicInfo xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'

const rows = {
  'an ordinary info file': [`<?xml version="1.0"?>\n${ROOT}\n  <Title>One</Title>\n  <Series>Two words</Series>\n  <Year>2020</Year>\n</ComicInfo>\n`, { Title: 'One', Series: 'Two words', Year: '2020' }],
  'all on one line': [`${ROOT}<Title>One</Title><Year>2020</Year></ComicInfo>`, { ComicInfo: { Title: 'One', Year: '2020' } }],
  'a tag with attributes': ['<Title lang="en" id="1">One</Title>', { Title: 'One' }],
  'a tag with many blanks': ['<Title    lang="en"\t \n  id="1"  >One</Title>\n<Year   >2020</Year>', { Title: 'One', Year: '2020' }],
  'a line break or a tab right after the name of a tag': ['<Title\n  lang="en">One</Title>\n<Year\t/>', { Title: 'One', Year: null }],
  'the same tag twice on one line: the last one counts': ['<Page>1</Page><Page>2</Page>', { Page: '2' }],
  'an empty tag': ['<Title></Title>', { Title: null }],
  'closed in itself': ['<Title/>\n<Year />\n<Month   />', { Title: null, Year: null, Month: null }],
  'closed in itself, with attributes: left out': ['<Page Image="0" Type="FrontCover" />', {}],
  'text over several lines: left out': ['<Summary>First\nsecond</Summary>\n<Year>2020</Year>', { Year: '2020' }],
  'no tag at all': ['only text', {}],
  'an empty file': ['', {}]
}

for (const [name, [xml, expected]] of Object.entries(rows)) {
  test(`xml to json: ${name}`, () => assert.deepEqual(xmlToJson(xml), expected))
}

// On each of these the app stood still, also on the correct one: two more blanks took four times as long.
const blanks = ' '.repeat(200)
const manyBlanks = {
  'a tag that is never closed': `<ComicInfo${blanks}a="1"`,
  'a tag whose text runs over several lines': `<ComicInfo${blanks}a="1">\n  <Summary>First\nsecond</Summary>\n</ComicInfo>`,
  'a tag without its end tag': `<Title${blanks}>One`,
  'a sign after the blanks that does not belong there': `<Title${blanks}?`,
  'line breaks and tabs instead of blanks': `<Title${'\n\t'.repeat(100)}`
}

// Only ends a test that hangs: the search itself gives no sign of progress
function readOrHang(xml) {
  try {
    return runInNewContext('Object.keys(xmlToJson(xml)).length', { xmlToJson, xml }, { timeout: 120000 })
  } catch (error) {
    if (error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') assert.fail('HUNG: xmlToJson was still searching this text after 120 seconds')
    throw error
  }
}

for (const [name, xml] of Object.entries(manyBlanks)) {
  test(`xml to json does not hang on many blanks: ${name}`, () => assert.equal(readOrHang(xml), 0))
}
