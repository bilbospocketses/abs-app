import test from 'node:test'
import assert from 'node:assert/strict'
import { orderComicPages } from '../../utils/comicPages.js'

const rows = {
  'chapters in the names': ['ch1_01.jpg', 'ch1_02.jpg', 'ch2_01.jpg', 'ch2_02.jpg', 'ch10_01.jpg'],
  'chapters in folders': ['Book/Chapter 1/01.jpg', 'Book/Chapter 1/02.jpg', 'Book/Chapter 2/01.jpg', 'Book/Chapter 10/01.jpg'],
  'page 2 before page 10': ['page1.png', 'page2.png', 'page10.png', 'page11.png'],
  'a year in the title': ['Title 2020 001.jpg', 'Title 2020 002.jpg', 'Title 2020 003.jpg', 'Title 2020 010.jpg'],
  'a number after the page number': ['p001 v2.jpg', 'p002 v1.jpg', 'p003 v2.jpg'],
  'names without a number, last': ['01.jpg', '02.jpg', 'back.jpg', 'cover.jpg'],
  'a mix of folders, types and case': ['A/Page 1.JPG', 'A/page 2.webp', 'B/1.jpeg', 'B/2.png', 'A/extra.jpg'],
  'one name is the start of the other': ['page1.jpg', 'page1-2.jpg', 'page2.jpg'],
  'names that differ in leading zeros only': ['01.jpg', '1.jpg', '02.jpg', '2.jpg']
}

for (const [name, expected] of Object.entries(rows)) {
  test(`comic pages: ${name}`, () => {
    // Every order in which the archive can list them must give the same pages
    for (let shift = 0; shift < expected.length; shift++) {
      const turned = [...expected.slice(shift), ...expected.slice(0, shift)]
      assert.deepEqual(orderComicPages(turned), expected)
      assert.deepEqual(orderComicPages(turned.reverse()), expected)
    }
  })
}

test('comic pages: only images', () => {
  assert.deepEqual(orderComicPages(['ComicInfo.xml', '2.jpg', 'notes1.txt', '1.jpg', '.jpg', 'folder.1/readme']), ['1.jpg', '2.jpg'])
  assert.deepEqual(orderComicPages([]), [])
})
