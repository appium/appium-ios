import {errorFromW3CJsonCode, errors} from '@appium/base-driver';
import {util} from '@appium/support';

export const RESPONSE_LOG_LENGTH = 100;

/**
 * Converts a value to a best-effort JSON string for logging.
 *
 * Falls back to `String(value)` when JSON serialization returns `undefined`
 * or throws (for example, for functions, symbols, or circular structures).
 *
 * @param value - The value to stringify.
 * @param multiline - If true, formats JSON output with indentation. Defaults to false.
 * @returns A string representation suitable for logging.
 */
export function simpleStringify(value: any, multiline: boolean = false): string {
  try {
    return (multiline ? JSON.stringify(value, null, 2) : JSON.stringify(value)) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * Converts the result from a JavaScript evaluation in the remote debugger
 * into a usable format. Handles errors and serialization.
 *
 * @param res - The raw result from the remote debugger's JavaScript evaluation.
 * @returns The converted result value.
 * @throws Error if the result is undefined, has an unexpected type, or contains
 *               an error status code.
 */
export function convertJavascriptEvaluationResult(res: any): any {
  if (res === undefined) {
    throw new Error(
      `Did not get OK result from remote debugger. Result was: ${util.truncateString(simpleStringify(res), RESPONSE_LOG_LENGTH)}`,
    );
  } else if (typeof res === 'string') {
    try {
      res = JSON.parse(res);
    } catch {
      // we might get a serialized object, but we might not
      // if we get here, it is just a value
    }
  } else if ((typeof res !== 'object' && typeof res !== 'function') || res === null) {
    throw new Error(`Result has unexpected type: (${typeof res}).`);
  }

  if (util.isPlainObject(res) && Object.hasOwn(res, 'status') && res.status !== 0) {
    // we got some form of error. `value.error` is the W3C WebDriver error string (e.g. 'no
    // such element') that the atoms wrap alongside the legacy numeric status.
    const value = res.value;
    const valueIsObject = util.isPlainObject(value);
    const w3cError = valueIsObject && typeof value.error === 'string' ? value.error : errors.UnknownError.error();
    const message = valueIsObject && typeof value.message === 'string' ? value.message : String(value);
    throw errorFromW3CJsonCode(w3cError, message);
  }

  // with either have an object with a `value` property (even if `null`),
  // or a plain object
  return util.isPlainObject(res) && Object.hasOwn(res, 'value') ? res.value : res;
}
