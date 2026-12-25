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

// The names and numbers a device has for itself, as URL writes them
const THIS_DEVICE = /^((.+\.)?localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1?\]|\[::ffff:7f[\da-f]{2}:[\da-f]{1,4}\])$/

const TIME = /\b\d{1,2}:\d{1,2}(?::\d{1,2})?\b/g
const TIME_LINK = /^#.*?\b(\d{1,2}:\d{1,2}(?::\d{1,2})?)$/s

const withoutFinalDot = (host) => host.replace(/\.+$/, '')

/**
 * Whether a link leads out of the app: to a web page or a mail address. A link into the app itself does not.
 *
 * @param {string} href
 * @param {string} [base] the address of the page the link is on
 * @returns {boolean}
 */
export function isOutsideLink(href, base = document.baseURI) {
  try {
    // Read as the page itself reads it: "http:/page" and "//host/page" depend on where they are
    const url = new URL(href, base)
    const host = withoutFinalDot(url.hostname)
    return ALLOWED_PROTOCOLS.includes(url.protocol) && !(host && host === withoutFinalDot(location.hostname)) && !THIS_DEVICE.test(host)
  } catch (error) {
    return false
  }
}

function toSeconds(time) {
  return time.split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0)
}

// Without a known length every time counts
const isWithin = (seconds, { duration }) => !duration || seconds < duration

function createTimeMark(timeMarks, seconds) {
  const mark = document.createElement('span')
  mark.className = timeMarks.className
  if (seconds !== null) mark.setAttribute('data-time', seconds)
  return mark
}

function copyText(text, target, timeMarks) {
  let copied = 0
  for (const match of timeMarks ? text.matchAll(TIME) : []) {
    const seconds = toSeconds(match[0])
    if (!isWithin(seconds, timeMarks)) continue
    const mark = createTimeMark(timeMarks, seconds)
    mark.append(match[0])
    target.append(text.slice(copied, match.index), mark)
    copied = match.index + match[0].length
  }
  target.append(text.slice(copied))
}

// A link to a time plays from the time in its text, or from the one in its address if the text has none
function copyTimeLink(link, timeMarks) {
  const linkTime = link.getAttribute('href')?.match(TIME_LINK)?.[1]
  if (!linkTime) return null
  const seconds = toSeconds(link.textContent.match(TIME)?.[0] || linkTime)
  return isWithin(seconds, timeMarks) ? createTimeMark(timeMarks, seconds) : null
}

// A new element with the allowed attributes, or null if the tag is not allowed
function copyElement(element, timeMarks) {
  const tag = element.localName
  if (tag === 'span' && timeMarks && element.className === timeMarks.className) {
    const time = element.getAttribute('data-time')
    return createTimeMark(timeMarks, /^\d+$/.test(time) && isWithin(Number(time), timeMarks) ? Number(time) : null)
  }
  if (!ALLOWED_TAGS.includes(tag)) return null

  const timeLink = tag === 'a' && timeMarks && copyTimeLink(element, timeMarks)
  if (timeLink) return timeLink

  const copy = document.createElement(tag)
  if (tag === 'a') {
    for (const { name, value } of Array.from(element.attributes)) {
      if (ALLOWED_LINK_ATTRIBUTES.includes(name) && (name !== 'href' || isOutsideLink(value))) copy.setAttribute(name, value)
    }
  }
  return copy
}

// Copies what is below the walker's current node into target. Only the walker is used to get around
// in the parsed text: a form's own properties can be hidden by the names of its fields.
function copyChildren(walker, target, timeMarks) {
  if (!walker.firstChild()) return
  do {
    const node = walker.currentNode
    if (node.nodeType === Node.TEXT_NODE) {
      copyText(node.data, target, timeMarks)
    } else if (node.nodeType !== Node.COMMENT_NODE && !REMOVED_WITH_CONTENT.includes(node.localName)) {
      const copy = copyElement(node, timeMarks)
      if (copy) target.appendChild(copy)
      copyChildren(walker, copy || target, timeMarks)
    }
  } while (walker.nextSibling())
  walker.parentNode()
}

/**
 * @param {string} html
 * @param {{ timeMarks?: { className: string, duration?: number } }} [options] timeMarks: put each time in the text,
 *   and each link to a time, into a span with this class and its seconds in data-time. Times at or beyond the
 *   duration stay plain text.
 * @returns {string} HTML to show with v-html. Do not change it afterwards.
 */
export function cleanHtml(html, { timeMarks } = {}) {
  if (typeof html !== 'string' || !html) return ''

  // Nothing in this document runs or loads
  const parsed = new DOMParser().parseFromString('', 'text/html').body
  parsed.innerHTML = html

  const result = document.createElement('div')
  copyChildren(document.createTreeWalker(parsed), result, timeMarks)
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
