import {readFile, realpath, rm} from 'node:fs/promises';
import path from 'node:path';

import type {ExternalDriver, Rect} from '@appium/types';
import {errors} from 'appium/driver.js';

import {actionInvocation, expectationInvocation, matchesInvocation, type ElementRef} from '../elements/index.js';
import type {DetoxXcuitestPlugin} from '../plugin.js';
import {isNotVisibleFailure, toW3CError} from '../session/index.js';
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
    getElementRect(next: Next, driver: ExternalDriver, elementId: string): Promise<Rect>;
    elementSelected(next: Next, driver: ExternalDriver, elementId: string): Promise<boolean>;
    getName(next: Next, driver: ExternalDriver, elementId: string): Promise<string>;
    getProperty(next: Next, driver: ExternalDriver, name: string, elementId: string): Promise<string | null>;
    getElementScreenshot(next: Next, driver: ExternalDriver, elementId: string): Promise<string>;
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
const SWITCH_TYPES = ['UISwitch'];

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

/** In `DETOX`, the element's frame in screen points. */
export async function getElementRect(
  this: DetoxXcuitestPlugin,
  next: Next,
  _driver: ExternalDriver,
  elementId: string,
): Promise<Rect> {
  if (!this._inDetoxContext) {
    return await next();
  }
  const {frame} = await attributesOf(this, elementId);
  const rect = {x: frame?.x, y: frame?.y, width: frame?.width, height: frame?.height};
  if (!Object.values(rect).every((n) => typeof n === 'number' && Number.isFinite(n))) {
    throw new errors.UnknownError(`Detox did not report a frame for the element '${elementId}'`);
  }
  return rect as Rect;
}

/** In `DETOX`, whether a switch is on; Detox reports no selection state for any other element. */
export async function elementSelected(
  this: DetoxXcuitestPlugin,
  next: Next,
  _driver: ExternalDriver,
  elementId: string,
): Promise<boolean> {
  if (!this._inDetoxContext) {
    return await next();
  }
  const found = await refAmong(this, elementId, SWITCH_TYPES);
  if (!found) {
    throw new errors.UnsupportedOperationError(
      `Detox reports no selection state for the element '${elementId}', only the state of a switch (UISwitch)`,
    );
  }
  // `value` is the switch's accessibility value; anything but Detox's on/off marks (a custom one) is not a state
  if (found.attrs.value !== '1' && found.attrs.value !== '0') {
    throw new errors.UnknownError(
      `Detox reported the unexpected value ${JSON.stringify(found.attrs.value)} for the switch '${elementId}'`,
    );
  }
  return found.attrs.value === '1';
}

/** In `DETOX`, the element's native class, such as `UIButton` (XCUITest reports its own element type here). */
export async function getName(
  this: DetoxXcuitestPlugin,
  next: Next,
  _driver: ExternalDriver,
  elementId: string,
): Promise<string> {
  if (!this._inDetoxContext) {
    return await next();
  }
  const {className} = await attributesOf(this, elementId);
  if (typeof className !== 'string') {
    throw new errors.UnknownError(`Detox did not report a class for the element '${elementId}'`);
  }
  return className;
}

/** In `DETOX`, the same as Get Element Attribute, as in the XCUITest driver. */
export const getProperty = getAttribute;

/** In `DETOX`, a PNG of the element as base64. The app writes the file on the simulator, which shares the host's disk. */
export async function getElementScreenshot(
  this: DetoxXcuitestPlugin,
  next: Next,
  driver: ExternalDriver,
  elementId: string,
): Promise<string> {
  if (!this._inDetoxContext) {
    return await next();
  }
  const answer = await this._invoke(actionInvocation(refOf(this, elementId), 'takeScreenshot'), {element: true});
  const file = answer.screenshotPath;
  if (typeof file !== 'string' || !file) {
    throw new errors.UnknownError('Detox did not report where it saved the element screenshot');
  }
  // The app names the file, but it is read and deleted with the host's permissions: it must be in the app's data container
  const real = await resolveInside(await this._appDataDir(driver), file);
  try {
    return (await readFile(real)).toString('base64');
  } catch (err) {
    throw new errors.UnknownError(`Could not read the element screenshot '${file}': ${(err as Error).message}`);
  } finally {
    // Cleanup must not replace the screenshot or the real error
    await rm(real, {force: true}).catch(() => {});
  }
}

/** The real path of `file` (symbolic links resolved), which must be inside `root`. */
async function resolveInside(root: string, file: string): Promise<string> {
  let real: string;
  let base: string;
  try {
    [real, base] = await Promise.all([realpath(file), realpath(root)]);
  } catch (err) {
    throw new errors.UnknownError(`Could not read the element screenshot '${file}': ${(err as Error).message}`);
  }
  const relative = path.relative(base, real);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new errors.UnknownError(`Refusing the element screenshot '${file}': it is outside the app's data container`);
  }
  return real;
}

/** Own property only, so names like `constructor` do not resolve to `Object.prototype` members. */
function ownValue(obj: Record<string, any>, key: string): any {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function refOf(plugin: DetoxXcuitestPlugin, elementId: string): ElementRef {
  return plugin._elements.require(elementId);
}

/**
 * A reference to the element that only matches text inputs, once it is known to be one: Detox taps the element before it
 * checks that, and the locator alone could meanwhile match another view (a button).
 */
async function editableRef(plugin: DetoxXcuitestPlugin, elementId: string): Promise<ElementRef> {
  const found = await refAmong(plugin, elementId, TEXT_INPUT_TYPES);
  if (!found) {
    throw new errors.InvalidElementStateError(`The element '${elementId}' is not a text input`);
  }
  return found.ref;
}

/**
 * The element as a reference that only matches views of `types` (or their subclasses) and its attributes, or `null` when it
 * is not one. Detox has no handle to compare, so the element is told from the others by its layer.
 */
async function refAmong(
  plugin: DetoxXcuitestPlugin,
  elementId: string,
  types: string[],
): Promise<{ref: ElementRef; attrs: Record<string, any>} | null> {
  const ref = refOf(plugin, elementId);
  const {layer} = await attributesOf(plugin, elementId);
  const predicate = {
    type: 'and',
    predicates: [ref.predicate, {type: 'or', predicates: types.map((value) => ({type: 'type', value}))}],
  };
  const matches = await plugin._invoke(matchesInvocation(predicate)).catch((err): Record<string, any> => {
    if (err instanceof errors.NoSuchElementError) {
      return {};
    }
    throw err;
  });
  const found: Record<string, any>[] = Array.isArray(matches.elements) ? matches.elements : [matches];
  const index = typeof layer === 'string' ? found.findIndex((match) => match.layer === layer) : -1;
  if (index < 0) {
    // Gone or replaced by another view since it was read is stale; otherwise it is not one of `types`
    const current = await attributesOf(plugin, elementId);
    if (current.layer !== layer) {
      throw new errors.StaleElementReferenceError();
    }
    return null;
  }
  return {ref: {predicate, index}, attrs: found[index]};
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
