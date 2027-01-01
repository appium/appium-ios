/** Dispatches the ticks of a W3C Actions payload in the page. */
import {fireWheelEvent} from './events.js';
import {hitTest, resolvePoint} from './geometry.js';
import {keyDown, keyUp} from './key.js';
import {getTickDuration, type SourceAction} from './parse.js';
import * as pointers from './pointer.js';
import {scrollFrom} from './scroll.js';
import {clearState, getState, type InputState} from './state.js';

/** The delay between the steps of a move or a scroll which takes time. */
const STEP_MS = 16;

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

/** Runs the ticks, yielding whenever time has to pass. */
export function* performTicks(ticks: SourceAction[][]): Generator<Wait, void> {
  const state = getState();
  for (const [index, tick] of ticks.entries()) {
    const duration = getTickDuration(tick);
    const start = performance.now();
    const left = () => duration - (performance.now() - start);
    let animations: Animation[] = [];
    for (const source of tick) {
      const animation = dispatch(state, source);
      if (animation?.duration) {
        animations.push(animation);
      } else {
        animation?.animate(1);
      }
    }

    const hasInput = (later: SourceAction[]) => later.some(({action}) => action.type !== 'pause');
    while (animations.length) {
      yield {ms: Math.min(STEP_MS, Math.max(0, left())), pending: true};
      const elapsed = performance.now() - start;
      for (const animation of animations) {
        animation.animate(Math.min(1, elapsed / animation.duration));
      }
      animations = animations.filter((animation) => animation.duration > elapsed);
    }

    if (left() > 0) {
      yield {ms: left(), pending: ticks.slice(index + 1).some(hasInput)};
    }
  }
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
function dispatch(state: InputState, {id, pointerType, action}: SourceAction): Animation | undefined {
  switch (action.type) {
    case 'keyDown':
      if (keyDown(state, action.value)) {
        state.pressed.push({id, value: action.value});
      }
      return;
    case 'keyUp':
      keyUp(state, action.value);
      state.pressed = state.pressed.filter((input) => !('value' in input && input.value === action.value));
      return;
    case 'pointerDown':
      if (pointers.down(state, pointers.getPointer(state, id, pointerType), action.button, action.properties)) {
        state.pressed.push({id, button: action.button});
      }
      return;
    case 'pointerUp':
      pointers.up(state, pointers.getPointer(state, id, pointerType), action.button, action.properties);
      state.pressed = state.pressed.filter(
        (input) => !('button' in input && input.id === id && input.button === action.button),
      );
      return;
    case 'pointerCancel':
      pointers.cancel(state, pointers.getPointer(state, id, pointerType));
      state.pressed = state.pressed.filter((input) => !('button' in input && input.id === id));
      return;
    case 'pointerMove': {
      const pointer = pointers.getPointer(state, id, pointerType);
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
      return {duration: action.duration, animate};
    }
    case 'scroll': {
      const point = resolvePoint(action.origin, action.x, action.y, {x: 0, y: 0});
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
          scrollFrom(hit.target, deltaX, deltaY);
        }
      };
      return {duration: action.duration, animate};
    }
    default:
      return;
  }
}
