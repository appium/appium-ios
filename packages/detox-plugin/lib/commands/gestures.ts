import type {Element, ExternalDriver} from '@appium/types';
import {errors} from 'appium/driver.js';
import {util} from 'appium/support.js';

import {DETOX_CONTEXT, MAX_PRESS_MS} from '../constants.js';
import {actionInvocation} from '../elements.js';
import type {DetoxXcuitestPlugin} from '../plugin.js';
import type {Next} from '../types.js';

type ElementArg = string | Element;

declare module '../plugin.js' {
  interface DetoxXcuitestPlugin {
    detoxSwipe(
      next: Next,
      driver: ExternalDriver,
      elementId: ElementArg,
      direction: string,
      speed?: string,
      offset?: number,
      startX?: number,
      startY?: number,
    ): Promise<null>;
    detoxScroll(
      next: Next,
      driver: ExternalDriver,
      elementId: ElementArg,
      pixels: number,
      direction?: string,
      startX?: number,
      startY?: number,
    ): Promise<null>;
    detoxScrollTo(
      next: Next,
      driver: ExternalDriver,
      elementId: ElementArg,
      edge: string,
      startX?: number,
      startY?: number,
    ): Promise<null>;
    detoxLongPress(
      next: Next,
      driver: ExternalDriver,
      elementId: ElementArg,
      duration?: number,
      x?: number,
      y?: number,
    ): Promise<null>;
    detoxMultiTap(next: Next, driver: ExternalDriver, elementId: ElementArg, times: number): Promise<null>;
    detoxPinch(
      next: Next,
      driver: ExternalDriver,
      elementId: ElementArg,
      scale: number,
      speed?: string,
      angle?: number,
    ): Promise<null>;
    detoxPinchWithAngle(
      next: Next,
      driver: ExternalDriver,
      elementId: ElementArg,
      direction: string,
      speed?: string,
      angle?: number,
    ): Promise<null>;
    detoxTapKey(next: Next, driver: ExternalDriver, elementId: ElementArg, key: string): Promise<null>;
    detoxReplaceText(next: Next, driver: ExternalDriver, elementId: ElementArg, text: string): Promise<null>;
    detoxTap(next: Next, driver: ExternalDriver, elementId: ElementArg, x: number, y: number): Promise<null>;
    detoxLongPressAndDrag(
      next: Next,
      driver: ExternalDriver,
      elementId: ElementArg,
      targetElementId: ElementArg,
      duration: number,
      startX?: number,
      startY?: number,
      endX?: number,
      endY?: number,
      speed?: string,
      holdDuration?: number,
    ): Promise<null>;
    detoxAdjustSlider(next: Next, driver: ExternalDriver, elementId: ElementArg, position: number): Promise<null>;
    detoxSetPickerColumn(
      next: Next,
      driver: ExternalDriver,
      elementId: ElementArg,
      column: number,
      value: string,
    ): Promise<null>;
    detoxSetDatePicker(next: Next, driver: ExternalDriver, elementId: ElementArg, date: string): Promise<null>;
  }
}

const DIRECTIONS = ['left', 'right', 'up', 'down'];
const EDGES = ['left', 'right', 'top', 'bottom'];
const SPEEDS = ['fast', 'slow'];
const DEFAULT_SWIPE_OFFSET = 0.75;
const DEFAULT_HOLD_DURATION = 1000;
const KEY_ACTIONS: Record<string, string> = {return: 'tapReturnKey', backspace: 'tapBackspaceKey'};

/** `mobile: detoxSwipe`: swipes across the element; `offset` and the start point are fractions (0-1) of its size. */
export async function detoxSwipe(
  this: DetoxXcuitestPlugin,
  _next: Next,
  _driver: ExternalDriver,
  elementId: ElementArg,
  direction: string,
  speed?: string,
  offset?: number,
  startX?: number,
  startY?: number,
): Promise<null> {
  return await perform(this, elementId, 'swipe', [
    oneOf('direction', direction, DIRECTIONS),
    oneOf('speed', speed ?? 'fast', SPEEDS),
    fraction('offset', offset) ?? DEFAULT_SWIPE_OFFSET,
    fraction('startX', startX),
    fraction('startY', startY),
  ]);
}

