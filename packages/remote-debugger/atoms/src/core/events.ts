/** Arguments used to construct a mouse or pointer event. */
export interface MouseArgs {
  clientX: number;
  clientY: number;
  button: number;
  altKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  relatedTarget: Element | null;
}

/** Arguments used to construct a keyboard event. */
export interface KeyboardArgs {
  keyCode: number;
  charCode: number;
  /** Standard `KeyboardEvent.key` value, e.g. '7' or 'ArrowLeft'; 'Unidentified' if unknown. */
  key: string;
  /** Standard `KeyboardEvent.code` value, e.g. 'Digit7' or 'ArrowLeft'; '' if unknown. */
  code: string;
  altKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/** The union of argument types accepted when firing an event via `fire`. */
export type EventArgs = MouseArgs | KeyboardArgs;

type EventTarget_ = Element | Window;

/**
 * Factory for event objects of a specific type. Overriding `toString` (via the `type` field) to
 * return the unique type string improves debugging and allows event types to be used as keys in
 * plain objects without collisions.
 */
export class EventFactory {
  readonly type: string;
  protected bubbles: boolean;
  protected cancelable: boolean;

  constructor(type: string, bubbles: boolean, cancelable: boolean) {
    this.type = type;
    this.bubbles = bubbles;
    this.cancelable = cancelable;
  }

  create(target: EventTarget_, _args?: EventArgs): Event {
    const doc = 'ownerDocument' in target ? target.ownerDocument : target.document;
    const event = doc.createEvent('HTMLEvents');
    event.initEvent(this.type, this.bubbles, this.cancelable);
    return event;
  }

  toString(): string {
    return this.type;
  }
}

class MouseEventFactory extends EventFactory {
  override create(target: EventTarget_, opt_args?: EventArgs): Event {
    const args = opt_args as MouseArgs;
    const doc = 'ownerDocument' in target ? target.ownerDocument : target.document;
    // not `window.MouseEvent`, which pages can replace
    const {constructor} = Object.getPrototypeOf(doc.createEvent('MouseEvents'));
    return new (constructor as typeof MouseEvent)(this.type, {
      bubbles: this.bubbles,
      cancelable: this.cancelable,
      composed: true,
      view: doc.defaultView,
      detail: 1,
      // screen coordinates are not strictly right, but keep relative positions
      screenX: args.clientX,
      screenY: args.clientY,
      clientX: args.clientX,
      clientY: args.clientY,
      ctrlKey: args.ctrlKey,
      altKey: args.altKey,
      shiftKey: args.shiftKey,
      metaKey: args.metaKey,
      button: args.button,
      relatedTarget: args.relatedTarget,
    });
  }
}

class PointerEventFactory extends EventFactory {
  override create(target: EventTarget_, opt_args?: EventArgs): Event {
    const args = opt_args as MouseArgs;
    const doc = 'ownerDocument' in target ? target.ownerDocument : target.document;
    const view = doc.defaultView as Window & typeof globalThis;
    return new view.PointerEvent(this.type, {
      bubbles: this.bubbles,
      cancelable: this.cancelable,
      composed: true,
      view,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      button: args.button,
      // the buttons held down, as a bit mask
      buttons: this.type === 'pointerdown' ? 1 : 0,
      screenX: args.clientX,
      screenY: args.clientY,
      clientX: args.clientX,
      clientY: args.clientY,
      ctrlKey: args.ctrlKey,
      altKey: args.altKey,
      shiftKey: args.shiftKey,
      metaKey: args.metaKey,
    });
  }
}

class KeyboardEventFactory extends EventFactory {
  override create(target: EventTarget_, opt_args?: EventArgs): Event {
    const args = opt_args as KeyboardArgs;
    const doc = 'ownerDocument' in target ? target.ownerDocument : target.document;
    const event = doc.createEvent('Events') as Event & {
      altKey?: boolean;
      ctrlKey?: boolean;
      metaKey?: boolean;
      shiftKey?: boolean;
      keyCode?: number;
      charCode?: number;
      key?: string;
      code?: string;
    };
    event.initEvent(this.type, this.bubbles, this.cancelable);
    event.altKey = args.altKey;
    event.ctrlKey = args.ctrlKey;
    event.metaKey = args.metaKey;
    event.shiftKey = args.shiftKey;
    event.keyCode = args.charCode || args.keyCode;
    event.charCode = this.type === 'keypress' ? event.keyCode : 0;
    event.key = args.key;
    event.code = args.code;
    return event;
  }
}

class TouchEventFactory extends EventFactory {
  override create(): Event {
    // The constructor, not `initTouchEvent()`, which requires a genuine `TouchList`.
    return new TouchEvent(this.type, {bubbles: this.bubbles, cancelable: this.cancelable});
  }
}

/**
 * The types of events this module supports firing.
 * @see http://en.wikipedia.org/wiki/DOM_events
 */
export type EventTypeValue = EventFactory;

/** The named events this module can fire, each mapped to the `EventFactory` that creates it. */
export const EventType = {
  BLUR: new EventFactory('blur', false, false),
  CHANGE: new EventFactory('change', true, false),
  FOCUS: new EventFactory('focus', false, false),
  INPUT: new EventFactory('input', true, false),
  SUBMIT: new EventFactory('submit', true, true),
  TEXTINPUT: new EventFactory('textInput', true, true),

  // Mouse events.
  CLICK: new MouseEventFactory('click', true, true),
  MOUSEDOWN: new MouseEventFactory('mousedown', true, true),
  MOUSEMOVE: new MouseEventFactory('mousemove', true, false),
  MOUSEOUT: new MouseEventFactory('mouseout', true, true),
  MOUSEOVER: new MouseEventFactory('mouseover', true, true),
  MOUSEUP: new MouseEventFactory('mouseup', true, true),

  // Pointer events.
  POINTERDOWN: new PointerEventFactory('pointerdown', true, true),
  POINTERUP: new PointerEventFactory('pointerup', true, true),

  // Keyboard events.
  KEYDOWN: new KeyboardEventFactory('keydown', true, true),
  KEYPRESS: new KeyboardEventFactory('keypress', true, true),
  KEYUP: new KeyboardEventFactory('keyup', true, true),

  // Touch events.
  TOUCHEND: new TouchEventFactory('touchend', true, true),
  TOUCHSTART: new TouchEventFactory('touchstart', true, true),
};

/**
 * Fires a named event on a particular element.
 * @return Whether the event fired successfully or was cancelled.
 */
export function fire(target: EventTarget_, type: EventFactory, opt_args?: EventArgs): boolean {
  return target.dispatchEvent(type.create(target, opt_args));
}
