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
 * In `DETOX`, W3C Actions whose pointer moves start from an element are turned into viewport coordinates (the element's
 * center plus the offset) and performed by WebDriverAgent, which does not know the plugin's element ids. Other actions are
 * untouched.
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
  // An element is read once, so every move to it lands on the same spot
  const centers = new Map<string, Promise<Point>>();
  const centerOf = (elementId: string): Promise<Point> => {
    let center = centers.get(elementId);
    if (!center) {
      center = readCenter(this, next, driver, elementId);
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
  await (driver as unknown as {performActions(actions: unknown[]): Promise<void>}).performActions(rewritten);
  return null;
}

interface Point {
  x: number;
  y: number;
}

async function readCenter(
  plugin: DetoxXcuitestPlugin,
  next: Next,
  driver: ExternalDriver,
  elementId: string,
): Promise<Point> {
  const {x, y, width, height} = await plugin.getElementRect(next, driver, elementId);
  return {x: x + width / 2, y: y + height / 2};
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
