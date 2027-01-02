import {isTextual} from './dom.js';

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
  /** The key was held down already. */
  repeat?: boolean;
}

/** Arguments used to construct the `input` event of a text edit. */
export interface InputArgs {
  /** Standard `InputEvent.inputType`, e.g. 'insertText'. */
  inputType: string;
  data: string | null;
}

/** The union of argument types accepted when firing an event via `fire`. */
export type EventArgs = MouseArgs | KeyboardArgs | InputArgs;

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
    const doc = getDocument(target);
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
    const doc = getDocument(target);
    const NativeMouseEvent = getNativeConstructor<typeof MouseEvent>(doc, 'MouseEvents');
    return new NativeMouseEvent(this.type, {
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
    const doc = getDocument(target);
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

class InputEventFactory extends EventFactory {
  override create(target: EventTarget_, opt_args?: EventArgs): Event {
    const args = opt_args as InputArgs | undefined;
    const doc = getDocument(target);
    const view = doc.defaultView as (Window & typeof globalThis) | null;
    const NativeEvent = getNativeConstructor<typeof Event>(doc, 'HTMLEvents');
    const NativeUIEvent = getNativeConstructor<typeof UIEvent>(doc, 'UIEvent');
    const init = {bubbles: this.bubbles, cancelable: this.cancelable, composed: true};
    // only text controls get an `InputEvent`; no `createEvent` makes one, so check the global
    if (!args || !isTextual(target as Element) || !(view?.InputEvent?.prototype instanceof NativeUIEvent)) {
      return new NativeEvent(this.type, init);
    }
    return new view.InputEvent(this.type, {...init, view, inputType: args.inputType, data: args.data});
  }
}

class KeyboardEventFactory extends EventFactory {
  override create(target: EventTarget_, opt_args?: EventArgs): Event {
    const args = opt_args as KeyboardArgs;
    const doc = getDocument(target);
    const NativeKeyboardEvent = getNativeConstructor<typeof KeyboardEvent>(doc, 'KeyboardEvent');
    const keyCode = args.charCode || args.keyCode;
    const event = new NativeKeyboardEvent(this.type, {
      bubbles: this.bubbles,
      cancelable: this.cancelable,
      composed: true,
      view: doc.defaultView,
      altKey: args.altKey,
      ctrlKey: args.ctrlKey,
      metaKey: args.metaKey,
      shiftKey: args.shiftKey,
      repeat: args.repeat,
    });
    // not given to the constructor: WebKit acts on them, e.g. submits a form or closes a dialog
    const fields = {
      key: args.key,
      code: args.code,
      keyCode,
      charCode: this.type === 'keypress' ? keyCode : 0,
      which: keyCode,
      location: getKeyLocation(args.code),
    };
    for (const [name, value] of Object.entries(fields)) {
      // enumerable and configurable, like the properties they hide
      Object.defineProperty(event, name, {value, enumerable: true, configurable: true});
    }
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
  BEFOREINPUT: new InputEventFactory('beforeinput', true, true),
  BLUR: new EventFactory('blur', false, false),
  CHANGE: new EventFactory('change', true, false),
  FOCUS: new EventFactory('focus', false, false),
  INPUT: new InputEventFactory('input', true, false),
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

function getDocument(target: EventTarget_): Document {
  return 'ownerDocument' in target ? target.ownerDocument : target.document;
}

/** The constructor of what `createEvent` makes: unlike the `window` globals, pages can't replace it. */
function getNativeConstructor<T>(doc: Document, eventInterface: string): T {
  return Object.getPrototypeOf(doc.createEvent(eventInterface)).constructor as T;
}

/** `KeyboardEvent.location` of a physical key: a left modifier, a numpad key or any other. */
function getKeyLocation(code: string): number {
  if (code.startsWith('Numpad')) {
    return 3;
  }
  return /^(Shift|Control|Alt|Meta)Left$/.test(code) ? 1 : 0;
}
