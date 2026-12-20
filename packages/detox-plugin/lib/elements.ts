import {randomUUID} from 'node:crypto';

import {errors} from 'appium/driver.js';

/** Detox matcher tree (`{type: 'id', value}`, `{type: 'and', predicates}`, ...). */
export type DetoxPredicate = Record<string, any>;

/** What an Appium element id stands for: Detox has no element handles, so every action re-matches. */
export interface ElementRef {
  /** Matcher that finds the element(s). */
  predicate: DetoxPredicate;
  /** Position among the matches (matches are ordered by Detox). */
  index: number;
}

/** Locator strategies the `DETOX` context understands. */
export const SUPPORTED_STRATEGIES = ['id', 'accessibility id', 'name', 'class name', 'xpath'] as const;

/** Translates a W3C/Appium locator into a Detox matcher. */
export function locatorToPredicate(strategy: string, selector: string): DetoxPredicate {
  switch (strategy) {
    case 'id':
    case 'accessibility id':
      return {type: 'id', value: selector, isRegex: false};
    case 'name':
      return {type: 'label', value: selector, isRegex: false};
    case 'class name':
      return {type: 'type', value: selector};
    default:
      throw new errors.InvalidSelectorError(
        `Locator strategy '${strategy}' is not supported in the DETOX context. ` +
          `Supported strategies: ${SUPPORTED_STRATEGIES.join(', ')}`,
      );
  }
}

/**
 * Matcher for a view of the hierarchy XML. A view with an id is matched by the id alone: a label matcher skips views that have
 * a React Native text with the same label, and the class of a Swift view has a module that the XML lacks. Without an id the
 * class is used, narrowed to the views inside `ancestorId` (a view with a unique id) when there is one.
 */
export function viewPredicate(className: string, id: string, ancestorId?: string): DetoxPredicate {
  if (id) {
    return {type: 'id', value: id, isRegex: false};
  }
  const own = {type: 'type', value: className};
  return ancestorId === undefined
    ? own
    : {type: 'and', predicates: [own, {type: 'ancestor', predicate: {type: 'id', value: ancestorId, isRegex: false}}]};
}

/** Element ids handed out in the `DETOX` context; cleared when the session ends. */
export class ElementRegistry {
  private readonly refs = new Map<string, ElementRef>();
  private readonly ids = new Map<string, string>();

  /** Registers a reference and returns its element id (the same id for the same matcher and index). */
  add(ref: ElementRef): string {
    const key = JSON.stringify([ref.predicate, ref.index]);
    let id = this.ids.get(key);
    if (id === undefined) {
      id = `detox-${randomUUID()}`;
      this.ids.set(key, id);
      this.refs.set(id, ref);
    }
    return id;
  }

  /** The reference behind an id, if the id was issued by this registry. */
  get(id: string): ElementRef | undefined {
    return this.refs.get(id);
  }

  /** The reference behind an id, or `no such element` for an id this registry did not issue. */
  require(id: string): ElementRef {
    const ref = this.refs.get(id);
    if (!ref) {
      throw new errors.NoSuchElementError(`The element '${id}' was not found in the DETOX context`);
    }
    return ref;
  }

  /** Forgets every id. */
  clear(): void {
    this.refs.clear();
    this.ids.clear();
  }
}

/** `invoke` payload that runs `action` on the element. */
export function actionInvocation(ref: ElementRef, action: string, ...params: unknown[]): Record<string, any> {
  return {
    type: 'action',
    action,
    predicate: ref.predicate,
    atIndex: ref.index,
    ...(params.length > 0 && {params}),
  };
}

/** `invoke` payload that asserts `expectation` on the element. */
export function expectationInvocation(ref: ElementRef, expectation: string): Record<string, any> {
  return {type: 'expectation', predicate: ref.predicate, atIndex: ref.index, expectation};
}

/** `invoke` payload that reads the attributes of every element the matcher finds, or only of the one at `index`. */
export function matchesInvocation(predicate: DetoxPredicate, index?: number): Record<string, any> {
  return {type: 'action', action: 'getAttributes', predicate, ...(index !== undefined && {atIndex: index})};
}

/** Number of elements in the answer to {@link matchesInvocation} (a single match is not wrapped by Detox). */
export function countMatches(answer: Record<string, any>): number {
  return Array.isArray(answer.elements) ? answer.elements.length : 1;
}
