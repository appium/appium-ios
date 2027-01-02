import {Device, findAncestorForm} from './device.js';
import {
  getClientRect,
  getEffectiveStyle,
  getOverflowState,
  getParentElement,
  isContentEditable,
  isEditable,
  isElement,
  isInteractable,
  isShown,
  OverflowState,
  setElementValue,
} from './dom.js';
import {BotError, ErrorCode} from './error.js';
import {fire, EventType} from './events.js';
import {Keyboard, Keys as KeyboardKeys, MODIFIERS as KEYBOARD_MODIFIERS, keyFromChar, type Key} from './keyboard.js';
import {Mouse} from './mouse.js';
import {Box, Coordinate, Size} from './types.js';

/**
 * Clears the given `element` if it is an editable text field.
 * @throws If the element is not an editable text field.
 */
export function clear(element: Element): void {
  checkInteractable(element);
  if (!isEditable(element)) {
    throw new BotError(ErrorCode.INVALID_ELEMENT_STATE, 'Element must be user-editable in order to clear it.');
  }

  const el = element as HTMLInputElement;
  if (el.value) {
    legacyFocusOnElement(element);
    setElementValue(element, '');
    // A real user clearing a field (e.g. select-all + delete) fires 'input' as the value changes,
    // then 'change' once the field loses focus. Frameworks bound to 'input' for live updates (most
    // of them — React is unusual in also treating 'change' as an input-changed signal) never see
    // the clear without it. Deliberately no 'textInput': per the UI Events spec it's fired only for
    // insertion, not deletion — same reasoning updateOnBackspaceOrDelete() in keyboard.ts follows.
    fire(element, EventType.INPUT, {inputType: 'deleteContentBackward', data: null});
    fire(element, EventType.CHANGE);
    const body = document.body;
    if (body) {
      legacyFocusOnElement(body);
    } else {
      throw new BotError(ErrorCode.UNKNOWN_ERROR, 'Cannot unfocus element after clearing.');
    }
  } else if (isElement(element, 'INPUT') && element.getAttribute('type')?.toLowerCase() === 'number') {
    // Number input fields with invalid input report their value as an empty string with no way to
    // tell whether there is a current value.
    legacyFocusOnElement(element);
    setElementValue(element, '');
  } else if (isContentEditable(element)) {
    legacyFocusOnElement(element);
    // not `textContent`, as e.g. an image is content without any text
    const hadContent = element.hasChildNodes();
    element.textContent = '';
    if (hadContent) {
      fire(element, EventType.INPUT, {inputType: 'deleteContentBackward', data: null});
    }
    const body = document.body;
    if (body) {
      legacyFocusOnElement(body);
    } else {
      throw new BotError(ErrorCode.UNKNOWN_ERROR, 'Cannot unfocus element after clearing.');
    }
    // contentEditable does not generate an onchange event.
  }
}

/** Focuses on the given element if it is not already the active element. */
export function focusOnElement(element: Element): void {
  checkInteractable(element);
  legacyFocusOnElement(element);
}

/**
 * Types keys on the given `element` with a virtual keyboard.
 *
 * Callers can pass a string, a single Key, or an array of strings/Keys. If a modifier key is
 * provided, it is pressed but not released until it is either listed again or the function ends.
 */
