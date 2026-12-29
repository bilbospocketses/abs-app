// Writes a small EPUB of our own, so no real book is needed: two chapters of numbered paragraphs, long enough to fill
// several pages of a TV screen.
const PER_CHAPTER = 40
const CHAPTERS = 2

const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1
  return n >>> 0
})
const crc32 = (data) => (data.reduce((crc, byte) => crcTable[(crc ^ byte) & 255] ^ (crc >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0

// A zip with every file stored as it is. An EPUB must start with an uncompressed "mimetype" file.
function zip(files) {
  const parts = []
  const directory = []
  let offset = 0
  for (const [name, text] of files) {
    const data = Buffer.from(text)
    const fields = Buffer.alloc(26) // what the local header and the directory entry share
    fields.writeUInt16LE(20, 0) // version needed: 2.0
    fields.writeUInt16LE(0x21, 8) // date: 1980-01-01
    fields.writeUInt32LE(crc32(data), 10)
    fields.writeUInt32LE(data.length, 14)
    fields.writeUInt32LE(data.length, 18)
    fields.writeUInt16LE(name.length, 22)
    const local = Buffer.concat([Buffer.from('PK\x03\x04'), fields, Buffer.from(name), data])
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(offset, 10)
    directory.push(Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), fields, tail, Buffer.from(name))
    parts.push(local)
    offset += local.length
  }
  const entries = Buffer.concat(directory)
  const end = Buffer.alloc(18)
  end.writeUInt16LE(files.length, 4)
  end.writeUInt16LE(files.length, 6)
  end.writeUInt32LE(entries.length, 8)
  end.writeUInt32LE(offset, 12)
  return Buffer.concat([...parts, entries, Buffer.from('PK\x05\x06'), end])
}

const xhtml = (title, body, head = '') => `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${title}</title>${head}</head><body>${body}</body></html>`

// opening: more XHTML at the start of the first chapter. script: JavaScript in its head.
export function makeEpub({ opening = '', script = '' } = {}) {
  const chapters = Array.from({ length: CHAPTERS }, (_, c) => {
    const paragraphs = Array.from({ length: PER_CHAPTER }, (_, i) => `<p>Paragraph ${c * PER_CHAPTER + i + 1} of a book that exists only to be tested. Nothing happens in it, slowly, from one page to the next.</p>`)
    return [`OEBPS/chapter${c + 1}.xhtml`, xhtml(`Chapter ${c + 1}`, `<h1>Chapter ${c + 1}</h1>${c ? '' : opening}${paragraphs.join('\n')}`, script && !c ? `<script>${script}</script>` : '')]
  })
  const numbers = chapters.map((_, c) => c + 1)
  const file = zip([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
    [
      'OEBPS/content.opf',
      `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">abs-app-test-book</dc:identifier><dc:title>Test Book</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${numbers.map((n) => `<item id="c${n}" href="chapter${n}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>
<spine>${numbers.map((n) => `<itemref idref="c${n}"/>`).join('')}</spine>
</package>`
    ],
    ['OEBPS/nav.xhtml', xhtml('Contents', `<nav epub:type="toc"><ol>${numbers.map((n) => `<li><a href="chapter${n}.xhtml">Chapter ${n}</a></li>`).join('')}</ol></nav>`)],
    ...chapters
  ])
  return { file, paragraphs: CHAPTERS * PER_CHAPTER }
}

// The numbers of the paragraphs a reader can see now, in order
export async function paragraphsOnScreen(page) {
  const seen = []
  for (const frame of page.frames().filter((f) => f !== page.mainFrame())) {
    const outer = await (await frame.frameElement()).boundingBox()
    if (!outer) continue
    const inner = await frame.evaluate(() => [...document.querySelectorAll('p')].flatMap((p) => [...p.getClientRects()].map((r) => ({ text: p.textContent, x: r.x + r.width / 2, y: r.y + r.height / 2 }))))
    const { width, height } = page.viewportSize()
    for (const p of inner) if (outer.x + p.x > 0 && outer.x + p.x < width && outer.y + p.y > 0 && outer.y + p.y < height) seen.push(p.text)
  }
  return [...new Set(seen.map((text) => Number(text.match(/^Paragraph (\d+)\b/)?.[1])))].sort((a, b) => a - b)
}
