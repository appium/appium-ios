import type {ExternalDriver} from '@appium/types';
import {errors} from 'appium/driver.js';

import {actionInvocation, expectationInvocation, type ElementRef} from '../elements.js';
import {isNoElementsFailure, toW3CError} from '../error-mapping.js';
import {DetoxTestFailedError} from '../errors.js';
import type {DetoxXcuitestPlugin} from '../plugin.js';
import type {Next} from '../types.js';

declare module '../plugin.js' {
  interface DetoxXcuitestPlugin {
    click(next: Next, driver: ExternalDriver, elementId: string): Promise<null>;
    setValue(next: Next, driver: ExternalDriver, text: string, elementId: string): Promise<null>;
    clear(next: Next, driver: ExternalDriver, elementId: string): Promise<null>;
    getText(next: Next, driver: ExternalDriver, elementId: string): Promise<string>;
    getAttribute(next: Next, driver: ExternalDriver, name: string, elementId: string): Promise<string | null>;
    elementDisplayed(next: Next, driver: ExternalDriver, elementId: string): Promise<boolean>;
    elementEnabled(next: Next, driver: ExternalDriver, elementId: string): Promise<boolean>;
  }
}

/** XCUITest attribute names that Detox reports under another name. */
const ATTRIBUTE_ALIASES: Record<string, string> = {name: 'identifier'};

/** In `DETOX`, taps the element. */
export async function click(
  this: DetoxXcuitestPlugin,
  next: Next,
  _driver: ExternalDriver,
  elementId: string,
): Promise<null> {
  if (!this._inDetoxContext) {
    return await next();
  }
  await this._invoke(actionInvocation(refOf(this, elementId), 'tap'), {element: true});
  return null;
}

/** In `DETOX`, types the text into the element (Detox focuses it first). */
export async function setValue(
  this: DetoxXcuitestPlugin,
  next: Next,
  _driver: ExternalDriver,
  text: string,
  elementId: string,
): Promise<null> {
  if (!this._inDetoxContext) {
    return await next();
  }
  await this._invoke(actionInvocation(refOf(this, elementId), 'typeText', String(text)), {element: true});
  return null;
}

/** In `DETOX`, clears the text of the element. */
export async function clear(
  this: DetoxXcuitestPlugin,
  next: Next,
  _driver: ExternalDriver,
  elementId: string,
): Promise<null> {
  if (!this._inDetoxContext) {
    return await next();
  }
  await this._invoke(actionInvocation(refOf(this, elementId), 'clearText'), {element: true});
  return null;
}

/** In `DETOX`, the element's text, falling back to its accessibility label and value. */
export async function getText(
  this: DetoxXcuitestPlugin,
  next: Next,
  _driver: ExternalDriver,
  elementId: string,
): Promise<string> {
  if (!this._inDetoxContext) {
    return await next();
  }
  const attrs = await attributesOf(this, elementId);
  return String(attrs.text ?? attrs.label ?? attrs.value ?? '');
}

/** In `DETOX`, one of Detox's element attributes as a string (`null` when the element lacks it). */
export async function getAttribute(
  this: DetoxXcuitestPlugin,
  next: Next,
  _driver: ExternalDriver,
  name: string,
  elementId: string,
): Promise<string | null> {
  if (!this._inDetoxContext) {
    return await next();
  }
  const attrs = await attributesOf(this, elementId);
  const value = attrs[name] ?? attrs[ATTRIBUTE_ALIASES[name] ?? name];
  if (value === undefined || value === null) {
    return null;
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** In `DETOX`, whether Detox considers the element visible. */
export async function elementDisplayed(
  this: DetoxXcuitestPlugin,
  next: Next,
  _driver: ExternalDriver,
  elementId: string,
): Promise<boolean> {
  if (!this._inDetoxContext) {
    return await next();
  }
  const ref = refOf(this, elementId);
  try {
    await (await this._activeDetox()).invoke(expectationInvocation(ref, 'toBeVisible'));
    return true;
  } catch (err) {
    // Any other failed expectation means the element exists but is not visible
    if (err instanceof DetoxTestFailedError && !isNoElementsFailure(err)) {
      return false;
    }
    throw toW3CError(err, {element: true});
  }
}

/** In `DETOX`, whether the element is enabled. */
export async function elementEnabled(
  this: DetoxXcuitestPlugin,
  next: Next,
  _driver: ExternalDriver,
  elementId: string,
): Promise<boolean> {
  if (!this._inDetoxContext) {
    return await next();
  }
  return (await attributesOf(this, elementId)).enabled !== false;
}

function refOf(plugin: DetoxXcuitestPlugin, elementId: string): ElementRef {
  const ref = plugin._elements.get(elementId);
  if (!ref) {
    throw new errors.NoSuchElementError(`The element '${elementId}' was not found in the DETOX context`);
  }
  return ref;
}

async function attributesOf(plugin: DetoxXcuitestPlugin, elementId: string): Promise<Record<string, any>> {
  const res = await plugin._invoke(actionInvocation(refOf(plugin, elementId), 'getAttributes'), {element: true});
  return Array.isArray(res.elements) ? (res.elements[0] ?? {}) : res;
}
