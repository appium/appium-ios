import {attributeSelector} from './css.js';

/**
 * Finds an element by the value of its `id` attribute.
 */
export function single(target: string, root: Document | Element): Element | null {
  return root.querySelector(attributeSelector('id', target));
}

/**
 * Finds all elements by the value of their `id` attribute.
 */
export function many(target: string, root: Document | Element): Element[] {
  return target ? [...root.querySelectorAll(attributeSelector('id', target))] : [];
}
