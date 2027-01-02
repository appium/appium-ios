import {BotError, ErrorCode} from '../../core/error.js';
import * as inject from '../../core/inject.js';
import {ActionsExecutor, type Wait} from '../actions/executor.js';
import {parseActions} from '../actions/parse.js';

/**
 * Performs W3C actions. Returns the response at once if there is nothing to wait for, as a click may
 * leave the page before a promise gets awaited, else a promise of the response.
 */
export function performActions(actions: unknown): string | Promise<string> {
  let steps: Generator<Wait, void>;
  let first: IteratorResult<Wait, void>;
  try {
    // parsed first, as the executor creates the input state
    const ticks = parseActions(inject.unwrapValue(actions, document));
    steps = new ActionsExecutor().perform(ticks);
    first = steps.next();
  } catch (ex) {
    return toResponse(inject.wrapError(ex));
  }
  return first.done ? toResponse(inject.wrapResponse(null)) : finish(steps, first.value);
}

/** Releases the pressed keys and buttons, and forgets the input state. */
export function releaseActions(): string {
  try {
    new ActionsExecutor().release();
    return toResponse(inject.wrapResponse(null));
  } catch (ex) {
    return toResponse(inject.wrapError(ex));
  }
}

/** Waits between the steps and ticks, until the end or until the page goes. */
async function finish(steps: Generator<Wait, void>, first: Wait): Promise<string> {
  let onLeave!: () => void;
  const left = new Promise<true>((resolve) => (onLeave = () => resolve(true)));
  for (const event of inject.PAGE_LEAVE_EVENTS) {
    window.addEventListener(event, onLeave, true);
  }
  try {
    for (let next: IteratorResult<Wait, void> = {done: false, value: first}; !next.done; next = steps.next()) {
      const {ms, pending} = next.value;
      const elapsed = new Promise<false>((resolve) => setTimeout(resolve, ms, false));
      if (await Promise.race([elapsed, left])) {
        // nothing is lost if only waiting was left
        if (pending) {
          throw new BotError(ErrorCode.UNKNOWN_ERROR, 'The page was left before all actions were performed');
        }
        break;
      }
    }
    return toResponse(inject.wrapResponse(null));
  } catch (ex) {
    return toResponse(inject.wrapError(ex));
  } finally {
    for (const event of inject.PAGE_LEAVE_EVENTS) {
      window.removeEventListener(event, onLeave, true);
    }
  }
}

function toResponse(response: inject.ResponseObject): string {
  return JSON.stringify(response);
}
