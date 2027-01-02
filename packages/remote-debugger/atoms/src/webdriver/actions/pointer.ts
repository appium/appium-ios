/** What mobile Safari does for mouse, pen and touch input. Pen behaves as touch. */
import {getActiveElement, isContentEditable, isEditable, isFocusable} from '../../core/dom.js';
import {BotError, ErrorCode} from '../../core/error.js';
import * as selection from '../../core/selection.js';
import {fireClickEvent, fireMouseEvent, firePointerEvent, fireTouchEvent, type TouchPoint} from './events.js';
import {getComposedPath, hitTest, isOrphaned, type Hit} from './geometry.js';
import type {PointerProperties, PointerType} from './parse.js';
import {allowsPan, restoreSnapping, scrollFrom} from './scroll.js';
import type {InputState, Pointer, Press} from './state.js';

/** How far a touch may move and still be a tap. */
const TAP_SLOP_PX = 10;
const DOUBLE_CLICK_MS = 500;
const DISABLED_CONTROLS = 'button:disabled, input:disabled, select:disabled, textarea:disabled';

/**
 * The pointer of the input source `id`, created on first use.
 * @throws {BotError} `invalid argument` if it has another `pointerType`.
 */
export function getPointer(state: InputState, id: string, pointerType: PointerType): Pointer {
  const pointer = (state.pointers[id] ??= {
    pointerType,
    pointerId: pointerType === 'mouse' ? 1 : state.nextPointerId++,
    isPrimary: true,
    x: 0,
    y: 0,
    buttons: [],
    over: null,
    targets: Object.create(null),
    press: null,
  });
  if (pointer.pointerType !== pointerType) {
    throw new BotError(ErrorCode.INVALID_ARGUMENT, `The input source '${id}' is a ${pointer.pointerType} pointer`);
  }
  return pointer;
}

/** Moves to a point of the viewport, hovering or dragging. */
export function move(
  state: InputState,
  pointer: Pointer,
  x: number,
  y: number,
  properties: PointerProperties = {},
): void {
  const moved = x !== pointer.x || y !== pointer.y;
  pointer.x = x;
  pointer.y = y;
  if (pointer.pointerType !== 'mouse') {
    // a finger does not hover
    if (moved && pointer.press) {
      drag(state, pointer, pointer.press, properties);
    }
    return;
  }

  const hit = hitTest(x, y);
  if (!moved && pointer.over === hit.target) {
    return;
  }
  hoverPointer(state, pointer, hit);
  firePointerEvent(state, pointer, 'pointermove', hit.target, hit, {properties});
  if (!pointer.press?.pointerPrevented) {
    fireMouseEvent(state, pointer, 'mousemove', hit.target, hit);
  }
}

/** @return false if the button was already pressed. */
export function down(state: InputState, pointer: Pointer, button: number, properties: PointerProperties = {}): boolean {
  if (pointer.buttons.includes(button)) {
    return false;
  }
  const hit = hitTest(pointer.x, pointer.y);
  const first = pointer.buttons.length === 0;
  pointer.buttons.push(button);
  pointer.targets[button] = hit.target;
  if (first) {
    pointer.press = {
      target: hit.target,
      offsetX: pointer.x - hit.x,
      offsetY: pointer.y - hit.y,
      startX: pointer.x,
      startY: pointer.y,
      lastX: pointer.x,
      lastY: pointer.y,
      moved: false,
      panning: false,
      pointerPrevented: false,
      touchPrevented: false,
      multiTouch: false,
      unsnapped: [],
    };
    if (pointer.pointerType !== 'mouse') {
      const others = getOtherContacts(state, pointer);
      pointer.isPrimary = !others.some((other) => other.pointerType === pointer.pointerType);
      for (const other of others) {
        pointer.press.multiTouch = true;
        (other.press as Press).multiTouch = true;
      }
    }
  }
  const press = pointer.press as Press;

  if (pointer.pointerType === 'mouse') {
    hoverPointer(state, pointer, hit);
    // further buttons of a pressed pointer only move it
    if (first) {
      press.pointerPrevented = !firePointerEvent(state, pointer, 'pointerdown', hit.target, hit, {button, properties});
    } else {
      firePointerEvent(state, pointer, 'pointermove', hit.target, hit, {button, properties});
    }
    if (!press.pointerPrevented && !isDisabled(hit.target)) {
      if (fireMouseEvent(state, pointer, 'mousedown', hit.target, hit, {button, detail: 1})) {
        focus(hit.target);
      }
    }
    if (button === 2) {
      fireClickEvent(state, pointer, 'contextmenu', hit.target, hit, {button});
    }
  } else if (first) {
    hoverPointer(state, pointer, hit);
    press.pointerPrevented = !firePointerEvent(state, pointer, 'pointerdown', hit.target, hit, {button, properties});
    press.touchPrevented = !fireTouch(state, pointer, press, 'touchstart');
  }
  return true;
}

