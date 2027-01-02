/** The W3C input state, kept on the page between `performActions` calls until `releaseActions`. */
import type {PointerType} from './parse.js';
import type {Unsnapped} from './scroll.js';
import type {TypingState} from './typing.js';

/** The touch contact or mouse press of a pointer. */
export interface Press {
  target: Element;
  /** Of the document of `target`, relative to the viewport of the current browsing context. */
  offsetX: number;
  offsetY: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  /** Moved further than a tap may. */
  moved: boolean;
  /** Turned into a pan, which cancels the pointer events. */
  panning: boolean;
  pointerPrevented: boolean;
  touchPrevented: boolean;
  /** Other contacts were down during this one, so it is no tap. */
  multiTouch: boolean;
  /** Scroll containers to snap again once the contact is gone. */
  unsnapped: Unsnapped[];
}

export interface Pointer {
  pointerType: PointerType;
  pointerId: number;
  /** No other contact of the same type was down when this one was pressed. */
  isPrimary: boolean;
  x: number;
  y: number;
  /** The pressed `button` numbers. */
  buttons: number[];
  /** What the pointer is over, after the frames which hold it. */
  over: Element[];
  /** What each pressed button went down on. */
  targets: Record<number, Element>;
  /** Which click of a series each pressed button belongs to. */
  clickCounts: Record<number, number>;
  press: Press | null;
}

/** An input which `releaseActions` has to undo. */
export type Pressed = {id: string} & ({value: string} | {button: number});

/** Plain data and DOM nodes only: each call runs its own copy of the code. */
export interface InputState {
  /** The values of the keys which are down. */
  pressedKeys: string[];
  typing: TypingState;
  pointers: Record<string, Pointer>;
  pressed: Pressed[];
  nextPointerId: number;
  /** Where the emulated mouse events of touch input are, as `over` of a pointer. */
  mouseOver: Element[];
  lastClick: {target: Element; time: number; x: number; y: number; count: number} | null;
}

// change the key together with the layout of the state
const STATE_KEY = '$appium_actions1';

/** The input state of the page, created on first use. */
export function getState(): InputState {
  const holder = getStateHolder();
  return (holder[STATE_KEY] ??= {
    pressedKeys: [],
    typing: {draft: null, caret: null},
    pointers: Object.create(null),
    pressed: [],
    // 1 is the mouse
    nextPointerId: 2,
    mouseOver: [],
    lastClick: null,
  });
}

/** Forgets the input state. */
export function clearState(): void {
  delete getStateHolder()[STATE_KEY];
}

/** The top document, as the input state belongs to the whole page, unless it is cross-origin. */
function getStateHolder(): Record<string, InputState | undefined> {
  let doc = document;
  try {
    doc = (window.top as Window).document;
  } catch {
    // cross-origin
  }
  return doc as unknown as Record<string, InputState | undefined>;
}
