import {errors, promoteAppiumOptionsForObject} from 'appium/driver.js';

export const DETOX_CAP = 'appium:detox';
const PROCESS_ARGUMENTS_CAP = 'appium:processArguments';
const UDID_CAP = 'appium:udid';

const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
const KNOWN_OPTION_KEYS = ['connectTimeout', 'port', 'frameworkPath', 'syncSettings'];

export interface SyncSettings {
  maxTimerWait?: number;
  blacklistURLs?: string[];
  disabled?: boolean;
}

export interface DetoxOptions {
  connectTimeout: number;
  port: number;
  frameworkPath?: string;
  syncSettings?: SyncSettings;
}

export interface ProcessArguments {
  args?: string[];
  env?: Record<string, string>;
}

type CapsRecord = Record<string, any>;

export interface W3CCapsLike {
  alwaysMatch?: CapsRecord;
  firstMatch?: CapsRecord[];
  [key: string]: any;
}

export interface DetoxCapsExtraction {
  /** Present only when the `appium:detox` capability was requested. */
  options?: DetoxOptions;
  /** `appium:udid` of the requested session, if any. */
  udid?: string;
  /** Copy of the input without `appium:detox` (and with `appium:options` promoted where needed). */
  caps: W3CCapsLike;
  /** Entry that carried the capability: `'alwaysMatch'` or an index into `firstMatch`. */
  source?: 'alwaysMatch' | number;
}

/** Validates the value of `appium:detox` (`true` or an object) and applies defaults. */
export function parseDetoxOptions(raw: unknown): DetoxOptions {
  if (raw === true) {
    return {connectTimeout: DEFAULT_CONNECT_TIMEOUT_MS, port: 0};
  }
  if (!isPlainObject(raw)) {
    throw new errors.InvalidArgumentError(`'${DETOX_CAP}' must be true or an object`);
  }
  const unknownKeys = Object.keys(raw).filter((k) => !KNOWN_OPTION_KEYS.includes(k));
  if (unknownKeys.length > 0) {
    throw new errors.InvalidArgumentError(
      `Unknown '${DETOX_CAP}' option(s): ${unknownKeys.join(', ')}. Known options: ${KNOWN_OPTION_KEYS.join(', ')}`,
    );
  }
  const {connectTimeout = DEFAULT_CONNECT_TIMEOUT_MS, port = 0, frameworkPath, syncSettings} = raw;
  assertInteger('connectTimeout', connectTimeout, 1);
  assertInteger('port', port, 0, 65535);
  if (frameworkPath !== undefined && (typeof frameworkPath !== 'string' || !frameworkPath)) {
    throw new errors.InvalidArgumentError(`'${DETOX_CAP}.frameworkPath' must be a non-empty string`);
  }
  return {
    connectTimeout,
    port,
    ...(frameworkPath === undefined ? {} : {frameworkPath}),
    ...(syncSettings === undefined ? {} : {syncSettings: parseSyncSettings(syncSettings)}),
  };
}

/**
 * Finds `appium:detox` in `alwaysMatch` / `firstMatch` (also inside `appium:options`) and strips it,
 * so the driver does not warn about an unrecognized capability.
 */
export function extractDetoxCaps(w3c: W3CCapsLike): DetoxCapsExtraction {
  if (!isPlainObject(w3c)) {
    return {caps: w3c};
  }
  const caps = structuredClone(w3c);
  const entries: [DetoxCapsExtraction['source'], CapsRecord][] = [];
  if (isPlainObject(caps.alwaysMatch)) {
    caps.alwaysMatch = promoteAppiumOptionsForObject(caps.alwaysMatch);
    entries.push(['alwaysMatch', caps.alwaysMatch]);
  }
  if (Array.isArray(caps.firstMatch)) {
    caps.firstMatch = caps.firstMatch.map((e: CapsRecord) => (isPlainObject(e) ? promoteAppiumOptionsForObject(e) : e));
    caps.firstMatch.forEach((e: CapsRecord, i: number) => isPlainObject(e) && entries.push([i, e]));
  }

  let options: DetoxOptions | undefined;
  let source: DetoxCapsExtraction['source'];
  let udid: string | undefined;
  for (const [entrySource, entry] of entries) {
    if (udid === undefined && typeof entry[UDID_CAP] === 'string') {
      udid = entry[UDID_CAP];
    }
    if (!(DETOX_CAP in entry)) {
      continue;
    }
    if (options === undefined) {
      options = parseDetoxOptions(entry[DETOX_CAP]);
      source = entrySource;
    }
    delete entry[DETOX_CAP];
  }
  return {options, udid, caps, source};
}

/** Merges extra launch arguments/env into `appium:processArguments` of the entry that carried the capability. */
export function mergeProcessArguments(
  caps: W3CCapsLike,
  source: NonNullable<DetoxCapsExtraction['source']>,
  extra: ProcessArguments,
): W3CCapsLike {
  const result = structuredClone(caps);
  const target = source === 'alwaysMatch' ? result.alwaysMatch : result.firstMatch?.[source];
  if (!isPlainObject(target)) {
    throw new errors.InvalidArgumentError(`Cannot find the capability set that requested '${DETOX_CAP}'`);
  }
  if (source !== 'alwaysMatch' && isPlainObject(result.alwaysMatch) && PROCESS_ARGUMENTS_CAP in result.alwaysMatch) {
    throw new errors.InvalidArgumentError(
      `'${PROCESS_ARGUMENTS_CAP}' is in alwaysMatch, so '${DETOX_CAP}' must be in alwaysMatch too`,
    );
  }
  const current: ProcessArguments = isPlainObject(target[PROCESS_ARGUMENTS_CAP]) ? target[PROCESS_ARGUMENTS_CAP] : {};
  target[PROCESS_ARGUMENTS_CAP] = {
    ...current,
    args: [...(current.args ?? []), ...(extra.args ?? [])],
    env: {...current.env, ...extra.env},
  };
  return result;
}

function parseSyncSettings(raw: unknown): SyncSettings {
  if (!isPlainObject(raw)) {
    throw new errors.InvalidArgumentError(`'${DETOX_CAP}.syncSettings' must be an object`);
  }
  const {maxTimerWait, blacklistURLs, disabled, ...rest} = raw;
  if (Object.keys(rest).length > 0) {
    throw new errors.InvalidArgumentError(
      `Unknown '${DETOX_CAP}.syncSettings' option(s): ${Object.keys(rest).join(', ')}`,
    );
  }
  if (maxTimerWait !== undefined) {
    assertInteger('syncSettings.maxTimerWait', maxTimerWait, 0);
  }
  if (
    blacklistURLs !== undefined &&
    !(Array.isArray(blacklistURLs) && blacklistURLs.every((u) => typeof u === 'string'))
  ) {
    throw new errors.InvalidArgumentError(`'${DETOX_CAP}.syncSettings.blacklistURLs' must be an array of strings`);
  }
  if (disabled !== undefined && typeof disabled !== 'boolean') {
    throw new errors.InvalidArgumentError(`'${DETOX_CAP}.syncSettings.disabled' must be a boolean`);
  }
  return {
    ...(maxTimerWait === undefined ? {} : {maxTimerWait}),
    ...(blacklistURLs === undefined ? {} : {blacklistURLs}),
    ...(disabled === undefined ? {} : {disabled}),
  };
}

function assertInteger(
  name: string,
  value: unknown,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
): asserts value is number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw new errors.InvalidArgumentError(`'${DETOX_CAP}.${name}' must be an integer between ${min} and ${max}`);
  }
}

function isPlainObject(value: unknown): value is CapsRecord {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}