/** Releases the button, which clicks unless the pointer panned or went elsewhere. */
export function up(state: InputState, pointer: Pointer, button: number, properties: PointerProperties = {}): void {
  if (!pointer.buttons.includes(button)) {
    return;
  }
  pointer.buttons = pointer.buttons.filter((pressed) => pressed !== button);
  const last = pointer.buttons.length === 0;
  const press = pointer.press as Press;
  const downTarget = pointer.targets[button];
  delete pointer.targets[button];
  if (last) {
    pointer.press = null;
  }

  if (pointer.pointerType === 'mouse') {
    const hit = hitTest(pointer.x, pointer.y);
    hoverPointer(state, pointer, hit);
    firePointerEvent(state, pointer, last ? 'pointerup' : 'pointermove', hit.target, hit, {button, properties});
    if (!press.pointerPrevented && !isDisabled(hit.target)) {
      fireMouseEvent(state, pointer, 'mouseup', hit.target, hit, {button, detail: 1});
    }
    const ancestors = getComposedPath(downTarget);
    const clicked = getComposedPath(hit.target).find((element) => ancestors.includes(element));
    if (clicked) {
      click(state, pointer, clicked, hit, button);
    }
    return;
  }

  if (!last) {
    return;
  }
  const point = {x: pointer.x - press.offsetX, y: pointer.y - press.offsetY};
  if (!press.panning) {
    firePointerEvent(state, pointer, 'pointerup', press.target, point, {button, properties});
    leavePointer(state, pointer, point);
  }
  const touchEndPrevented = !fireTouch(state, pointer, press, 'touchend', !press.panning);
  if (!press.moved && !press.multiTouch && !press.touchPrevented && !touchEndPrevented) {
    tap(state, pointer, press, hitTest(pointer.x, pointer.y), button);
  }
  restoreSnapping(press.unsnapped);
}

/** Cancels the press, as when the system takes the touch over. */
export function cancel(state: InputState, pointer: Pointer): void {
  const press = pointer.press;
  pointer.buttons = [];
  pointer.targets = Object.create(null);
  pointer.press = null;
  if (!press) {
    return;
  }
  const point = {x: pointer.x - press.offsetX, y: pointer.y - press.offsetY};
  if (!press.panning) {
    firePointerEvent(state, pointer, 'pointercancel', press.target, point);
    leavePointer(state, pointer, point);
  }
  if (pointer.pointerType !== 'mouse') {
    fireTouch(state, pointer, press, 'touchcancel');
  }
  restoreSnapping(press.unsnapped);
}

