import {BotError, ErrorCode} from '../error.js';
import {escapeCss} from './css.js';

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
  if ('getElementsByTagName' in root) {
    return root.getElementsByTagName(target);
  }
  // a ShadowRoot has no `getElementsByTagName`
  return (root as ParentNode).querySelectorAll(target === '*' ? target : escapeCss(target));
}
