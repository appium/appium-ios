import type {ExternalDriver} from '@appium/types';
import {errors} from 'appium/driver.js';
import {util} from 'appium/support.js';
import {ConditionUnmetError, waitForCondition} from 'asyncbox';

import {
  actionInvocation,
  countMatches,
  type DetoxPredicate,
  type ElementRef,
  locatorToPredicate,
  matchesInvocation,
} from '../elements.js';
import {Hierarchy, keyOf, pairViews, predicateOf, sameKey, type ViewKey, type ViewNode} from '../hierarchy.js';
import type {DetoxXcuitestPlugin} from '../plugin.js';
import type {Next} from '../types.js';

/** Pause between two polls while waiting for an element (implicit wait). */
const POLL_INTERVAL_MS = 200;

declare module '../plugin.js' {
  interface DetoxXcuitestPlugin {
    findElement(next: Next, driver: ExternalDriver, strategy: string, selector: string): Promise<unknown>;
    findElements(next: Next, driver: ExternalDriver, strategy: string, selector: string): Promise<unknown[]>;
    findElementFromElement(
      next: Next,
      driver: ExternalDriver,
      strategy: string,
      selector: string,
      elementId: string,
    ): Promise<unknown>;
    findElementsFromElement(
      next: Next,
      driver: ExternalDriver,
      strategy: string,
      selector: string,
      elementId: string,
    ): Promise<unknown[]>;
  }
}

/** In `DETOX`, finds the first element matching the locator (waits up to the implicit wait). */
export async function findElement(
  this: DetoxXcuitestPlugin,
  next: Next,
  driver: ExternalDriver,
  strategy: string,
  selector: string,
): Promise<unknown> {
  if (!this._inDetoxContext) {
    return await next();
  }
  const [id] = await locate(this, driver, strategy, selector, false);
  if (!id) {
    throw new errors.NoSuchElementError();
  }
  return util.wrapElement(id);
}

/** In `DETOX`, finds all elements matching the locator (waits up to the implicit wait for the first one). */
export async function findElements(
  this: DetoxXcuitestPlugin,
  next: Next,
  driver: ExternalDriver,
  strategy: string,
  selector: string,
): Promise<unknown[]> {
  if (!this._inDetoxContext) {
    return await next();
  }
  return (await locate(this, driver, strategy, selector, true)).map((id) => util.wrapElement(id));
}

/** In `DETOX`, finds the first descendant of the element that matches the locator. */
export async function findElementFromElement(
  this: DetoxXcuitestPlugin,
  next: Next,
  driver: ExternalDriver,
  strategy: string,
  selector: string,
  elementId: string,
): Promise<unknown> {
  if (!this._inDetoxContext) {
    return await next();
  }
  const [id] = await locate(this, driver, strategy, selector, false, elementId);
  if (!id) {
    throw new errors.NoSuchElementError();
  }
  return util.wrapElement(id);
}

/** In `DETOX`, finds all descendants of the element that match the locator. */
export async function findElementsFromElement(
  this: DetoxXcuitestPlugin,
  next: Next,
  driver: ExternalDriver,
  strategy: string,
  selector: string,
  elementId: string,
): Promise<unknown[]> {
  if (!this._inDetoxContext) {
    return await next();
  }
  return (await locate(this, driver, strategy, selector, true, elementId)).map((id) => util.wrapElement(id));
}

/**
 * Matcher of the parent. Detox matches ancestors by matcher, not by handle, so the parent must be the only view its
 * matcher finds: otherwise the children of its look-alikes would be returned too.
 */
async function requireUniqueParent(plugin: DetoxXcuitestPlugin, parentId: string): Promise<DetoxPredicate> {
  const parent = plugin._elements.require(parentId);
  const count = await countNow(plugin, parent.predicate);
  if (parent.index >= count) {
    throw new errors.StaleElementReferenceError();
  }
  if (count > 1) {
    throw new errors.UnsupportedOperationError(
      `Cannot search inside the element '${parentId}': its locator matches ${count} elements and Detox cannot tell them apart`,
    );
  }
  return parent.predicate;
}

/** Ids of the matching elements (all of them, or at most one); empty when none appeared in time. */
async function locate(
  plugin: DetoxXcuitestPlugin,
  driver: ExternalDriver,
  strategy: string,
  selector: string,
  multiple: boolean,
  parentId?: string,
): Promise<string[]> {
  if (strategy === 'xpath') {
    return await locateByXpath(plugin, driver, selector, multiple, parentId);
  }
  const own = locatorToPredicate(strategy, selector);
  const parent = parentId === undefined ? undefined : await requireUniqueParent(plugin, parentId);
  const predicate = parent ? {type: 'and', predicates: [own, {type: 'ancestor', predicate: parent}]} : own;
  const count = await waitForCondition(
    // A single lookup asks Detox for the first match only, instead of the attributes of every match
    () => countNow(plugin, predicate, multiple ? undefined : 0),
    {
      waitMs: (driver as {implicitWaitMs?: number}).implicitWaitMs ?? 0,
      intervalMs: POLL_INTERVAL_MS,
    },
  ).catch((err) => {
    if (err instanceof ConditionUnmetError) {
      return 0;
    }
    throw err;
  });
  if (parentId !== undefined) {
    // The parent may have gone, or gained a look-alike, while waiting
    await requireUniqueParent(plugin, parentId);
  }
  return Array.from({length: multiple ? count : Math.min(count, 1)}, (_, index) =>
    plugin._elements.add({predicate, index}),
  );
}

