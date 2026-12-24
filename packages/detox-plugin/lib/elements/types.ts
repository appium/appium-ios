/** Detox matcher tree (`{type: 'id', value}`, `{type: 'and', predicates}`, ...). */
export type DetoxPredicate = Record<string, any>;

/** What an Appium element id stands for: Detox has no element handles, so every action re-matches. */
export interface ElementRef {
  /** Matcher that finds the element(s). */
  predicate: DetoxPredicate;
  /** Position among the matches (matches are ordered by Detox). */
  index: number;
}