/** A moving contact: pointer and touch events, or a pan which scrolls. */
function drag(state: InputState, pointer: Pointer, press: Press, properties: PointerProperties): void {
  const point = {x: pointer.x - press.offsetX, y: pointer.y - press.offsetY};
  if (!press.panning) {
    firePointerEvent(state, pointer, 'pointermove', press.target, point, {properties});
  }
  const prevented = !fireTouch(state, pointer, press, 'touchmove', !press.panning);

  const totalX = pointer.x - press.startX;
  const totalY = pointer.y - press.startY;
  if (!press.moved && Math.hypot(totalX, totalY) > TAP_SLOP_PX) {
    press.moved = true;
    const axis = Math.abs(totalX) > Math.abs(totalY) ? 'x' : 'y';
    if (
      !press.touchPrevented &&
      !prevented &&
      !getOtherContacts(state, pointer).length &&
      allowsPan(press.target, axis)
    ) {
      press.panning = true;
      firePointerEvent(state, pointer, 'pointercancel', press.target, point);
      leavePointer(state, pointer, point);
    }
  }
  if (press.panning) {
    // content follows the finger; whole pixels, as fractions get lost
    const deltaX = allowsPan(press.target, 'x') ? Math.round(press.lastX) - Math.round(pointer.x) : 0;
    const deltaY = allowsPan(press.target, 'y') ? Math.round(press.lastY) - Math.round(pointer.y) : 0;
    scrollFrom(press.target, deltaX, deltaY, press.unsnapped);
    press.lastX = pointer.x;
    press.lastY = pointer.y;
  }
}

/** The mouse events which follow a tap. */
function tap(state: InputState, pointer: Pointer, press: Press, hit: Hit, button: number): void {
  boundary(state.mouseOver, hit.target, (type, target, relatedTarget) =>
    fireMouseEvent(state, null, `mouse${type}`, target, hit, {relatedTarget}),
  );
  state.mouseOver = hit.target;
  if (!isDisabled(hit.target)) {
    fireMouseEvent(state, null, 'mousemove', hit.target, hit);
    if (!press.pointerPrevented) {
      if (fireMouseEvent(state, null, 'mousedown', hit.target, hit, {button, detail: 1})) {
        focus(hit.target);
      }
      fireMouseEvent(state, null, 'mouseup', hit.target, hit, {button, detail: 1});
    }
  }
  click(state, pointer, hit.target, hit, button);
}

/** Dispatching `click` also runs the activation behaviour: links, checkboxes, submit buttons. */
function click(state: InputState, pointer: Pointer, target: Element, hit: Hit, button: number): void {
  if (isDisabled(target)) {
    return;
  }
  if (button !== 0) {
    fireClickEvent(state, pointer, 'auxclick', target, hit, {button, detail: 1});
    return;
  }
  const time = performance.now();
  const last = state.lastClick;
  const repeated =
    last?.target === target &&
    time - last.time <= DOUBLE_CLICK_MS &&
    Math.hypot(hit.x - last.x, hit.y - last.y) <= TAP_SLOP_PX;
  const count = repeated ? last.count + 1 : 1;
  state.lastClick = {target, time, x: hit.x, y: hit.y, count};
  fireClickEvent(state, pointer, 'click', target, hit, {button, detail: count});
  if (count === 2) {
    fireMouseEvent(state, null, 'dblclick', target, hit, {button, detail: count});
  }
}

/** Focuses what a press on `target` does in a browser: also `tabindex="-1"`, else nothing. */
function focus(target: Element): void {
  if (isOrphaned(target)) {
    return;
  }
  // a press in a frame moves the focus to that frame
  const view = target.ownerDocument.defaultView as Window;
  if (view.frameElement && view.parent.document.activeElement !== view.frameElement) {
    view.focus();
  }
  const path = getComposedPath(target);
  const focusable = path.find((el) => el.hasAttribute('tabindex') || (isFocusable(el) && !isInEditor(el)));
  const active = getActiveElement(target);
  // in an editor the caret goes to what was pressed, also when the editor already has the focus
  const edited = focusable && isEditable(focusable) ? path.find(isEditable) : undefined;
  if (focusable === active && !(edited && isContentEditable(edited))) {
    return;
  }
  // `blur` of a frame does not take the focus back from it
  if (active?.matches('iframe, frame')) {
    view.focus();
  }
  if (active && active !== focusable && active !== target.ownerDocument.body) {
    (active as HTMLElement).blur?.();
  }
  // Neither scrolls to it. The body of an editor frame is "active" while the frame has no focus.
  (focusable as HTMLElement | undefined)?.focus?.({preventScroll: true});
  if (edited && selection.supportsSelection(edited)) {
    selection.setCursorPosition(edited, selection.getLength(edited));
  }
}

