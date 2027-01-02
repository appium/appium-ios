/** Validates a W3C Actions payload and splits it into ticks. https://w3c.github.io/webdriver/#actions */
import {BotError, ErrorCode} from '../../core/error.js';

export type PointerType = 'mouse' | 'pen' | 'touch';

/** Where the `x`/`y` of a move or scroll count from. */
export type Origin = 'viewport' | 'pointer' | Element;

/** The optional `PointerEvent` properties of a pointer action. */
export interface PointerProperties {
  width?: number;
  height?: number;
  pressure?: number;
  tangentialPressure?: number;
  tiltX?: number;
  tiltY?: number;
  twist?: number;
  altitudeAngle?: number;
  azimuthAngle?: number;
}

export type Action =
  | {type: 'pause'; duration: number}
  | {type: 'keyDown' | 'keyUp'; value: string}
  | {type: 'pointerDown' | 'pointerUp'; button: number; properties: PointerProperties}
  // without a `duration` they take as long as their tick
  | {type: 'pointerMove'; x: number; y: number; duration?: number; origin: Origin; properties: PointerProperties}
  | {type: 'pointerCancel'}
  | {type: 'scroll'; x: number; y: number; deltaX: number; deltaY: number; duration?: number; origin: Origin};

export type SourceType = 'none' | 'key' | 'pointer' | 'wheel';

/** One action of one input source. */
export interface SourceAction {
  id: string;
  sourceType: SourceType;
  pointerType: PointerType;
  action: Action;
}

const ACTION_TYPES: Record<SourceType, string[]> = {
  none: ['pause'],
  key: ['pause', 'keyDown', 'keyUp'],
  pointer: ['pause', 'pointerDown', 'pointerUp', 'pointerMove', 'pointerCancel'],
  wheel: ['pause', 'scroll'],
};

/** The ranges of the W3C pointer properties, and whether they are integers. */
const POINTER_PROPERTIES: Record<keyof PointerProperties, [min: number, max: number, integer?: boolean]> = {
  width: [0, Infinity],
  height: [0, Infinity],
  pressure: [0, 1],
  tangentialPressure: [-1, 1],
  tiltX: [-90, 90, true],
  tiltY: [-90, 90, true],
  twist: [0, 359, true],
  altitudeAngle: [0, Math.PI / 2],
  azimuthAngle: [0, 2 * Math.PI],
};

/**
 * Parses the whole payload before anything is dispatched.
 * @return Ticks: the i-th one holds the i-th action of every source which has one.
 * @throws {BotError} `invalid argument`
 */
export function parseActions(payload: unknown): SourceAction[][] {
  check(Array.isArray(payload), 'actions must be an array');
  const ids: string[] = [];
  const ticks: SourceAction[][] = [];
  for (const source of payload as unknown[]) {
    check(isObject(source), 'Every input source must be an object');
    const {type, id, actions, parameters} = source as Record<string, unknown>;
    check(typeof type === 'string' && Object.hasOwn(ACTION_TYPES, type), `Unknown input source type '${type}'`);
    check(typeof id === 'string', 'Every input source must have a string id');
    check(!ids.includes(id as string), `Duplicate input source id '${id}'`);
    ids.push(id as string);
    check(Array.isArray(actions), `actions of the input source '${id}' must be an array`);
    const sourceType = type as SourceType;
    const pointerType = sourceType === 'pointer' ? parsePointerType(parameters) : 'mouse';
    (actions as unknown[]).forEach((item, index) => {
      (ticks[index] ??= []).push({
        id: id as string,
        sourceType,
        pointerType,
        action: parseAction(item, sourceType),
      });
    });
  }
  return ticks;
}

/** How long a tick lasts: the longest duration of its actions. */
export function getTickDuration(tick: SourceAction[]): number {
  return Math.max(0, ...tick.map(({action}) => ('duration' in action ? (action.duration ?? 0) : 0)));
}

function parsePointerType(parameters: unknown): PointerType {
  check(parameters === undefined || isObject(parameters), 'parameters must be an object');
  const pointerType = (parameters as Record<string, unknown> | undefined)?.pointerType ?? 'mouse';
  check(['mouse', 'pen', 'touch'].includes(pointerType as string), `Unknown pointerType '${pointerType}'`);
  return pointerType as PointerType;
}

function parseAction(item: unknown, sourceType: SourceType): Action {
  check(isObject(item), 'Every action must be an object');
  const raw = item as Record<string, unknown>;
  const type = raw.type as Action['type'];
  check(ACTION_TYPES[sourceType].includes(type), `Unknown action type '${type}' of a '${sourceType}' input source`);
  switch (type) {
    case 'pause':
      return {type, duration: parseDuration(raw) ?? 0};
    case 'keyDown':
    case 'keyUp': {
      const {value} = raw;
      check(typeof value === 'string' && isGrapheme(value), `The value of ${type} must be a single character`);
      return {type, value: value as string};
    }
    case 'pointerDown':
    case 'pointerUp': {
      const button = raw.button ?? 0;
      check(Number.isInteger(button) && (button as number) >= 0, 'button must be a non-negative integer');
      return {type, button: button as number, properties: parsePointerProperties(raw)};
    }
    case 'pointerMove':
      return {
        type,
        x: parseNumber(raw, 'x'),
        y: parseNumber(raw, 'y'),
        duration: parseDuration(raw),
        origin: parseOrigin(raw.origin, ['viewport', 'pointer']),
        properties: parsePointerProperties(raw),
      };
    case 'scroll':
      return {
        type,
        x: parseInteger(raw, 'x'),
        y: parseInteger(raw, 'y'),
        deltaX: parseInteger(raw, 'deltaX'),
        deltaY: parseInteger(raw, 'deltaY'),
        duration: parseDuration(raw),
        origin: parseOrigin(raw.origin, ['viewport']),
      };
    default:
      return {type: 'pointerCancel'};
  }
}

function parseNumber(raw: Record<string, unknown>, name: string): number {
  check(Number.isFinite(raw[name]), `${name} must be a number`);
  return raw[name] as number;
}

function parseInteger(raw: Record<string, unknown>, name: string): number {
  check(Number.isInteger(raw[name]), `${name} must be an integer`);
  return raw[name] as number;
}

function parseDuration(raw: Record<string, unknown>): number | undefined {
  if (raw.duration === undefined) {
    return undefined;
  }
  const duration = parseInteger(raw, 'duration');
  check(duration >= 0, 'duration must not be negative');
  return duration;
}

function parsePointerProperties(raw: Record<string, unknown>): PointerProperties {
  const properties: PointerProperties = {};
  for (const [name, [min, max, integer]] of Object.entries(POINTER_PROPERTIES)) {
    if (raw[name] !== undefined) {
      const value = parseNumber(raw, name);
      check(value >= min && value <= max, `${name} must be from ${min} to ${max}`);
      check(!integer || Number.isInteger(value), `${name} must be an integer`);
      properties[name as keyof PointerProperties] = value;
    }
  }
  return properties;
}

function parseOrigin(origin: unknown, names: string[]): Origin {
  if (origin === undefined) {
    return 'viewport';
  }
  const isElementOrigin = isObject(origin) && (origin as Node).nodeType === Node.ELEMENT_NODE;
  check(isElementOrigin || names.includes(origin as string), `Unknown origin '${origin}'`);
  return origin as Origin;
}

function isGrapheme(value: string): boolean {
  return [...new Intl.Segmenter().segment(value)].length === 1;
}

function isObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function check(condition: boolean, message: string): void {
  if (!condition) {
    throw new BotError(ErrorCode.INVALID_ARGUMENT, message);
  }
}
