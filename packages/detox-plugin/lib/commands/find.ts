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
} from '../elements/index.js';
import {Hierarchy, type ViewNode} from '../hierarchy/index.js';
import {type Matches, toRefs, viewOfElement} from '../matching/index.js';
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

/** XPath runs on Detox's hierarchy; every selected view is then matched to a Detox element (see `view-matching`). */
async function locateByXpath(
  plugin: DetoxXcuitestPlugin,
  driver: ExternalDriver,
  selector: string,
  multiple: boolean,
  parentId?: string,
): Promise<string[]> {
  const matches: Matches = (predicate) => viewsMatching(plugin, predicate);
  let refs: ElementRef[] = [];
  // Why nothing was found although views were selected: the app and its XML may still settle within the wait
  let problem: Error | undefined;
  // The last XML and what the expression selected in it: while the XML does not change, it is neither parsed nor evaluated again
  let last: {xml: string; hierarchy: Hierarchy; context?: number; views: ViewNode[]} | undefined;
  await waitForCondition(
    async () => {
      problem = undefined;
      const xml = await plugin._viewHierarchyXml();
      const hierarchy = last?.xml === xml ? last.hierarchy : Hierarchy.parse(xml);
      let context: ViewNode | undefined;
      if (parentId !== undefined) {
        const parent = plugin._elements.require(parentId);
        const answer = await plugin._invoke(actionInvocation(parent, 'getAttributes'), {element: true});
        const found = await viewOfElement(
          hierarchy,
          parent.predicate,
          Array.isArray(answer.elements) ? (answer.elements[0] ?? {}) : answer,
          matches,
        );
        if (found instanceof Error) {
          problem = found;
          return false;
        }
        context = found;
      }
      const views =
        last?.xml === xml && last.context === context?.index
          ? last.views
          : await plugin._xpath.select(hierarchy, selector, context);
      last = {xml, hierarchy, context: context?.index, views};
      ({refs, problem} = await toRefs(hierarchy, views, multiple ? Infinity : 1, matches));
      return refs.length > 0;
    },
    {waitMs: (driver as {implicitWaitMs?: number}).implicitWaitMs ?? 0, intervalMs: POLL_INTERVAL_MS},
  ).catch((err) => {
    if (!(err instanceof ConditionUnmetError)) {
      throw err;
    }
  });
  if (refs.length === 0 && problem) {
    throw problem;
  }
  return refs.map((ref) => plugin._elements.add(ref));
}

/** Detox's attributes of the views a matcher finds (all matches, in Detox's order). */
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
