import type {Element, ExternalDriver} from '@appium/types';
import {errors} from 'appium/driver.js';
import {util} from 'appium/support.js';

import {DETOX_CONTEXT} from '../constants.js';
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
  }
}

const DIRECTIONS = ['left', 'right', 'up', 'down'];
const EDGES = ['left', 'right', 'top', 'bottom'];
const SPEEDS = ['fast', 'slow'];
const DEFAULT_SWIPE_OFFSET = 0.75;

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
  if (ms !== null && ms < 0) {
    throw new errors.InvalidArgumentError("'duration' must not be negative");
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

async function perform(
  plugin: DetoxXcuitestPlugin,
  elementId: ElementArg,
  action: string,
  params: unknown[],
): Promise<null> {
  if (!plugin._inDetoxContext) {
    throw new errors.InvalidContextError(`Switch to the ${DETOX_CONTEXT} context first`);
  }
  // Validate before anything reaches the app
  const id = util.unwrapElement(elementId);
  if (typeof id !== 'string' || !id) {
    throw new errors.InvalidArgumentError(`'elementId' must be an element or its id, got ${JSON.stringify(elementId)}`);
  }
  const ref = plugin._elements.require(id);
  await plugin._invoke(actionInvocation(ref, action, ...params), {element: true});
  return null;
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
