import {findByAttribute} from './css.js';

/**
 * Finds an element by the value of its `name` attribute.
 */
export function single(target: string, root: Document | Element): Element | null {
  return findByAttribute(root, 'name', target)[0] ?? null;
}

/**
 * Finds all elements by the value of their `name` attribute.
 */
export function many(target: string, root: Document | Element): Element[] {
  return findByAttribute(root, 'name', target);
}
