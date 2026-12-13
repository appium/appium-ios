import type {Constraints, W3CCapabilities} from '@appium/types';
import {errors, promoteAppiumOptionsForObject} from 'appium/driver.js';
import {util} from 'appium/support.js';

/** Name of the capability that opts a session in. */
export const DETOX_CAP = 'appium:detox';
const PROCESS_ARGUMENTS_CAP = 'appium:processArguments';
const UDID_CAP = 'appium:udid';

const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
const KNOWN_OPTION_KEYS = ['connectTimeout', 'port', 'syncSettings'];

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

/** Extra process arguments to merge in. */
export interface ExtraProcessArguments extends ProcessArguments {
  /** Launch arguments (`flag` → value) added only when the caller's `args` do not mention the flag. */
  defaultArgs?: Record<string, string>;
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
  /** Every `appium:udid` the capability sets mention (the driver picks one of them). */
  udids: string[];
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
  const {connectTimeout = DEFAULT_CONNECT_TIMEOUT_MS, port = 0, syncSettings} = raw;
  assertInteger('connectTimeout', connectTimeout, 1);
  assertInteger('port', port, 0, 65535);
  return {
    connectTimeout,
    port,
    ...(syncSettings === undefined ? {} : {syncSettings: parseSyncSettings(syncSettings)}),
  };
}

/**
 * Finds `appium:detox` in `alwaysMatch` / `firstMatch` (also inside `appium:options`) and strips it,
 * so the driver does not warn about an unrecognized capability.
 */
export function extractDetoxCaps(w3c: W3CCaps): DetoxCapsExtraction {
  if (!util.isPlainObject(w3c)) {
    return {caps: w3c, udids: []};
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
  const udids: string[] = [];
  for (const [entrySource, entry] of entries) {
    if (typeof entry[UDID_CAP] === 'string') {
      udids.push(entry[UDID_CAP]);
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
  if (typeof source === 'number' && (caps.firstMatch?.length ?? 0) > 1) {
    // The driver picks one firstMatch entry; only alwaysMatch is guaranteed to apply
    throw new errors.InvalidArgumentError(
      `'${DETOX_CAP}' must be in alwaysMatch (or the only firstMatch entry), not one of several firstMatch entries`,
    );
  }
  return {options, udids, caps: caps as W3CCaps, source};
}

/**
 * Merges extra launch arguments/env into `appium:processArguments`.
 * Goes to the entry that carried the capability, or to every `firstMatch` candidate when
 * `alwaysMatch` requested Detox but a candidate has its own `appium:processArguments`
 * (Appium rejects the same key in both).
 */
export function mergeProcessArguments(
  caps: W3CCaps,
  source: NonNullable<DetoxCapsExtraction['source']>,
  extra: ExtraProcessArguments,
): W3CCaps {
  const result = structuredClone(caps) as LooseW3CCaps;
  const plainCandidates = (result.firstMatch ?? []).filter((e) => util.isPlainObject(e));
  let targets: CapsRecord[];
  if (source === 'alwaysMatch') {
    if (!util.isPlainObject(result.alwaysMatch)) {
      throw new errors.InvalidArgumentError(`Cannot find the capability set that requested '${DETOX_CAP}'`);
    }
    targets = plainCandidates.some((e) => PROCESS_ARGUMENTS_CAP in e) ? plainCandidates : [result.alwaysMatch];
  } else {
    const target = result.firstMatch?.[source];
    if (!util.isPlainObject(target)) {
      throw new errors.InvalidArgumentError(`Cannot find the capability set that requested '${DETOX_CAP}'`);
    }
    if (util.isPlainObject(result.alwaysMatch) && PROCESS_ARGUMENTS_CAP in result.alwaysMatch) {
      throw new errors.InvalidArgumentError(
        `'${PROCESS_ARGUMENTS_CAP}' is in alwaysMatch, so '${DETOX_CAP}' must be in alwaysMatch too`,
      );
    }
    targets = [target];
  }
  for (const target of targets) {
    const current = parseProcessArguments(target[PROCESS_ARGUMENTS_CAP]);
    const defaults = Object.entries(extra.defaultArgs ?? {})
      .filter(([flag]) => !current.args?.includes(flag))
      .flat();
    target[PROCESS_ARGUMENTS_CAP] = {
      ...current,
      args: [...(current.args ?? []), ...(extra.args ?? []), ...defaults],
      env: {...current.env, ...extra.env},
    };
  }
  return result as W3CCaps;
}

/** Validates `appium:processArguments`, which XCUITest accepts as an object or a JSON-encoded string. */
export function parseProcessArguments(raw: unknown): ProcessArguments {
  if (raw === undefined) {
    return {};
  }
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch (err) {
      throw new errors.InvalidArgumentError(`'${PROCESS_ARGUMENTS_CAP}' is not valid JSON: ${(err as Error).message}`);
    }
  }
  if (!util.isPlainObject(value)) {
    throw new errors.InvalidArgumentError(`'${PROCESS_ARGUMENTS_CAP}' must be an object or a JSON object string`);
  }
  const {args, env} = value;
  if (args !== undefined && !(Array.isArray(args) && args.every((a) => typeof a === 'string'))) {
    throw new errors.InvalidArgumentError(`'${PROCESS_ARGUMENTS_CAP}.args' must be an array of strings`);
  }
  if (env !== undefined && !util.isPlainObject(env)) {
    throw new errors.InvalidArgumentError(`'${PROCESS_ARGUMENTS_CAP}.env' must be an object`);
  }
  return value as ProcessArguments;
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
