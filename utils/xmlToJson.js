/**
 * The tags of a small XML text as an object, such as the info file of a comic book.
 * Attributes are left out, and so is a tag whose text runs over several lines.
 *
 * @param {string} xml
 * @returns {Object}
 */
export function xmlToJson(xml) {
  const json = {}
  // No repeat inside a repeat for the blanks: that made the search endless when a tag held many of them
  for (const res of xml.matchAll(/(?:<(\w*)(?:\s[^>]*)?>)((?:(?!<\1).)*)(?:<\/\1>)|<(\w*)\s*\/>/gm)) {
    const key = res[1] || res[3]
    const value = res[2] && xmlToJson(res[2])
    json[key] = (value && Object.keys(value).length ? value : res[2]) || null
  }
  return json
}
