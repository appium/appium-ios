/** W3C key values typed with the virtual keyboard of the atoms. */
import {getActiveElement, isTextual} from '../../core/dom.js';
import {Key, Keys, literalKey, MODIFIERS} from '../../core/keyboard.js';
import {JSON_TO_KEY_MAP} from '../element.js';
import type {InputState} from './state.js';
import {ActionsKeyboard} from './typing.js';

/** The right-hand and numpad variants, which `JSON_TO_KEY_MAP` lacks. */
const EXTRA_KEYS: Record<string, Key> = {
  '\uE050': Keys.SHIFT,
  '\uE051': Keys.CONTROL,
  '\uE052': Keys.ALT,
  '\uE053': Keys.META,
  '\uE054': Keys.PAGE_UP,
  '\uE055': Keys.PAGE_DOWN,
  '\uE056': Keys.END,
  '\uE057': Keys.HOME,
  '\uE058': Keys.LEFT,
  '\uE059': Keys.UP,
  '\uE05A': Keys.RIGHT,
  '\uE05B': Keys.DOWN,
  '\uE05C': Keys.INSERT,
  '\uE05D': Keys.DELETE,
  '\n': Keys.ENTER,
  '\r': Keys.ENTER,
  '\t': Keys.TAB,
  '\b': Keys.BACKSPACE,
  ' ': Keys.SPACE,
};

/** A key of the private use area which has no physical counterpart, and types nothing. */
const UNIDENTIFIED_KEY = new Key(0);

/** The keyboard of this call, with the keys which earlier calls left down. */
let keyboard: ActionsKeyboard | undefined;

/** Drops the keyboard after a press, so a focus the pointer moved is not taken as the page's doing. */
export function forgetTarget(): void {
  keyboard = undefined;
}

/** The modifier flags of an event. */
export function getModifiers(state: InputState) {
  const kb = getKeyboard(state);
  return {
    altKey: kb.isPressed(Keys.ALT),
    ctrlKey: kb.isPressed(Keys.CONTROL),
    metaKey: kb.isPressed(Keys.META),
    shiftKey: kb.isPressed(Keys.SHIFT),
  };
}

/** @return false if the key could not be pressed again. */
export function keyDown(state: InputState, value: string): boolean {
  const kb = getKeyboard(state);
  const key = toKey(value);
  if (MODIFIERS.includes(key) && kb.isPressed(key)) {
    return false;
  }
  followFocus(kb);
  kb.pressKey(key);
  if (!state.pressedKeys.includes(value)) {
    state.pressedKeys.push(value);
  }
  return true;
}

/** Releases the key, if it is down. */
export function keyUp(state: InputState, value: string): void {
  const kb = getKeyboard(state);
  const key = toKey(value);
  if (kb.isPressed(key)) {
    followFocus(kb);
    kb.releaseKey(key);
    // also other values of the same key, e.g. RETURN and ENTER
    state.pressedKeys = state.pressedKeys.filter((pressed) => toKey(pressed) !== key);
  }
}

/** Whether releasing `value` may activate something, which a space within a text does not. */
export function mayActivate(value: string): boolean {
  // also a newline of a textarea or an editor, which may send and clear the text
  if (['\uE006', '\uE007', '\n', '\r'].includes(value)) {
    return true;
  }
  if (value !== ' ' && value !== '\uE00D') {
    return false;
  }
  const focused = getFocusedElement();
  // a page which cancels the key may do the same
  return !focused || !isTextual(focused) || !keyboard?.spacePassed;
}

function getKeyboard({pressedKeys, typing}: InputState): ActionsKeyboard {
  if (!keyboard) {
    keyboard = new ActionsKeyboard(typing);
    for (const value of pressedKeys) {
      keyboard.restorePressed(toKey(value));
    }
    followFocus(keyboard);
    keyboard.acceptTarget();
  }
  return keyboard;
}

function toKey(value: string): Key {
  const key = Object.hasOwn(EXTRA_KEYS, value) ? EXTRA_KEYS[value] : JSON_TO_KEY_MAP.get(value);
  if (key) {
    return key;
  }
  return value >= '\uE000' && value <= '\uF8FF' ? UNIDENTIFIED_KEY : literalKey(value);
}

/** Types where the focus is, as a physical keyboard does. */
function followFocus(kb: ActionsKeyboard): void {
  const focused = getFocusedElement();
  if (focused) {
    kb.retarget(focused);
  }
}

/** The focused element, also inside shadow roots and same-origin frames. */
function getFocusedElement(): Element | null {
  let element = getActiveElement(document.documentElement);
  while (element) {
    const child = (element as HTMLIFrameElement).contentDocument?.documentElement;
    const inner = child && getActiveElement(child);
    if (!inner) {
      break;
    }
    element = inner;
  }
  return element;
}
