import * as action from '../../core/action.js';
import * as inject from '../../core/inject.js';
import * as element from '../element.js';
import {getWindow, type JsonWindow} from './execute-script.js';

/** Sends key events to simulate typing on an element. */
export function type(el: unknown, keys: unknown, win?: JsonWindow): string {
  return executeActionFunction(element.type, [el, keys], win);
}

/**
 * Submits the form containing the given element.
 * @deprecated Click on a submit button or type ENTER in a text box instead.
 */
export function submit(el: unknown, win?: JsonWindow): string {
  return executeActionFunction(action.submit, [el], win);
}

/** Clears an element. */
export function clear(el: unknown, win?: JsonWindow): string {
  return executeActionFunction(action.clear, [el], win);
}

/** Clicks an element. */
export function click(el: unknown, win?: JsonWindow): string {
  return executeActionFunction(action.click, [el], win);
}

function executeActionFunction(fn: inject.AnyFunction, args: unknown[], win?: JsonWindow): string {
  let response: inject.ResponseObject;
  try {
    const targetWindow = getWindow(win);
    const unwrappedArgs = inject.unwrapValue(args, targetWindow.document) as unknown[];
    const functionResult = fn.apply(null, unwrappedArgs);
    response = inject.wrapResponse(functionResult);
  } catch (ex) {
    response = inject.wrapError(ex);
  }
  return JSON.stringify(response);
}
