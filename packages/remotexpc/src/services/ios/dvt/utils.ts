import {inspect} from 'node:util';

import {setDictionaryEntry} from '../../../lib/dictionary.js';
import {formatValue} from '../../../lib/format-error.js';
import {PlistUID} from '../../../lib/plist/plist-uid.js';
import type {PlistDictionary, PlistValue} from '../../../lib/types.js';

/** How many errors of an NSUnderlyingError chain describeNSError() includes */
const MAX_DESCRIBED_ERRORS = 5;

/**
 * Check whether a value is a non-null plain object.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Check whether an object contains all requested property keys.
 */
export function hasProperties(obj: unknown, ...props: string[]): boolean {
  return isPlainObject(obj) ? props.every((prop) => prop in obj) : false;
}

/**
 * Return the `$objects` index a UID points at, or null when the value is not a UID.
 * Binary plists yield `PlistUID`, XML plists yield `{CF$UID: n}`.
 */
export function toUidIndex(value: unknown): number | null {
  if (value instanceof PlistUID) {
    return value.value;
  }
  return isPlainObject(value) && typeof value.CF$UID === 'number' ? value.CF$UID : null;
}

/**
 * Return the `$objects` index of a value in a slot that only ever holds
 * references, such as `NS.objects` members or `$top.root`, so a plain index is accepted too.
 */
export function toRefIndex(value: unknown): number | null {
  return typeof value === 'number' ? value : toUidIndex(value);
}

/**
 * Check whether data appears to be NSKeyedArchiver payload format.
 */
export function isNSKeyedArchiverFormat(data: unknown): data is {$objects: PlistValue[]} {
  return isPlainObject(data) && Array.isArray(data.$objects) && data.$objects.length > 0;
}

/**
 * Check whether an object matches NSDictionary-style archive keys.
 */
export function isNSDictionaryFormat(obj: unknown): obj is {'NS.keys': unknown; 'NS.objects': unknown} {
  return hasProperties(obj, 'NS.keys', 'NS.objects');
}

/**
 * Check whether an object carries NSError-like marker properties.
 */
export function hasNSErrorIndicators(obj: unknown): boolean {
  if (!isPlainObject(obj)) {
    return false;
  }

  const errorProps = ['NSCode', 'NSUserInfo', 'NSDomain'];
  return errorProps.some((prop) => prop in obj);
}

/**
 * Describe an NSError for an error message: its localized description, or its domain and code followed by
 * the same for the underlying error if it has none. An error without a domain or code is printed instead.
 * Nested details are left out, because decoded objects can share references, so printing all of them could
 * produce a huge message.
 */
export function describeNSError(error: unknown): string {
  const parts: string[] = [];
  let current = error;
  while (isPlainObject(current) && parts.length < MAX_DESCRIBED_ERRORS) {
    const userInfo = isPlainObject(current.NSUserInfo) ? current.NSUserInfo : {};
    const description = userInfo.NSLocalizedDescription;
    if (typeof description === 'string' && description.trim()) {
      parts.push(description);
      break;
    }
    const {NSDomain: domain, NSCode: code} = current;
    parts.push(
      typeof domain === 'string' && code !== null && code !== undefined
        ? `${domain} error ${formatValue(code)}`
        : inspect(current, {depth: 1}),
    );
    current = userInfo.NSUnderlyingError;
  }
  return parts.join(', caused by ');
}

/**
 * Extract $objects array from NSKeyedArchiver format, returns null if invalid
 */
export function extractNSKeyedArchiverObjects(data: unknown): PlistValue[] | null {
  if (!isNSKeyedArchiverFormat(data)) {
    return null;
  }

  const objects = data.$objects;
  return objects.length > 1 ? objects : null;
}

/**
 * Extract NSDictionary from NSKeyedArchiver objects using key/value references
 */
export function extractNSDictionary(dictObj: unknown, objects: PlistValue[]): PlistDictionary {
  if (!isNSDictionaryFormat(dictObj)) {
    return {};
  }

  const keysRef = dictObj['NS.keys'];
  const valuesRef = dictObj['NS.objects'];

  if (!Array.isArray(keysRef) || !Array.isArray(valuesRef)) {
    return {};
  }

  const result: PlistDictionary = {};
  for (let i = 0; i < keysRef.length; i++) {
    const keyIndex = toRefIndex(keysRef[i]);
    const valueIndex = toRefIndex(valuesRef[i]);
    if (keyIndex === null || valueIndex === null) {
      continue;
    }
    const key = objects[keyIndex];
    if (typeof key === 'string') {
      setDictionaryEntry(result, key, objects[valueIndex]);
    }
  }

  return result;
}

/**
 * Extract strings from NSKeyedArchiver objects array as dictionary keys
 */
export function extractCapabilityStrings(objects: PlistValue[]): PlistDictionary {
  const result: PlistDictionary = {};

  // Start from index 1 because index 0 is always '$null' in NSKeyedArchiver format
  for (let i = 1; i < objects.length; i++) {
    const obj = objects[i];
    if (typeof obj === 'string' && obj !== '$null') {
      setDictionaryEntry(result, obj, true);
    }
  }

  return result;
}
