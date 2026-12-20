import type {ExternalDriver} from '@appium/types';
import {errors} from 'appium/driver.js';
import {util} from 'appium/support.js';

import type {DetoxXcuitestPlugin} from '../plugin.js';
import type {Next} from '../types.js';

declare module '../plugin.js' {
  interface DetoxXcuitestPlugin {
    performActions(next: Next, driver: ExternalDriver, actions: unknown): Promise<null>;
  }
}

/**
 * In `DETOX`, W3C Actions whose pointer moves start from an element are turned into viewport coordinates (the center of the
 * visible part of the element plus the offset) and performed by WebDriverAgent, which does not know the plugin's element ids.
 * Other actions are untouched.
 */
export async function performActions(
  this: DetoxXcuitestPlugin,
  next: Next,
  driver: ExternalDriver,
  actions: unknown,
): Promise<null> {
  if (!this._inDetoxContext || !Array.isArray(actions) || !actions.some(hasElementOrigin)) {
    return (await next()) as null;
  }
  // The screen is read once, and so is each element, so every move to an element lands on the same spot
  let screen: Promise<Size> | undefined;
  const screenSize = () => (screen ??= readScreen(driver));
  const centers = new Map<string, Promise<Point>>();
  const centerOf = (elementId: string): Promise<Point> => {
    let center = centers.get(elementId);
    if (!center) {
      center = readCenter(this, next, driver, elementId, screenSize);
      centers.set(elementId, center);
    }
    return center;
  };
  const rewritten = [];
  for (const source of actions) {
    rewritten.push(
      hasElementOrigin(source)
        ? {...source, actions: await Promise.all(source.actions.map((a: any) => toViewport(a, centerOf)))}
        : source,
    );
  }
  // next() cannot take the rewritten actions, so the driver gets them directly (plugins after this one do not see the call)
  await (driver as unknown as {performActions(actions: unknown[]): Promise<void>}).performActions(rewritten);
  return null;
}

interface Point {
  x: number;
  y: number;
}

interface Size {
  width: number;
  height: number;
}

async function readScreen(driver: ExternalDriver): Promise<Size> {
  return await (driver as unknown as {getWindowSize(): Promise<Size>}).getWindowSize();
}

/** The in-view center point of the element (W3C): the floored center of the part that is on the screen. */
async function readCenter(
  plugin: DetoxXcuitestPlugin,
  next: Next,
  driver: ExternalDriver,
  elementId: string,
  screenSize: () => Promise<Size>,
): Promise<Point> {
  const {x, y, width, height} = await plugin.getElementRect(next, driver, elementId);
  const screen = await screenSize();
  const [left, right] = [Math.max(x, 0), Math.min(x + width, screen.width)];
  const [top, bottom] = [Math.max(y, 0), Math.min(y + height, screen.height)];
  if (right <= left || bottom <= top) {
    throw new errors.MoveTargetOutOfBoundsError(`The element '${elementId}' is outside of the screen`);
  }
  return {x: Math.floor((left + right) / 2), y: Math.floor((top + bottom) / 2)};
}

function isElementOrigin(action: any): boolean {
  return action?.type === 'pointerMove' && typeof action.origin === 'object' && action.origin !== null;
}

function hasElementOrigin(source: any): boolean {
  return Array.isArray(source?.actions) && source.actions.some(isElementOrigin);
}

async function toViewport(action: any, centerOf: (elementId: string) => Promise<Point>): Promise<unknown> {
  if (!isElementOrigin(action)) {
    return action;
  }
  const elementId = util.unwrapElement(action.origin);
  if (typeof elementId !== 'string' || !elementId) {
    throw new errors.InvalidArgumentError(`'origin' must be an element, got ${JSON.stringify(action.origin)}`);
  }
  const [dx, dy] = [offset('x', action.x), offset('y', action.y)];
  const center = await centerOf(elementId);
  return {...action, origin: 'viewport', x: Math.round(center.x + dx), y: Math.round(center.y + dy)};
}

function offset(name: string, value: unknown): number {
  if (value === undefined) {
    return 0;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new errors.InvalidArgumentError(`'${name}' must be a number, got ${JSON.stringify(value)}`);
  }
  return value;
}
