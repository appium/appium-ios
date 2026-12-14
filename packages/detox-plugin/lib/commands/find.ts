import type {ExternalDriver} from '@appium/types';
import {errors} from 'appium/driver.js';
import {util} from 'appium/support.js';
import {ConditionUnmetError, waitForCondition} from 'asyncbox';

import {countMatches, locatorToPredicate, matchesInvocation} from '../elements.js';
import type {DetoxXcuitestPlugin} from '../plugin.js';
import type {Next} from '../types.js';

/** Pause between two polls while waiting for an element (implicit wait). */
const POLL_INTERVAL_MS = 200;

declare module '../plugin.js' {
  interface DetoxXcuitestPlugin {
    findElement(next: Next, driver: ExternalDriver, strategy: string, selector: string): Promise<unknown>;
    findElements(next: Next, driver: ExternalDriver, strategy: string, selector: string): Promise<unknown[]>;
    findElementFromElement(next: Next, driver: ExternalDriver, ...args: unknown[]): Promise<unknown>;
    findElementsFromElement(next: Next, driver: ExternalDriver, ...args: unknown[]): Promise<unknown[]>;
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

/** Detox cannot pin a parent element (only match it), so searching inside one is refused in `DETOX`. */
export async function findElementFromElement(this: DetoxXcuitestPlugin, next: Next): Promise<unknown> {
  return await refuseNested(this, next);
}

/** See {@link findElementFromElement}. */
export async function findElementsFromElement(this: DetoxXcuitestPlugin, next: Next): Promise<unknown[]> {
  return await refuseNested(this, next);
}

async function refuseNested(plugin: DetoxXcuitestPlugin, next: Next): Promise<any> {
  if (!plugin._inDetoxContext) {
    return await next();
  }
  throw new errors.UnsupportedOperationError(
    'Finding elements inside another element is not supported in the DETOX context',
  );
}

/** Ids of the matching elements (all of them, or at most one); empty when none appeared in time. */
async function locate(
  plugin: DetoxXcuitestPlugin,
  driver: ExternalDriver,
  strategy: string,
  selector: string,
  multiple: boolean,
): Promise<string[]> {
  const predicate = locatorToPredicate(strategy, selector);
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
