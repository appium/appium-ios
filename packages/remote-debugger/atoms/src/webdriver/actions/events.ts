/** Constructors of the pointer, mouse, touch and wheel events of the actions. */
import {isOrphaned} from './geometry.js';
import type {KeyInput} from './key.js';
import type {PointerProperties} from './parse.js';
import type {Pointer} from './state.js';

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

export interface TouchPoint {
  id: number;
  target: Element;
  x: number;
  y: number;
}

/** Fires the events, with the modifier keys which are down. */
export class EventDispatcher {
  constructor(private readonly keys: KeyInput) {}

  /** @return false if a listener called `preventDefault`. */
  firePointer(pointer: Pointer, type: string, target: Element, point: Point, options: EventOptions = {}): boolean {
    if (isOrphaned(target)) {
      return true;
    }
    const view = getView(target);
    const buttons = getButtonMask(pointer.buttons);
    return target.dispatchEvent(
      new view.PointerEvent(type, {
        ...this.getInit(target, type, point, options),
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
  fireMouse(pointer: Pointer | null, type: string, target: Element, point: Point, options: EventOptions = {}): boolean {
    if (isOrphaned(target)) {
      return true;
    }
    const view = getView(target);
    const buttons = getButtonMask(pointer?.buttons ?? []);
    return target.dispatchEvent(
      new view.MouseEvent(type, {
        ...this.getInit(target, type, point, options),
        button: options.button ?? 0,
        buttons,
        detail: options.detail ?? 0,
      }),
    );
  }

  /** `click`, `auxclick` and `contextmenu`, which are pointer events in WebKit since Safari 18.4. */
  fireClick(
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
        ...this.getInit(target, type, point, options),
        button: options.button ?? 0,
        buttons: getButtonMask(buttons),
        detail: options.detail ?? 0,
        pointerId,
        pointerType,
      }),
    );
  }

  /** Fires a touch event of the `changed` contact, among the `active` ones. */
  fireTouch(type: string, changed: TouchPoint, active: TouchPoint[], cancelable: boolean = true): boolean {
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
        ...this.keys.getModifiers(),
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
  fireWheel(target: Element, point: Point, deltaX: number, deltaY: number): boolean {
    const view = getView(target);
    const event = new view.WheelEvent('wheel', {...this.getInit(target, 'wheel', point, {}), deltaMode: 0});
    // Only page scripts get the deltas, as WebKit of iOS 27 scrolls by itself for those of the event.
    // `0 -` avoids -0.
    const deltas = {
      deltaX,
      deltaY,
      wheelDeltaX: 0 - deltaX,
      wheelDeltaY: 0 - deltaY,
      wheelDelta: 0 - (deltaY || deltaX),
    };
    for (const [name, value] of Object.entries(deltas)) {
      Object.defineProperty(event, name, {value});
    }
    return target.dispatchEvent(event);
  }

  private getInit(target: Element, type: string, point: Point, options: EventOptions) {
    const bubbles = !NOT_BUBBLING.includes(type);
    return {
      ...this.keys.getModifiers(),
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
}

/** The `buttons` of an event. */
function getButtonMask(buttons: number[]): number {
  return buttons.reduce((mask, button) => mask | (BUTTON_MASKS[button] ?? 0), 0);
}

function getView(element: Element): Window & typeof globalThis {
  return element.ownerDocument.defaultView as Window & typeof globalThis;
}
