import {BotError, ErrorCode} from '../error.js';
import {escapeCss, querySelectorAll} from './css.js';

/**
 * Finds an element by its tag name.
 */
export function single(target: string, root: Document | Element): Element | null {
  return many(target, root)[0] || null;
}

/**
 * Finds all elements with a given tag name.
 */
export function many(target: string, root: Document | Element): ArrayLike<Element> {
  if (target === '') {
    throw new BotError(ErrorCode.INVALID_SELECTOR_ERROR, 'Unable to locate an element with the tagName ""');
  }
  // from the prototype, as a form control can shadow it; a ShadowRoot has none
  const {getElementsByTagName} = Object.getPrototypeOf(root);
  if (getElementsByTagName) {
    return getElementsByTagName.call(root, target);
  }
  return querySelectorAll(root, target === '*' ? target : escapeCss(target));
}