/** `mobile: detoxScroll`: scrolls the element's scroll view by `pixels`. */
export async function detoxScroll(
  this: DetoxXcuitestPlugin,
  _next: Next,
  _driver: ExternalDriver,
  elementId: ElementArg,
  pixels: number,
  direction?: string,
  startX?: number,
  startY?: number,
): Promise<null> {
  return await perform(this, elementId, 'scroll', [
    finite('pixels', pixels),
    oneOf('direction', direction ?? 'down', DIRECTIONS),
    fraction('startX', startX),
    fraction('startY', startY),
  ]);
}

/** `mobile: detoxScrollTo`: scrolls the element's scroll view to an edge. */
export async function detoxScrollTo(
  this: DetoxXcuitestPlugin,
  _next: Next,
  _driver: ExternalDriver,
  elementId: ElementArg,
  edge: string,
  startX?: number,
  startY?: number,
): Promise<null> {
  return await perform(this, elementId, 'scrollTo', [
    oneOf('edge', edge, EDGES),
    fraction('startX', startX),
    fraction('startY', startY),
  ]);
}

/** `mobile: detoxLongPress`: long-presses the element (at `x`/`y` in its coordinates, for `duration` ms). */
export async function detoxLongPress(
  this: DetoxXcuitestPlugin,
  _next: Next,
  _driver: ExternalDriver,
  elementId: ElementArg,
  duration?: number,
  x?: number,
  y?: number,
): Promise<null> {
  // A client may send an unset optional as null
  [x, y, duration] = [x ?? undefined, y ?? undefined, duration ?? undefined];
  if ((x === undefined) !== (y === undefined)) {
    throw new errors.InvalidArgumentError("'x' and 'y' must be given together");
  }
  const point = x === undefined ? null : {x: finite('x', x), y: finite('y', y)};
  const ms = duration === undefined ? null : finite('duration', duration);
  if (ms !== null && (ms < 0 || ms > MAX_PRESS_MS)) {
    throw new errors.InvalidArgumentError(`'duration' must be between 0 and ${MAX_PRESS_MS} ms`);
  }
  return await perform(this, elementId, 'longPress', [point, ms]);
}

/** `mobile: detoxMultiTap`: taps the element `times` times in a row (2 is a double tap). */
export async function detoxMultiTap(
  this: DetoxXcuitestPlugin,
  _next: Next,
  _driver: ExternalDriver,
  elementId: ElementArg,
  times: number,
): Promise<null> {
  if (!Number.isInteger(times) || times < 1) {
    throw new errors.InvalidArgumentError(`'times' must be a positive integer, got ${JSON.stringify(times)}`);
  }
  return await perform(this, elementId, 'multiTap', [times]);
}

/** `mobile: detoxPinch`: pinches the element; a `scale` below 1 zooms out, above 1 zooms in. `angle` is in radians. */
export async function detoxPinch(
  this: DetoxXcuitestPlugin,
  _next: Next,
  _driver: ExternalDriver,
  elementId: ElementArg,
  scale: number,
  speed?: string,
  angle?: number,
): Promise<null> {
  if (finite('scale', scale) <= 0) {
    throw new errors.InvalidArgumentError(`'scale' must be larger than zero, got ${scale}`);
  }
  return await perform(this, elementId, 'pinch', [
    scale,
    oneOf('speed', speed ?? 'fast', SPEEDS),
    finite('angle', angle ?? 0),
  ]);
}