async function countNow(plugin: DetoxXcuitestPlugin, predicate: Record<string, any>, index?: number): Promise<number> {
  try {
    return countMatches(await plugin._invoke(matchesInvocation(predicate, index)));
  } catch (err) {
    // A failed match arrives as the mapped W3C error
    if (err instanceof errors.NoSuchElementError) {
      return 0;
    }
    throw err;
  }
}

/** XPath runs on Detox's hierarchy XML; every selected view is then matched to a Detox element. */
async function locateByXpath(
  plugin: DetoxXcuitestPlugin,
  driver: ExternalDriver,
  selector: string,
  multiple: boolean,
  parentId?: string,
): Promise<string[]> {
  let refs: ElementRef[] = [];
  await waitForCondition(
    async () => {
      const hierarchy = Hierarchy.parse(await plugin._viewHierarchy());
      const context = parentId === undefined ? undefined : await viewOfElement(plugin, hierarchy, parentId);
      const hits = hierarchy.select(selector, context);
      refs = (await toRefs(plugin, hierarchy, hits, multiple ? Infinity : 1)) ?? [];
      return refs.length > 0;
    },
    {waitMs: (driver as {implicitWaitMs?: number}).implicitWaitMs ?? 0, intervalMs: POLL_INTERVAL_MS},
  ).catch((err) => {
    if (!(err instanceof ConditionUnmetError)) {
      throw err;
    }
  });
  return refs.map((ref) => plugin._elements.add(ref));
}

/** Detox's views for a matcher (all matches, in Detox's order). */
async function viewsMatching(plugin: DetoxXcuitestPlugin, predicate: DetoxPredicate): Promise<Record<string, any>[]> {
  try {
    const answer = await plugin._invoke(matchesInvocation(predicate));
    return Array.isArray(answer.elements) ? answer.elements : [answer];
  } catch (err) {
    if (err instanceof errors.NoSuchElementError) {
      return [];
    }
    throw err;
  }
}

/**
 * The Detox elements for the first `limit` views that Detox can match (it cannot match every class in the XML, such as
 * Swift ones), or `undefined` when a view is gone already (the app changed since the XML).
 */
async function toRefs(
  plugin: DetoxXcuitestPlugin,
  hierarchy: Hierarchy,
  views: ViewNode[],
  limit: number,
): Promise<ElementRef[] | undefined> {
  const matches = new Map<string, Promise<Record<string, any>[]>>();
  const refs: ElementRef[] = [];
  for (const view of views) {
    const predicate = predicateOf(view);
    const cacheKey = JSON.stringify(predicate);
    if (!matches.has(cacheKey)) {
      matches.set(cacheKey, viewsMatching(plugin, predicate));
    }
    const all = matches.get(cacheKey) as Promise<Record<string, any>[]>;
    if ((await all).length === 0) {
      continue;
    }
    const found = await alike(all, view);
    if (found.length === 0) {
      return undefined;
    }
    const pairing = pairViews(
      hierarchy.twins(view),
      found.map(({attrs}) => attrs.frame),
    );
    const at = pairing?.get(view);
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
  return refs;
}

/** The matches that look the same as the key, with their position among all matches of the matcher. */
async function alike(
  all: Promise<Record<string, any>[]>,
  key: ViewKey,
): Promise<{attrs: Record<string, any>; index: number}[]> {
  return (await all)
    .map((attrs, index) => ({attrs, index}))
    .filter(({attrs}) => {
      const own = keyOf(attrs);
      return own !== undefined && sameKey(own, key);
    });
}

/** The view of the hierarchy that is the element, told from its look-alikes by its layer. */
async function viewOfElement(plugin: DetoxXcuitestPlugin, hierarchy: Hierarchy, elementId: string): Promise<ViewNode> {
  const ref = plugin._elements.require(elementId);
  const answer = await plugin._invoke(actionInvocation(ref, 'getAttributes'), {element: true});
  const attrs = Array.isArray(answer.elements) ? (answer.elements[0] ?? {}) : answer;
  const key = keyOf(attrs);
  if (!key) {
    throw new errors.UnknownError(`Detox did not report the class and frame of the element '${elementId}'`);
  }
  const twins = hierarchy.twins(key);
  const found = await alike(viewsMatching(plugin, predicateOf(key)), key);
  const mine = found.findIndex((match) => match.attrs.layer === attrs.layer);
  const pairing =
    mine < 0
      ? undefined
      : pairViews(
          twins,
          found.map((match) => match.attrs.frame),
        );
  const view = pairing && twins.find((twin) => pairing.get(twin) === mine);
  if (mine < 0 || twins.length === 0) {
    // Gone, or replaced by another view since it was found
    throw new errors.StaleElementReferenceError();
  }
  if (!view) {
    throw new errors.UnsupportedOperationError(
      `Cannot search inside the element '${elementId}': other ${key.className} views look the same`,
    );
  }
  return view;
}
