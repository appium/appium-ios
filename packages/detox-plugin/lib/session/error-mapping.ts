import {errors} from 'appium/driver.js';

import {DetoxAppDisconnectedError, DetoxRequestTimeoutError, DetoxTestFailedError} from './errors.js';

// Detox repeats the matcher, and with it user-controlled labels, in its messages, so anchor on how each one starts
const NO_ELEMENTS = /^No elements? found\b/i;
const UNKNOWN_CLASS = /^Unknown class “/;
const INDEX_OUT_OF_BOUNDS = /^Index \d+ beyond bounds \[/i;
const NOT_VISIBLE = /^Failed expectation: TOBEVISIBLE\b[\s\S]*\), View “<[^>]*>” is not visible:/;
// The slider says `View <UISlider…> is not instance of`, the pickers `View “<UIPickerView…>” is not an instance of`
const WRONG_VIEW_TYPE =
  /^(View (“<[^>]*>”|<[^>]*>) is not (an )?instance of “|First responder “[^”]*” does not conform to “UITextInput” protocol)/;
const BAD_PICKER_OR_DATE =
  /^(Invalid component “|Picker view “<[^>]*>” does not contain value “|Incorrect date format “)/;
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
    // An index past the end means the match the id pointed at is gone, as does no match at all
    // A class the app does not have cannot match anything
    if (NO_ELEMENTS.test(err.details) || INDEX_OUT_OF_BOUNDS.test(err.details) || UNKNOWN_CLASS.test(err.details)) {
      return opts.element
        ? new errors.StaleElementReferenceError(`The element is gone from the app: ${err.details}`)
        : new errors.NoSuchElementError(err.details);
    }
    // Before the looser checks below: these messages echo the caller's value
    // A slider, picker, date picker or text action sent to another kind of view
    if (WRONG_VIEW_TYPE.test(err.details)) {
      return new errors.InvalidElementStateError(err.details);
    }
    // A column, value or date the picker rejects
    if (BAD_PICKER_OR_DATE.test(err.details)) {
      return new errors.InvalidArgumentError(err.details);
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