/** `mobile: detoxPinchWithAngle`: pinches `inward` or `outward`; `speed` defaults to `slow` here, as in Detox. */
export async function detoxPinchWithAngle(
  this: DetoxXcuitestPlugin,
  _next: Next,
  _driver: ExternalDriver,
  elementId: ElementArg,
  direction: string,
  speed?: string,
  angle?: number,
): Promise<null> {
  return await perform(this, elementId, 'pinchWithAngle', [
    oneOf('direction', direction, ['inward', 'outward']),
    oneOf('speed', speed ?? 'slow', SPEEDS),
    finite('angle', angle ?? 0),
  ]);
}

/** `mobile: detoxTapKey`: taps the `return` or `backspace` key of the keyboard of the (focused) text input. */
export async function detoxTapKey(
  this: DetoxXcuitestPlugin,
  _next: Next,
  _driver: ExternalDriver,
  elementId: ElementArg,
  key: string,
): Promise<null> {
  return await perform(this, elementId, KEY_ACTIONS[oneOf('key', key, Object.keys(KEY_ACTIONS))], []);
}

/** `mobile: detoxReplaceText`: replaces the whole text of a text input directly (Detox may tap the field to focus it). */
export async function detoxReplaceText(
  this: DetoxXcuitestPlugin,
  _next: Next,
  _driver: ExternalDriver,
  elementId: ElementArg,
  text: string,
): Promise<null> {
  if (typeof text !== 'string') {
    throw new errors.InvalidArgumentError(`'text' must be a string, got ${JSON.stringify(text)}`);
  }
  return await perform(this, elementId, 'replaceText', [text]);
}

/** `mobile: detoxTap`: taps the element at `x`/`y` in its coordinates (a plain tap is Element Click). */
export async function detoxTap(
  this: DetoxXcuitestPlugin,
  _next: Next,
  _driver: ExternalDriver,
  elementId: ElementArg,
  x: number,
  y: number,
): Promise<null> {
  return await perform(this, elementId, 'tap', [{x: finite('x', x), y: finite('y', y)}]);
}

/**
 * `mobile: detoxLongPressAndDrag`: long-presses the element for `duration` ms, drags it onto the target element
 * and drops it after `holdDuration` ms. Positions are fractions of each element; unset means its center.
 */
export async function detoxLongPressAndDrag(
  this: DetoxXcuitestPlugin,
  _next: Next,
  _driver: ExternalDriver,
  elementId: ElementArg,
  targetElementId: ElementArg,
  duration: number,
  startX?: number,
  startY?: number,
  endX?: number,
  endY?: number,
  speed?: string,
  holdDuration?: number,
): Promise<null> {
  const ms = finite('duration', duration);
  const hold = finite('holdDuration', holdDuration ?? DEFAULT_HOLD_DURATION);
  if ([ms, hold].some((value) => value < 0 || value > MAX_PRESS_MS)) {
    throw new errors.InvalidArgumentError(`'duration' and 'holdDuration' must be between 0 and ${MAX_PRESS_MS} ms`);
  }
  return await perform(
    this,
    elementId,
    'longPress',
    [
      ms,
      fraction('startX', startX),
      fraction('startY', startY),
      fraction('endX', endX),
      fraction('endY', endY),
      oneOf('speed', speed ?? 'fast', SPEEDS),
      hold,
    ],
    targetElementId,
  );
}

/** `mobile: detoxAdjustSlider`: moves a `UISlider` to `position` (0 is the minimum, 1 the maximum). */
export async function detoxAdjustSlider(
  this: DetoxXcuitestPlugin,
  _next: Next,
  _driver: ExternalDriver,
  elementId: ElementArg,
  position: number,
): Promise<null> {
  const n = finite('position', position);
  if (n < 0 || n > 1) {
    throw new errors.InvalidArgumentError(`'position' must be between 0 and 1, got ${n}`);
  }
  return await perform(this, elementId, 'adjustSliderToPosition', [n]);
}