export function type(element: Element, values: string | Key | Array<string | Key>): void {
  // If the element already has focus, typing is always allowed to proceed. Otherwise, require the
  // element be in an "interactable" state — e.g. an element hidden by overflow can be typed on, so
  // long as the user first tabs to it or the app calls focus() on it first.
  if (element !== document.activeElement) {
    checkInteractable(element);
    scrollIntoView(element);
  }

  const kb = new Keyboard();
  kb.moveCursor(element);

  function typeValue(value: string | Key): void {
    if (typeof value === 'string') {
      // by code point, to keep surrogate pairs together
      for (const ch of value) {
        const keyShiftPair = keyFromChar(ch);
        const shiftIsPressed = kb.isPressed(KeyboardKeys.SHIFT);
        if (keyShiftPair.shift && !shiftIsPressed) {
          kb.pressKey(KeyboardKeys.SHIFT);
        }
        kb.pressKey(keyShiftPair.key);
        kb.releaseKey(keyShiftPair.key);
        if (keyShiftPair.shift && !shiftIsPressed) {
          kb.releaseKey(KeyboardKeys.SHIFT);
        }
      }
    } else if (KEYBOARD_MODIFIERS.includes(value)) {
      if (kb.isPressed(value)) {
        kb.releaseKey(value);
      } else {
        kb.pressKey(value);
      }
    } else {
      kb.pressKey(value);
      kb.releaseKey(value);
    }
  }

  // One cannot "type" in a date field on mobile Safari; this package only ever targets mobile
  // Safari, so (unlike the vendored source) there's no need to also rule out desktop Safari.
  if ((element as HTMLInputElement).type === 'date') {
    const val = Array.isArray(values) ? values.join('') : values;
    const datePattern = /\d{4}-\d{2}-\d{2}/;
    const match = typeof val === 'string' ? val.match(datePattern) : null;
    if (match) {
      // These events fire on iOS first.
      fire(element, EventType.TOUCHSTART);
      fire(element, EventType.TOUCHEND);
      fire(element, EventType.FOCUS);
      setElementValue(element, match[0]);
      fire(element, EventType.INPUT);
      fire(element, EventType.CHANGE);
      fire(element, EventType.BLUR);
      return;
    }
  }

  // A `number` input resets its value to '' on an intermediate assignment that isn't yet a valid
  // number (e.g. '0.'), losing characters typed via the per-character loop below
  // (appium/appium#18765). Assign the whole string at once instead, but only when it contains a
  // sign/decimal/exponent char that could hit that intermediate-invalid state — a plain run of
  // digits is always valid, so it stays on the per-character loop, which some number-input
  // widgets need for their own per-keystroke handling (appium/appium#16697).
  if ((element as HTMLInputElement).type === 'number') {
    const val = Array.isArray(values) ? values.join('') : values;
    if (typeof val === 'string' && val.length > 0 && /^[-+.\deE]*$/.test(val) && /[-+.eE]/.test(val)) {
      setElementValue(element, (element as HTMLInputElement).value + val);
      fire(element, EventType.TEXTINPUT);
      fire(element, EventType.INPUT, {inputType: 'insertText', data: val});
      return;
    }
  }

  if (Array.isArray(values)) {
    values.forEach(typeValue);
  } else {
    typeValue(values);
  }

  for (const key of KEYBOARD_MODIFIERS) {
    if (kb.isPressed(key)) {
      kb.releaseKey(key);
    }
  }
}

/**
 * Submits the form containing the given `element`. Submits the form, but does not simulate user
 * input (a click or key press).
 * @deprecated Click on a submit button or type ENTER in a text box instead.
 */
export function submit(element: Element): void {
  const form = findAncestorForm(element);
  if (!form) {
    throw new BotError(ErrorCode.NO_SUCH_ELEMENT, 'Element was not in a form, so could not submit.');
  }
  legacySubmitForm(element, form);
}

/** Clicks on the given `element` with a virtual mouse. */
export function click(element: Element): void {
  const coords = prepareToInteractWith(element);
  const mouse = new Mouse();
  mouse.move(element, coords);
  mouse.click();
}

/**
 * Scrolls the given `element` into the current viewport, aiming to do the minimum scrolling
 * necessary but preferring too much scrolling to too little.
 * @return Whether the element is in view after scrolling.
 */
export function scrollIntoView(element: Element): boolean {
  const overflow = getOverflowState(element);
  if (overflow !== OverflowState.SCROLL) {
    return overflow === OverflowState.NONE;
  }

  // Some elements (e.g. under an SVG element) may not have a scrollIntoView function.
  if (element.scrollIntoView) {
    element.scrollIntoView();
    if (getOverflowState(element) === OverflowState.NONE) {
      return true;
    }
  }

  // There may have been no scrollIntoView function, or the element may still not be in view,
  // so scroll "manually".
  const clientRegion = getClientRect(element).toBox();
  for (let container = getParentElement(element); container; container = getParentElement(container)) {
    scrollClientRegionIntoContainerView(clientRegion, container);
  }
  return getOverflowState(element) === OverflowState.NONE;
}

