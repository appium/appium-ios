import {findByAttribute} from './css.js';

/**
 * Finds an element by the value of its `id` attribute.
 */
export function single(target: string, root: Document | Element): Element | null {
  return findByAttribute(root, 'id', target)[0] ?? null;
}

/**
 * Finds all elements by the value of their `id` attribute.
 */
export function many(target: string, root: Document | Element): Element[] {
  return target ? findByAttribute(root, 'id', target) : [];
}