/** `mobile: detoxSetPickerColumn`: selects `value` (its title) in the picker wheel `column` (from 0). */
export async function detoxSetPickerColumn(
  this: DetoxXcuitestPlugin,
  _next: Next,
  _driver: ExternalDriver,
  elementId: ElementArg,
  column: number,
  value: string,
): Promise<null> {
  if (!Number.isSafeInteger(column) || column < 0) {
    throw new errors.InvalidArgumentError(`'column' must be a non-negative integer, got ${JSON.stringify(column)}`);
  }
  if (typeof value !== 'string') {
    throw new errors.InvalidArgumentError(`'value' must be a string, got ${JSON.stringify(value)}`);
  }
  return await perform(this, elementId, 'setColumnToValue', [column, value]);
}

/** `mobile: detoxSetDatePicker`: sets a `UIDatePicker` to `date`, an ISO 8601 string such as `2026-12-24T09:30:00Z`. */
export async function detoxSetDatePicker(
  this: DetoxXcuitestPlugin,
  _next: Next,
  _driver: ExternalDriver,
  elementId: ElementArg,
  date: string,
): Promise<null> {
  if (!isIso8601(date)) {
    throw new errors.InvalidArgumentError(
      `'date' must be a valid ISO 8601 date with seconds and a zone, such as 2026-12-24T09:30:00Z, got ${JSON.stringify(date)}`,
    );
  }
  // Detox drops the fraction of a second from an ISO 8601 date, which the picker does not parse
  return await perform(this, elementId, 'setDatePickerDate', [date.replace(/(T\d\d:\d\d:\d\d)\.\d+/, '$1'), 'ISO8601']);
}

const ISO_8601 = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?(?:Z|[+-](\d\d):(\d\d))$/;

/** Whether `date` is a real calendar date and time: Detox's date parser ignores trailing text and rolls 30 February over. */
function isIso8601(date: unknown): boolean {
  const m = typeof date === 'string' ? ISO_8601.exec(date) : null;
  if (!m) {
    return false;
  }
  const [year, month, day, hour, minute, second, offsetHour, offsetMinute] = m
    .slice(1)
    .map((part) => Number(part ?? 0));
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59 &&
    offsetHour <= 23 &&
    offsetMinute <= 59
  );
}

async function perform(
  plugin: DetoxXcuitestPlugin,
  elementId: ElementArg,
  action: string,
  params: unknown[],
  targetElementId?: ElementArg,
): Promise<null> {
  if (!plugin._inDetoxContext) {
    throw new errors.InvalidContextError(`Switch to the ${DETOX_CONTEXT} context first`);
  }
  // Validate before anything reaches the app
  const ref = plugin._elements.require(idOf('elementId', elementId));
  const invocation = actionInvocation(ref, action, ...params);
  if (targetElementId !== undefined) {
    // Detox reads `atIndex` of the target (its own client omits it), so any match of a locator can be the target
    const target = plugin._elements.require(idOf('targetElementId', targetElementId));
    invocation.targetElement = {predicate: target.predicate, atIndex: target.index};
  }
  await plugin._invoke(invocation, {element: true});
  return null;
}

function idOf(name: string, element: unknown): string {
  const id = util.unwrapElement(element as ElementArg);
  if (typeof id !== 'string' || !id) {
    throw new errors.InvalidArgumentError(`'${name}' must be an element or its id, got ${JSON.stringify(element)}`);
  }
  return id;
}

function oneOf(name: string, value: unknown, allowed: string[]): string {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new errors.InvalidArgumentError(
      `'${name}' must be one of ${allowed.join(', ')}, got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function finite(name: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new errors.InvalidArgumentError(`'${name}' must be a number, got ${JSON.stringify(value)}`);
  }
  return value;
}

/** An optional fraction (0-1); `null` (Detox's "not set") when absent. */
function fraction(name: string, value: unknown): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  const n = finite(name, value);
  if (n < 0 || n > 1) {
    throw new errors.InvalidArgumentError(`'${name}' must be between 0 and 1, got ${n}`);
  }
  return n;
}
