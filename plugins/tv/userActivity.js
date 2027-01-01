/**
 * Who has the focus right now, and has the user moved since?
 *
 * Everything in plugins/tv/* that moves focus from a timer (the refocus poll,
 * the fingerprint restore, the scroll-and-retry moves) takes a checkpoint when
 * it starts and asks these helpers before it acts, so a late timer never pulls
 * focus away from a user who has already moved on.
 */

import { tvContext } from './context.js'
import { isStepControl } from './selectors.js'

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

// Back as a key. The remote's own Back button arrives as an event of Capacitor instead (init.client.js).
export function isBackKey(event) {
  return event.key === 'Escape' || event.key === 'GoBack' || event.keyCode === 4
}

// Left/Right in a text field: the browser moves the caret. With the caret at the edge of
// the text it would move the focus instead, to anything clickable nearby, so there the
// key does nothing. Number and time fields don't report a caret (null).
export function leaveArrowToCaret(event, field) {
  const edge = event.key === 'ArrowLeft' ? 0 : field.value.length
  if (field.selectionStart === edge && field.selectionEnd === edge) event.preventDefault()
}

// Whether the repeats of a held Enter count: in a text field, and on a control that goes
// step by step. Only while focus is still where Enter went down: a control that the ring
// has moved to since was not pressed.
export function repeatsWhileHeld(el) {
  return !!el && el === tvContext.enterTarget && (isTextField(el) || isStepControl(el))
}

// A held key sends keydown again and again. Android's WebView does not mark these repeats:
// there event.repeat is always false. So a key that has not come up yet repeats as well.
export function noteKeyDown(event) {
  tvContext.isKeyRepeat = event.repeat || event.key === tvContext.downKey
  tvContext.downKey = event.key
}

// Also when the window loses the focus: then the key comes up somewhere else.
export function noteKeyUp(event) {
  if (event.type === 'blur' || event.key === tvContext.downKey) tvContext.downKey = null
}

export function noteKeyPress(event) {
  // A held Enter keeps repeating after the press that opened a page or a modal.
  // Those repeats are not the user moving on.
  if (event.key === 'Enter' && tvContext.isKeyRepeat) return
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
