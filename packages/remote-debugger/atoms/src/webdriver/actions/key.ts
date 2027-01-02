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

/** The key sources: types the W3C key values, also with the keys which earlier calls left down. */
export class KeyInput {
  /** Created on first use. */
  private keyboard: ActionsKeyboard | undefined;

  constructor(private readonly state: InputState) {}

  /** Drops the keyboard after a press, so a focus the pointer moved is not taken as the page's doing. */
  forgetTarget(): void {
    this.keyboard = undefined;
  }

  /** The modifier flags of an event. */
  getModifiers() {
    const kb = this.getKeyboard();
    return {
      altKey: kb.isPressed(Keys.ALT),
      ctrlKey: kb.isPressed(Keys.CONTROL),
      metaKey: kb.isPressed(Keys.META),
      shiftKey: kb.isPressed(Keys.SHIFT),
    };
  }

  /** @return false if the key could not be pressed again. */
  down(value: string): boolean {
    const kb = this.getKeyboard();
    const key = toKey(value);
    if (MODIFIERS.includes(key) && kb.isPressed(key)) {
      return false;
    }
    followFocus(kb);
    kb.pressKey(key);
    if (!this.state.pressedKeys.includes(value)) {
      this.state.pressedKeys.push(value);
    }
    return true;
  }

  /** Releases the key, if it is down. */
  up(value: string): void {
    const kb = this.getKeyboard();
    const key = toKey(value);
    if (kb.isPressed(key)) {
      followFocus(kb);
      kb.releaseKey(key);
      // also other values of the same key, e.g. RETURN and ENTER
      this.state.pressedKeys = this.state.pressedKeys.filter((pressed) => toKey(pressed) !== key);
    }
  }

  /** Whether releasing `value` may activate something, which a space within a text does not. */
  mayActivate(value: string): boolean {
    // also a newline of a textarea or an editor, which may send and clear the text
    if (['\uE006', '\uE007', '\n', '\r'].includes(value)) {
      return true;
    }
    if (value !== ' ' && value !== '\uE00D') {
      return false;
    }
    const focused = getFocusedElement();
    // a page which cancels the key may do the same
    return !focused || !isTextual(focused) || !this.keyboard?.spacePassed;
  }

  private getKeyboard(): ActionsKeyboard {
    const {pressedKeys, typing} = this.state;
    if (!this.keyboard) {
      this.keyboard = new ActionsKeyboard(typing);
      for (const value of pressedKeys) {
        this.keyboard.restorePressed(toKey(value));
      }
      followFocus(this.keyboard);
      this.keyboard.acceptTarget();
    }
    return this.keyboard;
  }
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
