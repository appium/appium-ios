import type {Constraints, W3CCapabilities} from '@appium/types';
import {errors, promoteAppiumOptionsForObject} from 'appium/driver.js';
import {util} from 'appium/support.js';

/** Name of the capability that opts a session in. */
export const DETOX_CAP = 'appium:detox';
const PROCESS_ARGUMENTS_CAP = 'appium:processArguments';
const UDID_CAP = 'appium:udid';

const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
const KNOWN_OPTION_KEYS = ['connectTimeout', 'port', 'frameworkPath', 'syncSettings'];

/** Initial Detox sync settings, sent with `setSyncSettings`. */
export interface SyncSettings {
  /** Longest timer duration (ms) that Detox waits for. */
  maxTimerWait?: number;
  /** URL patterns Detox ignores when tracking network activity. */
  blacklistURLs?: string[];
  /** Turns Detox's synchronization off. */
  disabled?: boolean;
}

/** Validated `appium:detox` value with the defaults applied. */
export interface DetoxOptions {
  /** ms to wait for the app to log in. */
  connectTimeout: number;
  /** ws server port; `0` picks a free one. */
  port: number;
  /** Detox.framework (or its binary) to inject instead of the bundled one. */
  frameworkPath?: string;
  /** Sent to Detox right after the app connects. */
  syncSettings?: SyncSettings;
}

/** Shape of `appium:processArguments`. */
export interface ProcessArguments {
  /** Launch arguments. */
  args?: string[];
  /** Launch environment. */
  env?: Record<string, string>;
}

type CapsRecord = Record<string, any>;

/** W3C capabilities as `createSession` receives them. */
export type W3CCaps = W3CCapabilities<Constraints>;

/** Entries are inspected by arbitrary `appium:*` keys, which the typed capability maps do not model. */
type LooseW3CCaps = {alwaysMatch?: CapsRecord; firstMatch?: CapsRecord[]};

/** Result of {@link extractDetoxCaps}. */
export interface DetoxCapsExtraction {
  /** Present only when the `appium:detox` capability was requested. */
  options?: DetoxOptions;
  /** `appium:udid` of the requested session, if any. */
  udid?: string;
  /** Copy of the input without `appium:detox` (and with `appium:options` promoted where needed). */
  caps: W3CCaps;
  /** Entry that carried the capability: `'alwaysMatch'` or an index into `firstMatch`. */
  source?: 'alwaysMatch' | number;
}

/** Validates the value of `appium:detox` (`true` or an object) and applies defaults. */
export function parseDetoxOptions(raw: unknown): DetoxOptions {
  if (raw === true) {
    return {connectTimeout: DEFAULT_CONNECT_TIMEOUT_MS, port: 0};
  }
  if (!util.isPlainObject(raw)) {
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
export function extractDetoxCaps(w3c: W3CCaps): DetoxCapsExtraction {
  if (!util.isPlainObject(w3c)) {
    return {caps: w3c};
  }
  const caps = structuredClone(w3c) as LooseW3CCaps;
  const entries: [DetoxCapsExtraction['source'], CapsRecord][] = [];
  if (util.isPlainObject(caps.alwaysMatch)) {
    caps.alwaysMatch = promoteAppiumOptionsForObject(caps.alwaysMatch);
    entries.push(['alwaysMatch', caps.alwaysMatch]);
  }
  if (Array.isArray(caps.firstMatch)) {
    caps.firstMatch = caps.firstMatch.map((e: CapsRecord) =>
      util.isPlainObject(e) ? promoteAppiumOptionsForObject(e) : e,
    );
    caps.firstMatch.forEach((e: CapsRecord, i: number) => util.isPlainObject(e) && entries.push([i, e]));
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
  return {options, udid, caps: caps as W3CCaps, source};
}

/** Merges extra launch arguments/env into `appium:processArguments` of the entry that carried the capability. */
export function mergeProcessArguments(
  caps: W3CCaps,
  source: NonNullable<DetoxCapsExtraction['source']>,
  extra: ProcessArguments,
): W3CCaps {
  const result = structuredClone(caps) as LooseW3CCaps;
  const target = source === 'alwaysMatch' ? result.alwaysMatch : result.firstMatch?.[source];
  if (!util.isPlainObject(target)) {
    throw new errors.InvalidArgumentError(`Cannot find the capability set that requested '${DETOX_CAP}'`);
  }
  if (
    source !== 'alwaysMatch' &&
    util.isPlainObject(result.alwaysMatch) &&
    PROCESS_ARGUMENTS_CAP in result.alwaysMatch
  ) {
    throw new errors.InvalidArgumentError(
      `'${PROCESS_ARGUMENTS_CAP}' is in alwaysMatch, so '${DETOX_CAP}' must be in alwaysMatch too`,
    );
  }
  const current: ProcessArguments = util.isPlainObject(target[PROCESS_ARGUMENTS_CAP])
    ? target[PROCESS_ARGUMENTS_CAP]
    : {};
  target[PROCESS_ARGUMENTS_CAP] = {
    ...current,
    args: [...(current.args ?? []), ...(extra.args ?? [])],
    env: {...current.env, ...extra.env},
  };
  return result as W3CCaps;
}

function parseSyncSettings(raw: unknown): SyncSettings {
  if (!util.isPlainObject(raw)) {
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