function scrollClientRegionIntoContainerView(region: Box, container: Element): void {
  const containerRect = getClientRect(container);
  const containerBorder = getBorderBox(container);

  // Relative position of the region to the container's content box.
  const relX = region.left - containerRect.left - containerBorder.left;
  const relY = region.top - containerRect.top - containerBorder.top;

  // How much the region can move in the container. Use the container's clientWidth/Height, not
  // containerRect, to account for the scrollbar.
  const spaceX = container.clientWidth + region.left - region.right;
  const spaceY = container.clientHeight + region.top - region.bottom;

  // Scroll the element into view of the container.
  container.scrollLeft += Math.min(relX, Math.max(relX - spaceX, 0));
  container.scrollTop += Math.min(relY, Math.max(relY - spaceY, 0));
}

function getBorderBox(element: Element): Box {
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  const left = parseFloat(style?.borderLeftWidth || '0');
  const right = parseFloat(style?.borderRightWidth || '0');
  const top = parseFloat(style?.borderTopWidth || '0');
  const bottom = parseFloat(style?.borderBottomWidth || '0');
  return new Box(top, right, bottom, left);
}

function checkShown(element: Element): void {
  if (!isShown(element, /* ignoreOpacity */ true)) {
    throw new BotError(ErrorCode.ELEMENT_NOT_VISIBLE, 'Element is not currently visible and may not be manipulated');
  }
}

function checkInteractable(element: Element): void {
  if (!isInteractable(element)) {
    throw new BotError(
      ErrorCode.INVALID_ELEMENT_STATE,
      'Element is not currently interactable and may not be manipulated',
    );
  }
}

// A Device used only to reach Device's public focus/submit/find-ancestor-form behavior. A
// singleton, matching the vendored source (which needed this to reach otherwise-protected members
// of a Closure class; no longer strictly necessary now that Device's methods are all public, but
// kept as a shared instance for parity).
let legacyDevice: Device | undefined;
function getLegacyDevice(): Device {
  if (!legacyDevice) {
    legacyDevice = new Device();
  }
  return legacyDevice;
}

function legacyFocusOnElement(element: Element): boolean {
  const instance = getLegacyDevice();
  instance.setElement(element);
  return instance.focusOnElement();
}

function legacySubmitForm(element: Element, form: Element): void {
  const instance = getLegacyDevice();
  instance.setElement(element);
  instance.submitForm(form);
}

/**
 * Prepares to interact with the given `element`: checks it is shown, scrolls it into view, and
 * returns the coordinates of its center.
 */
function prepareToInteractWith(element: Element): Coordinate {
  checkShown(element);
  scrollIntoView(element);
  const size = getInteractableSize(element);
  return new Coordinate(size.width / 2, size.height / 2);
}

/**
 * Gets the size of the given `element`, temporarily forcing it visible off-screen to measure its
 * real dimensions if it's currently `display: none`.
 */
function getSize(element: Element): Size {
  if (getEffectiveStyle(element, 'display') !== 'none') {
    return getComputedSize(element);
  }

  // Temporarily force the element visible (off-screen) to measure its real dimensions.
  const style = (element as HTMLElement).style;
  const originalDisplay = style.display;
  const originalVisibility = style.visibility;
  const originalPosition = style.position;

  style.visibility = 'hidden';
  style.position = 'absolute';
  style.display = 'inline';

  const size = getComputedSize(element);

  style.display = originalDisplay;
  style.position = originalPosition;
  style.visibility = originalVisibility;

  return size;
}

/** Returns the interactable size of an element. */
function getInteractableSize(elem: Element): Size {
  const size = getSize(elem);
  const offsetParent = (elem as HTMLElement).offsetParent;
  return (size.width > 0 && size.height > 0) || !offsetParent ? size : getInteractableSize(offsetParent);
}

function getComputedSize(element: Element): Size {
  const el = element as HTMLElement;
  const offsetWidth = el.offsetWidth;
  const offsetHeight = el.offsetHeight;
  const offsetsZero = !offsetWidth && !offsetHeight;
  if (offsetsZero && el.getBoundingClientRect) {
    // Fall back to getBoundingClientRect when offsetWidth/Height are zero (e.g. for SVG elements).
    const rect = el.getBoundingClientRect();
    return new Size(rect.right - rect.left, rect.bottom - rect.top);
  }
  return new Size(offsetWidth, offsetHeight);
}
