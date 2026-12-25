/**
 * Cleans text from the server before it is shown as HTML.
 *
 * The lists are the server's own (server/utils/htmlSanitizer.js, lines 14 to 22, in audiobookshelf 3.0.1),
 * so text that came through an official server looks the same as before.
 */
const ALLOWED_TAGS = ['p', 'ol', 'ul', 'li', 'a', 'strong', 'em', 'del', 'br', 'b', 'i']
const ALLOWED_LINK_ATTRIBUTES = ['href', 'name', 'target']
const ALLOWED_PROTOCOLS = ['http:', 'https:', 'mailto:']
// These go with their content. Any other tag that is not allowed is removed, and its text stays.
const REMOVED_WITH_CONTENT = ['script', 'style', 'template', 'title', 'textarea', 'option', 'iframe', 'noscript', 'noembed', 'noframes', 'object', 'svg', 'math', 'audio', 'video']

function isAllowedLink(href) {
  try {
    return ALLOWED_PROTOCOLS.includes(new URL(href).protocol)
  } catch (error) {
    return false
  }
}

// A new element with the allowed attributes, or null if the tag is not allowed
function copyElement(element, spanClass) {
  const tag = element.localName
  if (tag === 'span' && spanClass && element.className === spanClass) {
    const span = document.createElement('span')
    span.className = spanClass
    const time = parseInt(element.getAttribute('data-time'))
    if (!isNaN(time)) span.setAttribute('data-time', time)
    return span
  }
  if (!ALLOWED_TAGS.includes(tag)) return null

  const copy = document.createElement(tag)
  if (tag === 'a') {
    for (const { name, value } of Array.from(element.attributes)) {
      if (ALLOWED_LINK_ATTRIBUTES.includes(name) && (name !== 'href' || isAllowedLink(value))) copy.setAttribute(name, value)
    }
  }
  return copy
}

// Copies what is below the walker's current node into target. Only the walker is used to get around
// in the parsed text: a form's own properties can be hidden by the names of its fields.
function copyChildren(walker, target, spanClass) {
  if (!walker.firstChild()) return
  do {
    const node = walker.currentNode
    if (node.nodeType === Node.TEXT_NODE) {
      target.appendChild(document.createTextNode(node.data))
    } else if (node.nodeType !== Node.COMMENT_NODE && !REMOVED_WITH_CONTENT.includes(node.localName)) {
      const copy = copyElement(node, spanClass)
      if (copy) target.appendChild(copy)
      copyChildren(walker, copy || target, spanClass)
    }
  } while (walker.nextSibling())
  walker.parentNode()
}

/**
 * @param {string} html
 * @param {{ spanClass?: string }} [options] spanClass: also keep spans with exactly this class, and their data-time
 * @returns {string} HTML to show with v-html. Do not change it afterwards.
 */
export function cleanHtml(html, { spanClass } = {}) {
  if (typeof html !== 'string' || !html) return ''

  // Nothing in this document runs or loads
  const parsed = new DOMParser().parseFromString('', 'text/html').body
  parsed.innerHTML = html

  const result = document.createElement('div')
  copyChildren(document.createTreeWalker(parsed), result, spanClass)
  return result.innerHTML
}

/**
 * @param {string} text
 * @returns {string} the text itself, to be put into HTML
 */
export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
