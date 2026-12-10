import {errors} from 'appium/driver.js';

import {DetoxAppDisconnectedError, DetoxRequestTimeoutError, DetoxTestFailedError} from './errors.js';

const NO_ELEMENTS = /no elements? found/i;
const NOT_VISIBLE = /\bis not visible\b/i;
const NOT_INTERACTABLE = /not (hittable|visible|interactable|enabled)/i;

/** Whether Detox reports a failed visibility expectation (the element exists but is not visible). */
export function isNotVisibleFailure(err: unknown): boolean {
  return err instanceof DetoxTestFailedError && NOT_VISIBLE.test(err.details);
}

/**
 * Maps a Detox failure to the W3C error clients expect; other errors pass through.
 * @param opts.element The failing request targets an already returned element, so "no elements" means it went stale.
 */
export function toW3CError(err: unknown, opts: {element?: boolean} = {}): unknown {
  if (err instanceof DetoxTestFailedError) {
    if (NO_ELEMENTS.test(err.details)) {
      return opts.element
        ? new errors.StaleElementReferenceError(`The element is gone from the app: ${err.details}`)
        : new errors.NoSuchElementError(err.details);
    }
    if (NOT_INTERACTABLE.test(err.details)) {
      return new errors.ElementNotInteractableError(err.details);
    }
    return new errors.UnknownError(err.details);
  }
  if (err instanceof DetoxRequestTimeoutError) {
    return new errors.TimeoutError(err.message);
  }
  if (err instanceof DetoxAppDisconnectedError) {
    return new errors.UnknownError(err.message);
  }
  return err;
}
