import type {ExternalDriver} from '@appium/types';
import {errors} from 'appium/driver.js';
import {util} from 'appium/support.js';
import {sleep} from 'asyncbox';

import {MAX_PRESS_MS} from '../constants.js';
import type {DetoxXcuitestPlugin} from '../plugin.js';
import type {Next} from '../types.js';

declare module '../plugin.js' {
  interface DetoxXcuitestPlugin {
    performActions(next: Next, driver: ExternalDriver, actions: unknown): Promise<null>;
  }
}

/** A press this long or longer is a long press (iOS's long-press recognizer needs 0.5 s), a shorter one is a tap. */
const LONG_PRESS_MS = 500;

const UNSUPPORTED =
  'In the DETOX context W3C Actions that start on an element are translated only for one touch pointer that taps or ' +
  'long-presses it: pointerMove (origin: the element), pointerDown, an optional pause, pointerUp. ' +
  'Use the mobile: detox* gestures for anything else';

interface Press {
  elementId: string;
  x: number;
  y: number;
  /** Ticks before the press (pauses and the move's duration) and after it. */
  beforeMs: number;
  afterMs: number;
  holdMs: number;
}

/**
 * In `DETOX`, translates a tap or long press that starts on an element to Detox. Actions without an element origin, which
 * WebDriverAgent understands, still go to it; other actions on an element cannot be translated and are refused.
 */
export async function performActions(
  this: DetoxXcuitestPlugin,
  next: Next,
  driver: ExternalDriver,
  actions: unknown,
): Promise<null> {
  if (!this._inDetoxContext || !hasElementOrigin(actions)) {
    return (await next()) as null;
  }
  const {elementId, x, y, beforeMs, afterMs, holdMs} = parsePress(actions as any[]);
  if (beforeMs > 0) {
    await sleep(beforeMs);
  }
  // W3C offsets are from the element's center, Detox's points from its top-left corner
  const {width, height} = await this.getElementRect(next, driver, elementId);
  const at = {x: width / 2 + x, y: height / 2 + y};
  await (holdMs >= LONG_PRESS_MS
    ? gesture(this, next, driver, 'LongPress', {elementId, duration: holdMs, ...at})
    : gesture(this, next, driver, 'Tap', {elementId, ...at}));
  if (afterMs > 0) {
    await sleep(afterMs);
  }
  return null;
}

/** Runs a `mobile: detox*` gesture through its public command, which also validates the arguments. */
async function gesture(
  plugin: DetoxXcuitestPlugin,
  next: Next,
  driver: ExternalDriver,
  name: 'Tap' | 'LongPress',
  args: Record<string, unknown>,
): Promise<unknown> {
  return await plugin.execute(next, driver, `mobile: detox${name}`, [args]);
}

function hasElementOrigin(actions: unknown): boolean {
  return (
    Array.isArray(actions) &&
    actions.some(
      (source) =>
        Array.isArray(source?.actions) &&
        source.actions.some((a: any) => a?.type === 'pointerMove' && typeof a.origin === 'object' && a.origin !== null),
    )
  );
}

/** A source that only waits, such as the key source Selenium's `ActionChains` sends along with the pointer. */
function isIdle(source: any): boolean {
  return (
    ['key', 'wheel', 'none'].includes(source?.type) &&
    Array.isArray(source.actions) &&
    source.actions.every((a: any) => a?.type === 'pause')
  );
}

/** The single press the actions describe, or `unsupported operation`. */
function parsePress(all: any[]): Press {
  const sources = all.filter((source) => !isIdle(source));
  if (sources.length !== 1 || sources[0]?.type !== 'pointer') {
    throw new errors.UnsupportedOperationError(UNSUPPORTED);
  }
  const [source] = sources;
  const pointerType = source.parameters?.pointerType ?? 'mouse';
  if (!['touch', 'mouse'].includes(pointerType)) {
    throw new errors.UnsupportedOperationError(UNSUPPORTED);
  }
  const list: any[] = Array.isArray(source.actions) ? source.actions : [];
  const [move, down, up, ...extra] = list.filter((a) => a?.type !== 'pause');
  if (
    move?.type !== 'pointerMove' ||
    down?.type !== 'pointerDown' ||
    up?.type !== 'pointerUp' ||
    extra.length > 0 ||
    [down, up].some((a) => (a.button ?? 0) !== 0)
  ) {
    throw new errors.UnsupportedOperationError(UNSUPPORTED);
  }
  const elementId = util.unwrapElement(move.origin);
  if (typeof elementId !== 'string' || !elementId) {
    throw new errors.InvalidArgumentError(`'origin' must be an element, got ${JSON.stringify(move.origin)}`);
  }
  const [downAt, upAt] = [list.indexOf(down), list.indexOf(up)];
  const pauses = (from: number, to: number) =>
    list.slice(from, to).reduce((sum, a) => sum + (a?.type === 'pause' ? duration(a.duration) : 0), 0);
  return {
    elementId,
    x: offset('x', move.x),
    y: offset('y', move.y),
    beforeMs: bounded(pauses(0, downAt) + duration(move.duration)),
    holdMs: bounded(pauses(downAt + 1, upAt)),
    afterMs: bounded(pauses(upAt + 1, list.length)),
  };
}

function bounded(ms: number): number {
  if (ms > MAX_PRESS_MS) {
    throw new errors.InvalidArgumentError(`Pauses must not add up to more than ${MAX_PRESS_MS} ms`);
  }
  return ms;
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

function duration(value: unknown): number {
  if (value === undefined) {
    return 0;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new errors.InvalidArgumentError(`'duration' must be a non-negative number, got ${JSON.stringify(value)}`);
  }
  return value;
}
