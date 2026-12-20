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

/** A press this long is a long press (iOS's long-press recognizer needs 0.5 s), a shorter one is a tap. */
const LONG_PRESS_MS = 500;

const UNSUPPORTED =
  'In the DETOX context W3C Actions that start on an element are translated only for one touch pointer that taps or ' +
  'long-presses it: pointerMove (origin: the element), pointerDown, an optional pause, pointerUp. ' +
  'Use the mobile: detox* gestures for anything else';

interface Press {
  elementId: string;
  x: number;
  y: number;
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
  const {elementId, x, y, holdMs} = parsePress(actions as any[]);
  const long = holdMs >= LONG_PRESS_MS;
  if (x === 0 && y === 0) {
    // The element's own center (activation point), as Detox taps by default
    await (long
      ? gesture(this, next, driver, 'LongPress', {elementId, duration: holdMs})
      : this.click(next, driver, elementId));
    return null;
  }
  // W3C offsets are from the element's center, Detox's points from its top-left corner
  const {width, height} = await this.getElementRect(next, driver, elementId);
  const at = {x: width / 2 + x, y: height / 2 + y};
  await (long
    ? gesture(this, next, driver, 'LongPress', {elementId, duration: holdMs, ...at})
    : gesture(this, next, driver, 'Tap', {elementId, ...at}));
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

/** The single press the actions describe, or `unsupported operation`. */
function parsePress(sources: any[]): Press {
  if (sources.length !== 1 || sources[0]?.type !== 'pointer') {
    throw new errors.UnsupportedOperationError(UNSUPPORTED);
  }
  const [source] = sources;
  const pointerType = source.parameters?.pointerType ?? 'mouse';
  if (!['touch', 'mouse'].includes(pointerType)) {
    throw new errors.UnsupportedOperationError(UNSUPPORTED);
  }
  const list: any[] = Array.isArray(source.actions) ? source.actions : [];
  // Pauses outside the press do not change what is pressed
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
  const held = list.slice(list.indexOf(down) + 1, list.indexOf(up)).filter((a) => a?.type === 'pause');
  return {
    elementId,
    x: offset('x', move.x),
    y: offset('y', move.y),
    holdMs: held.reduce((sum, a) => sum + duration(a.duration), 0),
  };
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
