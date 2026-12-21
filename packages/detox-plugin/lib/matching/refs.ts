import {errors} from 'appium/driver.js';
import {asyncmap} from 'asyncbox';

import {type DetoxPredicate, type ElementRef, viewPredicate} from '../elements/index.js';
import type {Hierarchy, ViewNode} from '../hierarchy/index.js';
import {type Candidate, type Matches, Lookups, memo, Twins} from './candidates.js';
import {pairViews} from './pairing.js';
import {keyOf, sameKey, shapeOf} from './view-key.js';

/** Lookups in flight at once while many matchers are asked for. */
const CONCURRENCY = 4;

interface Target {
  view: ViewNode;
  /** The view with a unique id that the search keeps to. */
  anchor?: ViewNode;
  predicate: DetoxPredicate;
}

/** The look-alikes of a view in Detox and in the XML, and how they pair up (`undefined` if they cannot). */
interface Group {
  found: Candidate[];
  twins: ViewNode[];
  pairing?: Map<ViewNode, number>;
}

/** The Detox elements for the first `limit` views Detox can match, and why a view was left out (if it may pass). */
export async function toRefs(
  hierarchy: Hierarchy,
  views: ViewNode[],
  limit: number,
  matches: Matches,
): Promise<{refs: ElementRef[]; problem?: Error}> {
  const lookups = new Lookups(matches);
  const twins = new Twins(hierarchy);
  const targets = views.map((view) => targetOf(hierarchy, view));
  if (limit === Infinity) {
    // Every view is needed, so the matchers are asked for together
    const distinct = new Map(targets.map(({predicate}) => [JSON.stringify(predicate), predicate]));
    await asyncmap([...distinct.values()], (predicate) => lookups.of(predicate), {concurrency: CONCURRENCY});
  }
  const groups = new Map<string, Promise<Group | undefined>>();
  const refs: ElementRef[] = [];
  let problem: Error | undefined;
  for (const target of targets) {
    // Views that look the same share a group; they are the same up to a rounding of the position
    const name = [JSON.stringify(target.predicate), target.anchor?.index, target.view.className, shapeOf(target.view)];
    const group = await memo(groups, `${name.join('|')}|${target.view.frame.x},${target.view.frame.y}`, () =>
      groupOf(target, hierarchy, lookups, twins),
    );
    const outcome = refOf(target, group);
    if (outcome instanceof Error) {
      problem = outcome;
    } else if (outcome) {
      refs.push(outcome);
    }
    if (refs.length >= limit) {
      break;
    }
  }
  return {refs, problem};
}

/**
 * The view of the hierarchy that is the element (told from its look-alikes by its layer), or why there is none.
 * @param predicate - The matcher the element was found with, which keeps to a view with a unique id if it names one
 */
export async function viewOfElement(
  hierarchy: Hierarchy,
  predicate: DetoxPredicate,
  attrs: Record<string, any>,
  matches: Matches,
): Promise<ViewNode | Error> {
  const key = keyOf(attrs);
  if (!key) {
    throw new errors.UnknownError('Detox did not report the class and frame of the element');
  }
  const anchor = anchorOf(hierarchy, predicate);
  // A unique id names the view, whatever Detox calls its class (a mangled name, or the name an `@objc` class has for Objective-C)
  const anyClass = key.id !== '' && hierarchy.isUniqueId(key.id);
  const found = (await matches(anchor ? predicate : viewPredicate(key.className, key.id))).filter((match) => {
    const own = keyOf(match);
    return own !== undefined && sameKey(own, key, anyClass);
  });
  const mine = found.findIndex((match) => match.layer === attrs.layer);
  if (mine < 0) {
    return new errors.StaleElementReferenceError();
  }
  const twins = new Twins(hierarchy).of(key, anyClass, anchor);
  const cannot = (reason: string) =>
    new errors.UnsupportedOperationError(`Cannot search inside the element: ${reason}`);
  if (twins.length !== found.length) {
    return cannot(`the hierarchy has ${twins.length} ${key.className} views like it, Detox ${found.length}`);
  }
  const pairing = pairViews(
    twins,
    found.map((match) => match.frame),
  );
  return (
    (pairing && twins.find((twin) => pairing.get(twin) === mine)) ||
    cannot(`other ${key.className} views look the same`)
  );
}

function targetOf(hierarchy: Hierarchy, view: ViewNode): Target {
  // An id that other views have too does not tell the view apart, and the scroll offsets of the others differ
  const anchor = view.id && hierarchy.isUniqueId(view.id) ? undefined : hierarchy.anchorOf(view);
  return {view, anchor, predicate: viewPredicate(view.className, view.id, anchor?.id)};
}

async function groupOf(
  {view, anchor, predicate}: Target,
  hierarchy: Hierarchy,
  lookups: Lookups,
  twins: Twins,
): Promise<Group | undefined> {
  const anyClass = view.id !== '' && hierarchy.isUniqueId(view.id);
  const found = await lookups.like(predicate, view, anyClass);
  if (found.length === 0) {
    return undefined;
  }
  const group = twins.of(view, anyClass, anchor);
  return {
    found,
    twins: group,
    pairing:
      found.length === group.length
        ? pairViews(
            group,
            found.map(({attrs}) => attrs.frame),
          )
        : undefined,
  };
}

/** The element for the view, a reason why there is none, or `undefined` if Detox does not have the view. */
function refOf({view, predicate}: Target, group?: Group): ElementRef | Error | undefined {
  if (!group) {
    return undefined;
  }
  if (group.found.length !== group.twins.length) {
    return new errors.UnsupportedOperationError(
      `Cannot tell the ${view.className} views that look the same apart: the hierarchy has ${group.twins.length}, Detox ${group.found.length}`,
    );
  }
  const at = group.pairing?.get(view);
  return at === undefined
    ? new errors.UnsupportedOperationError(
        `Cannot tell the ${view.className} views that look the same apart (class, id, label and size)`,
      )
    : {predicate, index: group.found[at].index};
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
