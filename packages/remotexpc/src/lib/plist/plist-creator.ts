/**
 * Creates an XML plist string from a JavaScript object
 * @param obj - The JavaScript object to convert
 * @returns - XML plist string
 */
import type {PlistDictionary, PlistValue} from '../types.js';
import {escapeXml} from './utils.js';

const INT64_MIN = -(2n ** 63n);
const UINT64_MAX = 2n ** 64n - 1n;
const MAX_DATE_YEAR = 9999;

/**
 * Whether CoreFoundation accepts the integer in an XML `<integer>` tag, which holds
 * values from INT64_MIN to UINT64_MAX.
 */
function fitsPlistInteger(value: bigint): boolean {
  return value >= INT64_MIN && value <= UINT64_MAX;
}

/**
 * Convert a JavaScript dictionary into an XML plist string.
 */
export function createPlist(obj: PlistDictionary): string {
  /**
   * Convert a plist-compatible value into its XML representation.
   *
   * Safe integers are written as `<integer>` directly. Larger integer-valued numbers within the
   * `<integer>` range go through BigInt for their exact digits, since past 2^53 `String(number)`
   * rounds them or switches to exponent notation. All other numbers, including NaN and the
   * infinities, are written as `<real>`. Dates are written as
   * `YYYY-MM-DDTHH:MM:SSZ`, the format the plist DTD requires.
   *
   * @throws {RangeError} For a bigint outside the `<integer>` range, an Invalid Date, or a date
   * after year 9999, all of which CoreFoundation rejects.
   */
  function convert(value: PlistValue): string {
    if (typeof value === 'number') {
      if (Number.isSafeInteger(value)) {
        return `<integer>${value}</integer>`;
      }
      if (Number.isInteger(value) && fitsPlistInteger(BigInt(value))) {
        return `<integer>${BigInt(value)}</integer>`;
      }
      return `<real>${value}</real>`;
    }
    if (typeof value === 'bigint') {
      if (!fitsPlistInteger(value)) {
        throw new RangeError(
          `Cannot write ${value} to an XML plist: integers must be between ${INT64_MIN} and ${UINT64_MAX}`,
        );
      }
      return `<integer>${value}</integer>`;
    }
    if (typeof value === 'boolean') {
      return value ? '<true/>' : '<false/>';
    }
    if (typeof value === 'string') {
      return `<string>${escapeXml(value)}</string>`;
    }
    if (Buffer.isBuffer(value)) {
      const base64Data = value.toString('base64');
      return `<data>${base64Data}</data>`;
    }
    if (value instanceof Date) {
      if (Number.isNaN(value.getTime())) {
        throw new RangeError('Cannot write an Invalid Date to an XML plist');
      }
      if (value.getUTCFullYear() > MAX_DATE_YEAR) {
        throw new RangeError(
          `Cannot write ${value.toISOString()} to an XML plist: years after ${MAX_DATE_YEAR} are not supported`,
        );
      }
      return `<date>${value.toISOString().replace(/\.\d{3}Z$/, 'Z')}</date>`;
    }
    if (Array.isArray(value)) {
      return `<array>${value.map((item) => convert(item)).join('')}</array>`;
    }
    if (typeof value === 'object' && value !== null) {
      const entries = Object.entries(value)
        .map(([k, v]) => `<key>${escapeXml(k)}</key>${convert(v)}`)
        .join('');
      return `<dict>${entries}</dict>`;
    }
    return '<string></string>';
  }

  const body = Object.entries(obj)
    .map(([key, val]) => `<key>${escapeXml(key)}</key>${convert(val)}`)
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" 
"http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>${body}</dict>
</plist>`;
}
