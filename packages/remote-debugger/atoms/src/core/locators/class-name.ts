import {BotError, ErrorCode} from '../error.js';
import {escapeCss, querySelector, querySelectorAll} from './css.js';

/**
 * Finds an element by (a single, non-compound) class name.
 */
export function single(target: string, root: Document | Element): Element | null {
  return querySelector(root, toSelector(target));
}

/**
 * Finds all elements with (a single, non-compound) class name.
 */
export function many(target: string, root: Document | Element): NodeListOf<Element> {
  return querySelectorAll(root, toSelector(target));
}

function toSelector(target: string): string {
  // HTML separates class names by ASCII whitespace only: a no-break space is part of a name
  const name = target?.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
  if (!name) {
    throw new BotError(ErrorCode.INVALID_SELECTOR_ERROR, 'No class name specified');
  }
  if (/[\t\n\f\r ]/.test(name)) {
    throw new BotError(ErrorCode.INVALID_SELECTOR_ERROR, 'Compound class names not permitted');
  }
  return `.${escapeCss(name)}`;
}
