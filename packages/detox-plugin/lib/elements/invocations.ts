import type {DetoxPredicate, ElementRef} from './types.js';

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
