import type {ExternalDriver} from '@appium/types';
import {errors} from 'appium/driver.js';
import {util} from 'appium/support.js';
import {ConditionUnmetError, waitForCondition} from 'asyncbox';

import {countMatches, type DetoxPredicate, locatorToPredicate, matchesInvocation} from '../elements.js';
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
  if (count === 0 && parentId !== undefined) {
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