/** Editability is inherited, but only the editing host takes the focus: `body` under `designMode`. */
function isInEditor(element: Element): boolean {
  const parent = element.parentElement;
  return (
    !!parent &&
    element !== element.ownerDocument.body &&
    isContentEditable(parent) &&
    !element.matches('button, input, select, textarea')
  );
}

function fireTouch(
  state: InputState,
  pointer: Pointer,
  press: Press,
  type: string,
  cancelable: boolean = true,
): boolean {
  const toTouch = (other: Pointer, {target, offsetX, offsetY}: Press): TouchPoint => ({
    id: other.pointerId,
    target,
    x: other.x - offsetX,
    y: other.y - offsetY,
  });
  const active = Object.values(state.pointers)
    .filter((other) => other !== pointer && other.pointerType !== 'mouse' && other.press)
    .map((other) => toTouch(other, other.press as Press));
  const changed = toTouch(pointer, press);
  if (type !== 'touchend' && type !== 'touchcancel') {
    active.push(changed);
  }
  return fireTouchEvent(state, type, changed, active, cancelable);
}

function getOtherContacts(state: InputState, pointer: Pointer): Pointer[] {
  return Object.values(state.pointers).filter(
    (other) => other !== pointer && other.pointerType !== 'mouse' && other.press,
  );
}

/** Fires the pointer, and for a mouse also the mouse, events of moving over another element. */
function hoverPointer(state: InputState, pointer: Pointer, hit: Hit): void {
  const previous = pointer.over;
  pointer.over = hit.target;
  boundary(previous, hit.target, (type, target, relatedTarget) =>
    firePointerEvent(state, pointer, `pointer${type}`, target, hit, {relatedTarget}),
  );
  if (pointer.pointerType === 'mouse') {
    boundary(previous, hit.target, (type, target, relatedTarget) =>
      fireMouseEvent(state, pointer, `mouse${type}`, target, hit, {relatedTarget}),
    );
  }
}

/** A lifted or cancelled contact leaves what it was over. */
function leavePointer(state: InputState, pointer: Pointer, point: {x: number; y: number}): void {
  if (pointer.pointerType === 'mouse') {
    return;
  }
  const previous = pointer.over;
  pointer.over = null;
  boundary(previous, null, (type, target, relatedTarget) =>
    firePointerEvent(state, pointer, `pointer${type}`, target, point, {relatedTarget}),
  );
}

/** `out`, `leave`, `over` and `enter` of moving from one element to another. */
function boundary(
  from: Element | null,
  to: Element | null,
  fire: (type: 'out' | 'leave' | 'over' | 'enter', target: Element, relatedTarget: Element | null) => void,
): void {
  if (from === to) {
    return;
  }
  const fromPath = getComposedPath(from);
  const toPath = getComposedPath(to);
  // no relatedTarget across documents
  const related = (other: Element | null, target: Element) =>
    other?.ownerDocument === target.ownerDocument ? other : null;
  if (from?.isConnected) {
    fire('out', from, related(to, from));
    for (const element of fromPath.filter((el) => !toPath.includes(el))) {
      fire('leave', element, related(to, element));
    }
  }
  if (to) {
    fire('over', to, related(from, to));
    for (const element of toPath.filter((el) => !fromPath.includes(el)).reverse()) {
      fire('enter', element, related(from, element));
    }
  }
}

function isDisabled(element: Element): boolean {
  return element.closest(DISABLED_CONTROLS) !== null;
}
