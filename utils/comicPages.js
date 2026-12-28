const IMAGE_EXTENSIONS = ['.jpeg', '.jpg', '.png', '.webp']

// Numbers are compared as numbers ("page 2" before "page 10"), letters without regard to case
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

function splitPath(path) {
  const folders = path.split('/')
  const filename = folders.pop()
  const dot = filename.lastIndexOf('.')
  return {
    path,
    folders,
    name: dot > 0 ? filename.slice(0, dot) : filename,
    extension: dot > 0 ? filename.slice(dot).toLowerCase() : ''
  }
}

function comparePages(a, b) {
  const partsA = [...a.folders, a.name]
  const partsB = [...b.folders, b.name]
  for (let i = 0; i < Math.min(partsA.length, partsB.length); i++) {
    const result = collator.compare(partsA[i], partsB[i])
    if (result) return result
  }
  if (partsA.length !== partsB.length) return partsA.length - partsB.length
  // Names that differ only in case or leading zeros still need one fixed order
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
}

/**
 * The image files of a comic book in reading order: by folder, then by name. Images without a
 * number in their name come last.
 *
 * @param {string[]} paths all files of the archive
 * @returns {string[]}
 */
export function orderComicPages(paths) {
  const images = paths.map(splitPath).filter((file) => IMAGE_EXTENSIONS.includes(file.extension))
  const numbered = images.filter((file) => /\d/.test(file.name)).sort(comparePages)
  const others = images.filter((file) => !/\d/.test(file.name)).sort(comparePages)
  return [...numbered, ...others].map((file) => file.path)
}
