import {getAttribute} from '../dom-core.js';
import {BotError, ErrorCode} from '../error.js';

/** Escapes every character, for an identifier or a string. */
export function escapeCss(value: string): string {
  // no `CSS.escape` or `Array.from`: pages replace them, e.g. Prototype.js
  let escaped = '';
  for (const char of value) {
    escaped += `\\${Number(char.codePointAt(0)).toString(16)} `;
  }
  return escaped;
}

// named form controls shadow the form's own methods, so these call the prototype's
export function querySelector(root: Document | Element, selector: string): Element | null {
  return Object.getPrototypeOf(root).querySelector.call(root, selector);
}

export function querySelectorAll(root: Document | Element, selector: string): NodeListOf<Element> {
  return Object.getPrototypeOf(root).querySelectorAll.call(root, selector);
}

/** Elements whose attribute is exactly `value` (unlike `#id`, also in quirks mode). */
export function findByAttribute(root: Document | Element, name: string, value: string): Element[] {
  // CSS reads U+0000 and lone surrogates as U+FFFD, so a selector cannot tell them apart
  if (/\0|\p{Surrogate}/u.test(value)) {
    return [...querySelectorAll(root, '*')].filter((element) => getAttribute(element, name) === value);
  }
  return [...querySelectorAll(root, `[${name}="${escapeCss(value)}"]`)];
}

/**
 * Finds an element using a CSS selector.
 */
export function single(target: string, root: Document | Element): Element | null {
  if (!target) {
    throw new BotError(ErrorCode.INVALID_SELECTOR_ERROR, 'No selector specified');
  }

  target = target.trim();

  let element: Element | null;
  try {
    element = querySelector(root, target);
  } catch {
    throw new BotError(ErrorCode.INVALID_SELECTOR_ERROR, 'An invalid or illegal selector was specified');
  }

  return element && element.nodeType === Node.ELEMENT_NODE ? element : null;
}

/**
 * Finds all elements matching a CSS selector.
 */
export function many(target: string, root: Document | Element): NodeListOf<Element> {
  if (!target) {
    throw new BotError(ErrorCode.INVALID_SELECTOR_ERROR, 'No selector specified');
  }

  target = target.trim();

  try {
    return querySelectorAll(root, target);
  } catch {
    throw new BotError(ErrorCode.INVALID_SELECTOR_ERROR, 'An invalid or illegal selector was specified');
  }
}
