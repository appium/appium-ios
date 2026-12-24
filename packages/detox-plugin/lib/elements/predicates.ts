import {errors} from 'appium/driver.js';

import {predicateStringToPredicate} from './predicate-string.js';
import type {DetoxPredicate} from './types.js';

/** Locator strategies the `DETOX` context understands. */
export const SUPPORTED_STRATEGIES = [
  'id',
  'accessibility id',
  'name',
  'class name',
  '-detox predicate',
  'xpath',
] as const;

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
    case '-detox predicate':
      return predicateStringToPredicate(selector);
    default:
      throw new errors.InvalidSelectorError(
        `Locator strategy '${strategy}' is not supported in the DETOX context. ` +
          `Supported strategies: ${SUPPORTED_STRATEGIES.join(', ')}`,
      );
  }
}

/** Matcher for a view of the hierarchy XML: by id, else by class; kept to the views inside `ancestorId` if given. */
export function viewPredicate(className: string, id: string, ancestorId?: string): DetoxPredicate {
  const own = id ? {type: 'id', value: id, isRegex: false} : {type: 'type', value: className};
  return ancestorId === undefined
    ? own
    : {type: 'and', predicates: [own, {type: 'ancestor', predicate: {type: 'id', value: ancestorId, isRegex: false}}]};
}
