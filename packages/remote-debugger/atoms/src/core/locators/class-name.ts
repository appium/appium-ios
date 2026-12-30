import {BotError, ErrorCode} from '../error.js';

/**
 * Finds an element by (a single, non-compound) class name.
 */
export function single(target: string, root: Document | Element): Element | null {
  return root.querySelector(toSelector(target));
}

/**
 * Finds all elements with (a single, non-compound) class name.
 */
export function many(target: string, root: Document | Element): NodeListOf<Element> {
  return root.querySelectorAll(toSelector(target));
}

function toSelector(target: string): string {
  const name = target?.trim();
  if (!name) {
    throw new BotError(ErrorCode.INVALID_SELECTOR_ERROR, 'No class name specified');
  }
  // HTML separates class names by ASCII whitespace only: a no-break space is part of a name
  if (/[\t\n\f\r ]/.test(name)) {
    throw new BotError(ErrorCode.INVALID_SELECTOR_ERROR, 'Compound class names not permitted');
  }
  // every character as a CSS escape, so any name is a valid selector
  return `.${Array.from(name, (char) => `\\${Number(char.codePointAt(0)).toString(16)} `).join('')}`;
}
