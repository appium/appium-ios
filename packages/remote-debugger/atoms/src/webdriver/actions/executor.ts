/** Dispatches the ticks of a W3C Actions payload in the page. */
import {EventDispatcher} from './events.js';
import {hitTest, isOrphaned, resolvePoint} from './geometry.js';
import {KeyInput} from './key.js';
import {getTickDuration, type Action, type SourceAction} from './parse.js';
import {PointerInput} from './pointer.js';
import {getScrollContainer, restoreSnapping, scrollFrom, type Unsnapped} from './scroll.js';
import {clearState, getState, type InputState, type Pointer, type Pressed} from './state.js';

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

/** Runs the actions of one atom call, against the input state of the page. */
export class ActionsExecutor {
  private readonly state = getState();
  private readonly keys = new KeyInput(this.state);
  private readonly events = new EventDispatcher(this.keys);
  private readonly pointers = new PointerInput(this.state, this.events);

  /** Runs the ticks, yielding whenever time has to pass or the page has to catch up. */
  *perform(ticks: SourceAction[][]): Generator<Wait, void> {
    // the first tick has every source
    for (const {id, sourceType, pointerType} of ticks[0] ?? []) {
      if (sourceType === 'pointer') {
        this.pointers.checkPointerType(id, pointerType);
      }
    }
    for (const [index, tick] of ticks.entries()) {
      const duration = getTickDuration(tick);
      const start = performance.now();
      const left = () => duration - (performance.now() - start);
      let animations: Animation[] = [];
      for (const source of tick) {
        const animation = this.dispatch(source, duration);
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
      if (left() > 0 || (next && this.needsTurn(tick, next))) {
        yield {ms: Math.max(0, left()), pending: !!next};
      }
    }
  }

  /** Releases what is still pressed, in reverse order, and forgets the input state. */
  release(): void {
    try {
      for (const input of [...this.state.pressed].reverse()) {
        if ('value' in input) {
          this.keys.up(input.value);
        } else {
          this.pointers.up(this.state.pointers[input.id], input.button);
        }
      }
    } finally {
      // also when a listener of the page threw
      clearState();
    }
  }

  /**
   * Whether the handlers of a release may defer what the `next` input relies on, e.g. rendering after
   * a click. Not between the characters of a text, as each turn takes a few milliseconds.
   */
  private needsTurn(tick: SourceAction[], next: SourceAction[]): boolean {
    const pointing = next.some(({sourceType, action}) => sourceType !== 'key' && action.type !== 'pause');
    return tick.some(
      ({action}) =>
        action.type === 'pointerUp' || (action.type === 'keyUp' && (pointing || this.keys.mayActivate(action.value))),
    );
  }

  /** Dispatches an instant action, or returns the animation of one which moves. */
  private dispatch(source: SourceAction, tickDuration: number): Animation | undefined {
    const {id, pointerType, action} = source;
    const pointer = () => this.pointers.getPointer(id, pointerType);
    switch (action.type) {
      case 'keyDown':
        if (this.keys.down(action.value)) {
          this.state.pressed.push({id, value: action.value});
        }
        return;
      case 'keyUp':
        this.keys.up(action.value);
        this.forgetPressed((input) => 'value' in input && input.value === action.value);
        return;
      case 'pointerDown':
        if (this.pointers.down(pointer(), action.button, action.properties)) {
          this.state.pressed.push({id, button: action.button});
        }
        this.keys.forgetTarget();
        return;
      case 'pointerUp':
        this.pointers.up(pointer(), action.button, action.properties);
        this.keys.forgetTarget();
        this.forgetPressed((input) => 'button' in input && input.id === id && input.button === action.button);
        return;
      case 'pointerCancel':
        this.pointers.cancel(pointer());
        this.forgetPressed((input) => 'button' in input && input.id === id);
        return;
      case 'pointerMove':
        return this.startPointerMove(pointer(), action, tickDuration);
      case 'scroll':
        return this.startScroll(action, tickDuration);
      default:
        return;
    }
  }

  private forgetPressed(released: (input: Pressed) => boolean): void {
    this.state.pressed = this.state.pressed.filter((input) => !released(input));
  }

  private startPointerMove(
    pointer: Pointer,
    action: Extract<Action, {type: 'pointerMove'}>,
    tickDuration: number,
  ): Animation {
    const from = {x: pointer.x, y: pointer.y};
    const to = resolvePoint(action.origin, action.x, action.y, from);
    const animate = (progress: number) =>
      this.pointers.move(
        pointer,
        from.x + (to.x - from.x) * progress,
        from.y + (to.y - from.y) * progress,
        action.properties,
      );
    return {duration: action.duration ?? tickDuration, animate};
  }

  /** Fires `wheel` events which add up to the deltas of the action, and scrolls what they may. */
  private startScroll(action: Extract<Action, {type: 'scroll'}>, tickDuration: number): Animation {
    const point = resolvePoint(action.origin, action.x, action.y, {x: 0, y: 0});
    const unsnapped: Unsnapped[] = [];
    let sentX = 0;
    let sentY = 0;
    let scroller: Element | undefined;
    const animate = (progress: number) => {
      // whole pixels which add up to the exact total
      const deltaX = (progress === 1 ? action.deltaX : Math.round(action.deltaX * progress)) - sentX;
      const deltaY = (progress === 1 ? action.deltaY : Math.round(action.deltaY * progress)) - sentY;
      sentX += deltaX;
      sentY += deltaY;
      // no event for a step without a delta, unless the action has none at all
      if (deltaX || deltaY || (progress === 1 && !action.deltaX && !action.deltaY)) {
        const hit = hitTest(point.x, point.y);
        // a gesture keeps scrolling what it started to, whatever moves under the point
        if (!scroller?.isConnected || isOrphaned(scroller)) {
          scroller = getScrollContainer(hit.target, action.deltaX, action.deltaY);
        }
        if (this.events.fireWheel(hit.target, hit, deltaX, deltaY)) {
          scrollFrom(scroller, deltaX, deltaY, unsnapped);
        }
      }
      if (progress === 1) {
        restoreSnapping(unsnapped);
      }
    };
    return {duration: action.duration ?? tickDuration, animate};
  }
}

function hasInput(tick: SourceAction[]): boolean {
  return tick.some(({action}) => action.type !== 'pause');
}
