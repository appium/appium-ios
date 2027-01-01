/** Dispatches the ticks of a W3C Actions payload in the page. */
import {fireWheelEvent} from './events.js';
import {hitTest, resolvePoint} from './geometry.js';
import {forgetTarget, keyDown, keyUp} from './key.js';
import {getTickDuration, type Action, type SourceAction} from './parse.js';
import * as pointers from './pointer.js';
import {restoreSnapping, scrollFrom, type Unsnapped} from './scroll.js';
import {clearState, getState, type InputState, type Pointer, type Pressed} from './state.js';

/** The delay between the steps of a move or a scroll which takes time. */
const STEP_MS = 16;
/** RETURN, ENTER and SPACE. */
const ACTIVATION_KEYS = ['\uE006', '\uE007', '\n', '\r', '\uE00D', ' '];

/** A move or a scroll which takes time; `animate` gets the part done, up to 1. */
interface Animation {
  duration: number;
  animate: (progress: number) => void;
}

/** A point where time has to pass. */
export interface Wait {
  ms: number;
  /** Whether there is input left to dispatch after it. */
  pending: boolean;
}

/** Runs the ticks, yielding whenever time has to pass or the page has to catch up. */
export function* performTicks(ticks: SourceAction[][]): Generator<Wait, void> {
  const state = getState();
  for (const [index, tick] of ticks.entries()) {
    const duration = getTickDuration(tick);
    const start = performance.now();
    const left = () => duration - (performance.now() - start);
    let animations: Animation[] = [];
    for (const source of tick) {
      const animation = dispatch(state, source, duration);
      if (animation?.duration) {
        animations.push(animation);
      } else {
        animation?.animate(1);
      }
    }

    while (animations.length) {
      yield {ms: Math.min(STEP_MS, Math.max(0, left())), pending: true};
      const elapsed = performance.now() - start;
      for (const animation of animations) {
        animation.animate(Math.min(1, elapsed / animation.duration));
      }
      animations = animations.filter((animation) => animation.duration > elapsed);
    }

    const next = ticks.slice(index + 1).find(hasInput);
    if (left() > 0 || (next && needsTurn(tick, next))) {
      yield {ms: Math.max(0, left()), pending: !!next};
    }
  }
}

function hasInput(tick: SourceAction[]): boolean {
  return tick.some(({action}) => action.type !== 'pause');
}

/**
 * Whether the handlers of a release may defer what the `next` input relies on, e.g. rendering after
 * a click. Not between the characters of a text, as each turn takes a few milliseconds.
 */
function needsTurn(tick: SourceAction[], next: SourceAction[]): boolean {
  const pointing = next.some(({sourceType, action}) => sourceType !== 'key' && action.type !== 'pause');
  return tick.some(
    ({action}) =>
      action.type === 'pointerUp' || (action.type === 'keyUp' && (pointing || ACTIVATION_KEYS.includes(action.value))),
  );
}

/** Releases what is still pressed, in reverse order, and forgets the input state. */
export function release(): void {
  const state = getState();
  try {
    for (const input of [...state.pressed].reverse()) {
      if ('value' in input) {
        keyUp(state, input.value);
      } else {
        pointers.up(state, state.pointers[input.id], input.button);
      }
    }
  } finally {
    // also when a listener of the page threw
    clearState();
  }
}

/** Dispatches an instant action, or returns the animation of one which moves. */
function dispatch(state: InputState, source: SourceAction, tickDuration: number): Animation | undefined {
  const {id, pointerType, action} = source;
  const pointer = () => pointers.getPointer(state, id, pointerType);
  switch (action.type) {
    case 'keyDown':
      if (keyDown(state, action.value)) {
        state.pressed.push({id, value: action.value});
      }
      return;
    case 'keyUp':
      keyUp(state, action.value);
      forgetPressed(state, (input) => 'value' in input && input.value === action.value);
      return;
    case 'pointerDown':
      if (pointers.down(state, pointer(), action.button, action.properties)) {
        state.pressed.push({id, button: action.button});
      }
      forgetTarget();
      return;
    case 'pointerUp':
      pointers.up(state, pointer(), action.button, action.properties);
      forgetTarget();
      forgetPressed(state, (input) => 'button' in input && input.id === id && input.button === action.button);
      return;
    case 'pointerCancel':
      pointers.cancel(state, pointer());
      forgetPressed(state, (input) => 'button' in input && input.id === id);
      return;
    case 'pointerMove':
      return startPointerMove(state, pointer(), action, tickDuration);
    case 'scroll':
      return startScroll(state, action, tickDuration);
    default:
      return;
  }
}

function forgetPressed(state: InputState, released: (input: Pressed) => boolean): void {
  state.pressed = state.pressed.filter((input) => !released(input));
}

function startPointerMove(
  state: InputState,
  pointer: Pointer,
  action: Extract<Action, {type: 'pointerMove'}>,
  tickDuration: number,
): Animation {
  const from = {x: pointer.x, y: pointer.y};
  const to = resolvePoint(action.origin, action.x, action.y, from);
  const animate = (progress: number) =>
    pointers.move(
      state,
      pointer,
      from.x + (to.x - from.x) * progress,
      from.y + (to.y - from.y) * progress,
      action.properties,
    );
  return {duration: action.duration ?? tickDuration, animate};
}

/** Fires `wheel` events which add up to the deltas of the action, and scrolls what they may. */
function startScroll(state: InputState, action: Extract<Action, {type: 'scroll'}>, tickDuration: number): Animation {
  const point = resolvePoint(action.origin, action.x, action.y, {x: 0, y: 0});
  const unsnapped: Unsnapped[] = [];
  let sentX = 0;
  let sentY = 0;
  const animate = (progress: number) => {
    // whole pixels which add up to the exact total
    const deltaX = (progress === 1 ? action.deltaX : Math.round(action.deltaX * progress)) - sentX;
    const deltaY = (progress === 1 ? action.deltaY : Math.round(action.deltaY * progress)) - sentY;
    sentX += deltaX;
    sentY += deltaY;
    const hit = hitTest(point.x, point.y);
    if (fireWheelEvent(state, hit.target, hit, deltaX, deltaY)) {
      scrollFrom(hit.target, deltaX, deltaY, unsnapped);
    }
    if (progress === 1) {
      restoreSnapping(unsnapped);
    }
  };
  return {duration: action.duration ?? tickDuration, animate};
}
