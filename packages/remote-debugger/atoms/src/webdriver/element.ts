import * as action from '../core/action.js';
import {ArrayMap} from '../core/array-map.js';
import {getClientRect} from '../core/dom.js';
import {Keys as BotKeys, type Key as BotKey} from '../core/keyboard.js';
import {Coordinate} from '../core/types.js';
import {Key} from './key.js';

/**
 * Scrolls the element into the client's view and returns its position relative to the client
 * viewport. If the element is too large to fit in the view, it is aligned to the top-left of the
 * container. The element must be attached to the current document.
 */
export function getLocationInView(elem: Element): Coordinate {
  action.scrollIntoView(elem);
  const rect = getClientRect(elem);
  return new Coordinate(rect.left, rect.top);
}

/** Maps JSON wire protocol key values to their `Key` counterpart. `null` means release/terminate. */
export const JSON_TO_KEY_MAP = new ArrayMap<string, BotKey | null>([
  [Key.NULL, null],
  [Key.BACK_SPACE, BotKeys.BACKSPACE],
  [Key.TAB, BotKeys.TAB],
  [Key.RETURN, BotKeys.ENTER],
  // Not strictly correct, but most browsers do the right thing.
  [Key.ENTER, BotKeys.ENTER],
  [Key.SHIFT, BotKeys.SHIFT],
  [Key.CONTROL, BotKeys.CONTROL],
  [Key.ALT, BotKeys.ALT],
  [Key.PAUSE, BotKeys.PAUSE],
  [Key.ESCAPE, BotKeys.ESC],
  [Key.SPACE, BotKeys.SPACE],
  [Key.PAGE_UP, BotKeys.PAGE_UP],
  [Key.PAGE_DOWN, BotKeys.PAGE_DOWN],
  [Key.END, BotKeys.END],
  [Key.HOME, BotKeys.HOME],
  [Key.LEFT, BotKeys.LEFT],
  [Key.UP, BotKeys.UP],
  [Key.RIGHT, BotKeys.RIGHT],
  [Key.DOWN, BotKeys.DOWN],
  [Key.INSERT, BotKeys.INSERT],
  [Key.DELETE, BotKeys.DELETE],
  [Key.SEMICOLON, BotKeys.SEMICOLON],
  [Key.EQUALS, BotKeys.EQUALS],
  [Key.NUMPAD0, BotKeys.NUM_ZERO],
  [Key.NUMPAD1, BotKeys.NUM_ONE],
  [Key.NUMPAD2, BotKeys.NUM_TWO],
  [Key.NUMPAD3, BotKeys.NUM_THREE],
  [Key.NUMPAD4, BotKeys.NUM_FOUR],
  [Key.NUMPAD5, BotKeys.NUM_FIVE],
  [Key.NUMPAD6, BotKeys.NUM_SIX],
  [Key.NUMPAD7, BotKeys.NUM_SEVEN],
  [Key.NUMPAD8, BotKeys.NUM_EIGHT],
  [Key.NUMPAD9, BotKeys.NUM_NINE],
  [Key.MULTIPLY, BotKeys.NUM_MULTIPLY],
  [Key.ADD, BotKeys.NUM_PLUS],
  [Key.SUBTRACT, BotKeys.NUM_MINUS],
  [Key.DECIMAL, BotKeys.NUM_PERIOD],
  [Key.DIVIDE, BotKeys.NUM_DIVISION],
  [Key.SEPARATOR, BotKeys.SEPARATOR],
  [Key.F1, BotKeys.F1],
  [Key.F2, BotKeys.F2],
  [Key.F3, BotKeys.F3],
  [Key.F4, BotKeys.F4],
  [Key.F5, BotKeys.F5],
  [Key.F6, BotKeys.F6],
  [Key.F7, BotKeys.F7],
  [Key.F8, BotKeys.F8],
  [Key.F9, BotKeys.F9],
  [Key.F10, BotKeys.F10],
  [Key.F11, BotKeys.F11],
  [Key.F12, BotKeys.F12],
  [Key.META, BotKeys.META],
]);

/**
 * Types keys on the given `element` with a virtual keyboard. Converts special characters from the
 * WebDriver JSON wire protocol to the appropriate `Key` value.
 * @see https://github.com/SeleniumHQ/selenium/wiki/JsonWireProtocol
 */
export function type(element: Element, keys: string[] | string | number): void {
  // Modifier keys are released at the end of each sequence; a "null" key starts a new one.
  let current: Array<string | BotKey> = [];
  const sequences = [current];

  // `keys` is normally a string or string[] built from the WebDriver wire protocol, but callers
  // (e.g. xcuitest-driver's setValue/sendKeys, which accept a raw number) can also pass a bare
  // number straight through. Numbers aren't iterable, so `for (const sequence of keys)` below
  // would throw "keys is not iterable" instead of typing; stringify it first, same as a string
  // input (each of its characters becomes its own single-character sequence, same as today).
  const normalizedKeys = typeof keys === 'number' ? String(keys) : keys;

  for (const sequence of normalizedKeys) {
    for (const key of sequence.split('')) {
      if (isWebDriverKey(key)) {
        const webdriverKey = JSON_TO_KEY_MAP.get(key);
        if (webdriverKey === null) {
          // bot.action.type doesn't support a "null" key
          current = [];
          sequences.push(current);
        } else if (webdriverKey !== undefined) {
          current.push(webdriverKey);
        } else {
          throw new Error(`Unsupported WebDriver key: \\u${key.charCodeAt(0).toString(16)}`);
        }
      } else {
        // Handle common aliases.
        switch (key) {
          case '\n':
            current.push(BotKeys.ENTER);
            break;
          case '\t':
            current.push(BotKeys.TAB);
            break;
          case '\b':
            current.push(BotKeys.BACKSPACE);
            break;
          default:
            current.push(key);
            break;
        }
      }
    }
  }

  for (const sequence of sequences) {
    action.type(element, sequence);
  }
}

function isWebDriverKey(c: string): boolean {
  return c >= '' && c <= '';
}
