/** Constructors of the pointer, mouse, touch and wheel events of the actions. */
import {isOrphaned} from './geometry.js';
import {getModifiers} from './key.js';
import type {PointerProperties} from './parse.js';
import type {InputState, Pointer} from './state.js';

/** A point in the viewport of the document of the event target. */
export interface Point {
  x: number;
  y: number;
}

/** The `buttons` bit of each `button` number. */
const BUTTON_MASKS = [1, 4, 2, 8, 16];

const NOT_BUBBLING = ['pointerenter', 'pointerleave', 'mouseenter', 'mouseleave'];

export interface EventOptions {
  button?: number;
  detail?: number;
  relatedTarget?: Element | null;
  cancelable?: boolean;
  properties?: PointerProperties;
}

/** @return false if a listener called `preventDefault`. */
export function firePointerEvent(
  state: InputState,
  pointer: Pointer,
  type: string,
  target: Element,
  point: Point,
  options: EventOptions = {},
): boolean {
  if (isOrphaned(target)) {
    return true;
  }
  const view = getView(target);
  const buttons = getButtonMask(pointer.buttons);
  return target.dispatchEvent(
    new view.PointerEvent(type, {
      ...getInit(state, target, type, point, options),
      // -1: no button changed state
      button: options.button ?? -1,
      buttons,
      pointerId: pointer.pointerId,
      pointerType: pointer.pointerType,
      isPrimary: pointer.isPrimary,
      pressure: buttons ? 0.5 : 0,
      ...options.properties,
    }),
  );
}

/** Fires a mouse event, or `dblclick`. */
export function fireMouseEvent(
  state: InputState,
  pointer: Pointer | null,
  type: string,
  target: Element,
  point: Point,
  options: EventOptions = {},
): boolean {
  if (isOrphaned(target)) {
    return true;
  }
  const view = getView(target);
  const buttons = getButtonMask(pointer?.buttons ?? []);
  return target.dispatchEvent(
    new view.MouseEvent(type, {
      ...getInit(state, target, type, point, options),
      button: options.button ?? 0,
      buttons,
      detail: options.detail ?? 0,
    }),
  );
}

/** `click`, `auxclick` and `contextmenu`, which are pointer events in WebKit since Safari 18.4. */
export function fireClickEvent(
  state: InputState,
  {pointerId, pointerType, buttons}: Pointer,
  type: string,
  target: Element,
  point: Point,
  options: EventOptions = {},
): boolean {
  if (isOrphaned(target)) {
    return true;
  }
  const view = getView(target);
  return target.dispatchEvent(
    new view.PointerEvent(type, {
      ...getInit(state, target, type, point, options),
      button: options.button ?? 0,
      buttons: getButtonMask(buttons),
      detail: options.detail ?? 0,
      pointerId,
      pointerType,
    }),
  );
}

export interface TouchPoint {
  id: number;
  target: Element;
  x: number;
  y: number;
}

/** Fires a touch event of the `changed` contact, among the `active` ones. */
export function fireTouchEvent(
  state: InputState,
  type: string,
  changed: TouchPoint,
  active: TouchPoint[],
  cancelable: boolean = true,
): boolean {
  const {target} = changed;
  if (isOrphaned(target)) {
    return true;
  }
  const view = getView(target);
  // WebKit has no `Touch` constructor
  const doc = target.ownerDocument as unknown as {
    createTouch(...args: unknown[]): unknown;
    createTouchList(...touches: unknown[]): unknown;
  };
  const toList = (points: TouchPoint[]) =>
    doc.createTouchList(
      ...points
        .filter((point) => !isOrphaned(point.target))
        .map(({id, target: el, x, y}) => {
          const win = getView(el);
          return doc.createTouch(win, el, id, x + win.scrollX, y + win.scrollY, x, y);
        }),
    );
  return target.dispatchEvent(
    new view.TouchEvent(type, {
      ...getModifiers(state),
      bubbles: true,
      cancelable: cancelable && type !== 'touchcancel',
      composed: true,
      view,
      touches: toList(active),
      targetTouches: toList(active.filter((touch) => touch.target === target)),
      changedTouches: toList([changed]),
    } as unknown as TouchEventInit),
  );
}

/** @return false if a listener called `preventDefault`. */
export function fireWheelEvent(
  state: InputState,
  target: Element,
  point: Point,
  deltaX: number,
  deltaY: number,
): boolean {
  const view = getView(target);
  return target.dispatchEvent(
    new view.WheelEvent('wheel', {...getInit(state, target, 'wheel', point, {}), deltaX, deltaY, deltaMode: 0}),
  );
}

/** The `buttons` of an event. */
function getButtonMask(buttons: number[]): number {
  return buttons.reduce((mask, button) => mask | (BUTTON_MASKS[button] ?? 0), 0);
}

function getInit(state: InputState, target: Element, type: string, point: Point, options: EventOptions) {
  const bubbles = !NOT_BUBBLING.includes(type);
  return {
    ...getModifiers(state),
    bubbles,
    cancelable: options.cancelable ?? (bubbles && type !== 'pointercancel'),
    composed: bubbles,
    view: getView(target),
    // screen coordinates are not strictly right, but keep relative positions
    screenX: point.x,
    screenY: point.y,
    clientX: point.x,
    clientY: point.y,
    relatedTarget: options.relatedTarget ?? null,
  };
}

function getView(element: Element): Window & typeof globalThis {
  return element.ownerDocument.defaultView as Window & typeof globalThis;
}
