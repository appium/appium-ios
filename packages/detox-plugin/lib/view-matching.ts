import {errors} from 'appium/driver.js';
import {asyncmap} from 'asyncbox';

import {type DetoxPredicate, type ElementRef, viewPredicate} from './elements.js';
import {type Hierarchy, keyOf, pairViews, sameKey, type ViewKey, type ViewNode} from './hierarchy.js';

/** Detox's attributes of every view a matcher finds, in Detox's order (none when it finds nothing). */
export type Matches = (predicate: DetoxPredicate) => Promise<Record<string, any>[]>;

/** Lookups in flight at once while many matchers are asked for. */
const CONCURRENCY = 4;

interface Candidate {
  attrs: Record<string, any>;
  /** Position among all matches of the matcher. */
  index: number;
  key?: ViewKey;
}

/**
 * The Detox elements for the first `limit` views that Detox can match, and what kept the others out if it may pass.
 * A view is left out when Detox cannot match its class (such as a Swift one without an id), when it differs between the XML
 * and Detox (a transformed view, or the app changed in between), or when its look-alikes changed in number.
 * @throws {errors.UnsupportedOperationError} If look-alikes are as many as in the XML but cannot be paired
 */
export async function toRefs(
  hierarchy: Hierarchy,
  views: ViewNode[],
  limit: number,
  matches: Matches,
): Promise<{refs: ElementRef[]; problem?: Error}> {
  const answers = new Map<string, Promise<Candidate[]>>();
  const lookup = async (predicate: DetoxPredicate): Promise<Candidate[]> =>
    (await matches(predicate)).map((attrs, index) => ({attrs, index, key: keyOf(attrs)}));
  const askFor = (predicate: DetoxPredicate): Promise<Candidate[]> => {
    const name = JSON.stringify(predicate);
    const answer = answers.get(name) ?? lookup(predicate);
    answers.set(name, answer);
    return answer;
  };
  const targets = views.map((view) => {
    // An id that other views have too does not tell the view apart, and the scroll offsets of the others differ
    const anchor = view.id && hierarchy.isUniqueId(view.id) ? undefined : hierarchy.anchorOf(view);
    return {view, anchor, predicate: viewPredicate(view.className, view.id, anchor?.id)};
  });
  if (limit === Infinity) {
    // Every view is needed, so the matchers are asked for together
    const distinct = new Map(targets.map(({predicate}) => [JSON.stringify(predicate), predicate]));
    await asyncmap([...distinct.values()], askFor, {concurrency: CONCURRENCY});
  }
  const pairings = new Map<string, Map<ViewNode, number> | undefined>();
  const refs: ElementRef[] = [];
  let problem: Error | undefined;
  for (const {view, anchor, predicate} of targets) {
    const all = await askFor(predicate);
    if (all.length === 0) {
      continue;
    }
    const found = all.filter(({key}) => key && sameKey(key, view));
    const twins = hierarchy.twins(view, anchor);
    if (found.length === 0) {
      continue;
    }
    if (found.length !== twins.length) {
      problem = new errors.UnsupportedOperationError(
        `Cannot tell the ${view.className} views that look the same apart: the hierarchy has ${twins.length}, Detox ${found.length}`,
      );
      continue;
    }
    // Every look-alike has the same pairing, so it is worked out once
    const group = `${JSON.stringify(predicate)}|${twins.map((twin) => twin.index).join(',')}`;
    if (!pairings.has(group)) {
      pairings.set(
        group,
        pairViews(
          twins,
          found.map(({attrs}) => attrs.frame),
        ),
      );
    }
    const at = pairings.get(group)?.get(view);
    if (at === undefined) {
      throw new errors.UnsupportedOperationError(
        `Cannot tell the ${view.className} views that look the same apart (class, id, label and size)`,
      );
    }
    refs.push({predicate, index: found[at].index});
    if (refs.length >= limit) {
      break;
    }
  }
  return {refs, problem};
}

/**
 * The view of the hierarchy that is the element with the attributes, told from its look-alikes by its layer; `undefined` when
 * it is not there (gone, or moved since the hierarchy was read).
 * @param predicate - The matcher the element was found with: when it keeps to the views inside a view with a unique id, so
 *   do the look-alikes, as they did when the element was found (each scroll view has its own offset)
 * @throws {errors.UnsupportedOperationError} If its look-alikes cannot be told apart
 */
export async function viewOfElement(
  hierarchy: Hierarchy,
  predicate: DetoxPredicate,
  attrs: Record<string, any>,
  matches: Matches,
): Promise<ViewNode | undefined> {
  const key = keyOf(attrs);
  if (!key) {
    throw new errors.UnknownError('Detox did not report the class and frame of the element');
  }
  const anchor = anchorOf(hierarchy, predicate);
  const twins = hierarchy.twins(key, anchor);
  const found = (await matches(anchor ? predicate : viewPredicate(key.className, key.id))).filter((match) => {
    const own = keyOf(match);
    return own !== undefined && sameKey(own, key);
  });
  const mine = found.findIndex((match) => match.layer === attrs.layer);
  if (mine < 0 || twins.length === 0 || twins.length !== found.length) {
    return undefined;
  }
  const pairing = pairViews(
    twins,
    found.map((match) => match.frame),
  );
  const view = pairing && twins.find((twin) => pairing.get(twin) === mine);
  if (!view) {
    throw new errors.UnsupportedOperationError(
      `Cannot search inside the element: other ${key.className} views look the same`,
    );
  }
  return view;
}

/** The view with a unique id that the matcher keeps to (`and(…, ancestor(id))`), if it has one. */
function anchorOf(hierarchy: Hierarchy, predicate: DetoxPredicate): ViewNode | undefined {
  const inside =
    predicate.type === 'and' ? predicate.predicates?.find((p: DetoxPredicate) => p.type === 'ancestor') : undefined;
  const id = inside?.predicate;
  if (id?.type !== 'id') {
    return undefined;
  }
  const views = hierarchy.views.filter((view) => view.id === id.value);
  return views.length === 1 ? views[0] : undefined;
}
