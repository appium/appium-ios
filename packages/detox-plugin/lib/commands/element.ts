import type {ExternalDriver} from '@appium/types';
import {errors} from 'appium/driver.js';

import {actionInvocation, expectationInvocation, matchesInvocation, type ElementRef} from '../elements.js';
import {isNotVisibleFailure, toW3CError} from '../error-mapping.js';
import type {DetoxXcuitestPlugin} from '../plugin.js';
import type {Next} from '../types.js';

declare module '../plugin.js' {
  interface DetoxXcuitestPlugin {
    click(next: Next, driver: ExternalDriver, elementId: string): Promise<null>;
    setValue(next: Next, driver: ExternalDriver, text: string | string[] | number, elementId: string): Promise<null>;
    clear(next: Next, driver: ExternalDriver, elementId: string): Promise<null>;
    getText(next: Next, driver: ExternalDriver, elementId: string): Promise<string>;
    getAttribute(next: Next, driver: ExternalDriver, name: string, elementId: string): Promise<string | null>;
    elementDisplayed(next: Next, driver: ExternalDriver, elementId: string): Promise<boolean>;
    elementEnabled(next: Next, driver: ExternalDriver, elementId: string): Promise<boolean>;
    getElementRect(next: Next, driver: ExternalDriver, elementId: string): Promise<unknown>;
    elementSelected(next: Next, driver: ExternalDriver, elementId: string): Promise<unknown>;
    getName(next: Next, driver: ExternalDriver, elementId: string): Promise<unknown>;
    getProperty(next: Next, driver: ExternalDriver, name: string, elementId: string): Promise<unknown>;
    getElementScreenshot(next: Next, driver: ExternalDriver, elementId: string): Promise<unknown>;
  }
}

/** WebDriver key codes that Detox types as `\b` (backspace, delete) and `\n` (return, enter), as XCUITest does. */
const KEY_TRANSLATIONS: Record<string, string> = {
  '\uE003': '\b',
  '\uE017': '\b',
  '\uE006': '\n',
  '\uE007': '\n',
};

/** UIKit classes whose subclasses take text (Detox matches a class and its subclasses). */
const TEXT_INPUT_TYPES = ['UITextField', 'UITextView'];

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
  text: string | string[] | number,
  elementId: string,
): Promise<null> {
  if (!this._inDetoxContext) {
    return await next();
  }
  const ref = await editableRef(this, elementId);
  await this._invoke(actionInvocation(ref, 'typeText', toDetoxKeys(text)), {element: true});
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
  await this._invoke(actionInvocation(await editableRef(this, elementId), 'clearText'), {element: true});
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
  const value = ownValue(attrs, name) ?? ownValue(attrs, ownValue(ATTRIBUTE_ALIASES, name) ?? name);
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
    // Only a failed visibility expectation means "not displayed"; anything else is a real error
    if (isNotVisibleFailure(err)) {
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

/** Element commands not mapped to Detox yet: refuse them in `DETOX` rather than let XCUITest reject the unknown id. */
function unsupported(command: string) {
  return async function (this: DetoxXcuitestPlugin, next: Next): Promise<unknown> {
    if (!this._inDetoxContext) {
      return await next();
    }
    throw new errors.UnsupportedOperationError(`'${command}' is not supported in the DETOX context yet`);
  };
}

export const getElementRect = unsupported('getElementRect');
export const elementSelected = unsupported('elementSelected');
export const getName = unsupported('getName');
export const getProperty = unsupported('getProperty');
export const getElementScreenshot = unsupported('getElementScreenshot');

/** Own property only, so names like `constructor` do not resolve to `Object.prototype` members. */
function ownValue(obj: Record<string, any>, key: string): any {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function refOf(plugin: DetoxXcuitestPlugin, elementId: string): ElementRef {
  const ref = plugin._elements.get(elementId);
  if (!ref) {
    throw new errors.NoSuchElementError(`The element '${elementId}' was not found in the DETOX context`);
  }
  return ref;
}

/**
 * A reference to the element that only matches text inputs, once it is known to be one: Detox taps the element before it
 * checks that, and the locator alone could meanwhile match another view (a button).
 */
async function editableRef(plugin: DetoxXcuitestPlugin, elementId: string): Promise<ElementRef> {
  const ref = refOf(plugin, elementId);
  const {layer} = await attributesOf(plugin, elementId);
  const predicate = {
    type: 'and',
    predicates: [ref.predicate, {type: 'or', predicates: TEXT_INPUT_TYPES.map((value) => ({type: 'type', value}))}],
  };
  const inputs = await plugin._invoke(matchesInvocation(predicate)).catch((err): Record<string, any> => {
    if (err instanceof errors.NoSuchElementError) {
      return {};
    }
    throw err;
  });
  // Detox has no handle to compare, so find the element among the text inputs by its layer
  const found: Record<string, any>[] = Array.isArray(inputs.elements) ? inputs.elements : [inputs];
  const index = typeof layer === 'string' ? found.findIndex((input) => input.layer === layer) : -1;
  if (index < 0) {
    throw new errors.InvalidElementStateError(`The element '${elementId}' is not a text input`);
  }
  return {predicate, index};
}

/** Joins the input as XCUITest does, then maps WebDriver key codes to what Detox types. */
function toDetoxKeys(input: string | string[] | number): string {
  const text = Array.isArray(input) ? input.join('') : String(input);
  return text.replace(/[\uE003\uE017\uE006\uE007]/g, (key) => KEY_TRANSLATIONS[key]);
}

async function attributesOf(plugin: DetoxXcuitestPlugin, elementId: string): Promise<Record<string, any>> {
  const res = await plugin._invoke(actionInvocation(refOf(plugin, elementId), 'getAttributes'), {element: true});
  return Array.isArray(res.elements) ? (res.elements[0] ?? {}) : res;
}
