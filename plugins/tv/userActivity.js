/**
 * Who has the focus right now, and has the user moved since?
 *
 * Everything in plugins/tv/* that moves focus from a timer (the refocus poll,
 * the fingerprint restore, the scroll-and-retry moves) takes a checkpoint when
 * it starts and asks these helpers before it acts, so a late timer never pulls
 * focus away from a user who has already moved on.
 */

import { tvContext } from './context.js'

// Input types that are not text: no caret, nothing to type.
const nonTextInputTypes = ['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']

export function isFocusLost() {
  return !document.activeElement || document.activeElement === document.body
}

// An editable text field. Enter submits its form or opens the keyboard, and
// Left/Right move the caret, so the engine must leave those keys alone.
export function isTextField(el) {
  if (!el || el.readOnly || el.disabled) return false
  if (el.tagName === 'TEXTAREA') return true
  return el.tagName === 'INPUT' && !nonTextInputTypes.includes(el.type)
}

export function isCheckbox(el) {
  return el?.tagName === 'INPUT' && el.type === 'checkbox'
}

// Left/Right belong to the element itself: a text caret or a slider.
export function usesHorizontalKeys(el) {
  return isTextField(el) || (el?.tagName === 'INPUT' && el.type === 'range')
}

// Whether the repeats of a held Enter count: in a text field, and on a control
// marked with data-tv-repeat (plus and minus, jumping in the player). Only while
// focus is still where Enter went down: a control that the ring has moved to since
// was not pressed.
export function repeatsWhileHeld(el) {
  return !!el && el === tvContext.enterTarget && (isTextField(el) || el.hasAttribute('data-tv-repeat'))
}

export function noteKeyPress(event) {
  // A held Enter keeps repeating after the press that opened a page or a modal.
  // Those repeats are not the user moving on.
  if (event.key === 'Enter' && event.repeat) return
  tvContext.keyPressCount++
  if (event.key === 'Enter') {
    tvContext.arrowsSinceAction = 0
    tvContext.enterTarget = document.activeElement
  } else if (event.key?.startsWith('Arrow')) {
    tvContext.arrowsSinceAction++
  }
}

export function takeCheckpoint() {
  return { keyPressCount: tvContext.keyPressCount, navigationCount: tvContext.navigationCount }
}

export function hasNavigatedSince(checkpoint) {
  return checkpoint.navigationCount !== tvContext.navigationCount
}

export function hasPressedKeySince(checkpoint) {
  return checkpoint.keyPressCount !== tvContext.keyPressCount
}

// The user walked somewhere after the action (Enter, or opening the page) that
// made the content load, and is on a real element.
export function hasUserMovedSinceAction() {
  return tvContext.arrowsSinceAction > 0 && !isFocusLost()
}

// The user pressed a key and is on a real element. A key press while nothing
// has focus (an impatient Down on a page that is still loading) does not count:
// there is nothing to take away, and placing focus is what the user needs.
export function hasUserMovedSince(checkpoint) {
  return hasPressedKeySince(checkpoint) && !isFocusLost()
}

// For everything that places focus after a delay, while something opens or closes:
// runs action, unless the user has moved on to another page or element by then.
export function runUnlessUserMoves(action, delay) {
  const checkpoint = takeCheckpoint()
  setTimeout(() => {
    if (!hasNavigatedSince(checkpoint) && !hasUserMovedSince(checkpoint)) action()
  }, delay)
}
