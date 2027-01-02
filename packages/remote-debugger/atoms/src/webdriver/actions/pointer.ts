/** What mobile Safari does for mouse, pen and touch input. Pen behaves as touch. */
import {getActiveElement, isContentEditable, isEditable, isFocusable} from '../../core/dom.js';
import {BotError, ErrorCode} from '../../core/error.js';
import * as selection from '../../core/selection.js';
import type {EventDispatcher, TouchPoint} from './events.js';
import {
  getComposedPath,
  getFrameElement,
  getOwnerDocument,
  getView,
  hitTest,
  isOrphaned,
  toDocumentPoint,
  type Hit,
} from './geometry.js';
import type {PointerProperties, PointerType} from './parse.js';
import {allowsPan, restoreSnapping, scrollFrom} from './scroll.js';
import type {InputState, Pointer, Press} from './state.js';

type FireBoundary = (type: 'out' | 'leave' | 'over' | 'enter', target: Element, relatedTarget: Element | null) => void;

/** Elements which cannot hold the caret. */
const NO_CARET = 'img, br, hr, canvas, video';

/** How far a touch may move and still be a tap. */
const TAP_SLOP_PX = 10;
const DOUBLE_CLICK_MS = 500;
const DISABLED_CONTROLS = 'button:disabled, input:disabled, select:disabled, textarea:disabled';

/** The pointer sources: mouse, pen and touch input. */
export class PointerInput {
  constructor(
    private readonly state: InputState,
    private readonly events: EventDispatcher,
  ) {}

  /** @throws {BotError} `invalid argument` if the source `id` is a pointer of another type. */
  checkPointerType(id: string, pointerType: PointerType): void {
    const pointer = this.state.pointers[id];
    if (pointer && pointer.pointerType !== pointerType) {
      throw new BotError(ErrorCode.INVALID_ARGUMENT, `The input source '${id}' is a ${pointer.pointerType} pointer`);
    }
  }

  /**
   * The pointer of the input source `id`, created on first use.
   * @throws {BotError} `invalid argument` if it has another `pointerType`.
   */
  getPointer(id: string, pointerType: PointerType): Pointer {
    this.checkPointerType(id, pointerType);
    const pointer = (this.state.pointers[id] ??= {
      pointerType,
      pointerId: pointerType === 'mouse' ? 1 : this.state.nextPointerId++,
      isPrimary: true,
      x: 0,
      y: 0,
      buttons: [],
      over: [],
      targets: Object.create(null),
      clickCounts: Object.create(null),
      press: null,
    });
    return pointer;
  }

  /** Moves to a point of the viewport, hovering or dragging. */
  move(pointer: Pointer, x: number, y: number, properties: PointerProperties = {}): void {
    const moved = x !== pointer.x || y !== pointer.y;
    pointer.x = x;
    pointer.y = y;
    if (pointer.pointerType !== 'mouse') {
      // a finger does not hover
      if (moved && pointer.press) {
        this.drag(pointer, pointer.press, properties);
      }
      return;
    }

    const hit = hitTest(x, y);
    if (!moved && pointer.over[pointer.over.length - 1] === hit.target) {
      return;
    }
    this.hoverPointer(pointer, hit);
    this.events.firePointer(pointer, 'pointermove', hit.target, hit, {properties});
    if (!pointer.press?.pointerPrevented) {
      this.events.fireMouse(pointer, 'mousemove', hit.target, hit);
    }
  }

  /** @return false if the button was already pressed. */
  down(pointer: Pointer, button: number, properties: PointerProperties = {}): boolean {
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
        const others = this.getOtherContacts(pointer);
        pointer.isPrimary = !others.some((other) => other.pointerType === pointer.pointerType);
        for (const other of others) {
          pointer.press.multiTouch = true;
          (other.press as Press).multiTouch = true;
        }
      }
    }
    const press = pointer.press as Press;

    if (pointer.pointerType === 'mouse') {
      this.hoverPointer(pointer, hit);
      // further buttons of a pressed pointer only move it
      if (first) {
        press.pointerPrevented = !this.events.firePointer(pointer, 'pointerdown', hit.target, hit, {
          button,
          properties,
        });
      } else {
        this.events.firePointer(pointer, 'pointermove', hit.target, hit, {button, properties});
      }
      const detail = (pointer.clickCounts[button] = this.getClickCount(hit.target, hit, button));
      if (!press.pointerPrevented && !isDisabled(hit.target)) {
        if (this.events.fireMouse(pointer, 'mousedown', hit.target, hit, {button, detail})) {
          focus(hit.target);
        }
      }
      if (button === 2) {
        this.events.fireClick(pointer, 'contextmenu', hit.target, hit, {button});
      }
    } else if (first) {
      this.hoverPointer(pointer, hit);
      press.pointerPrevented = !this.events.firePointer(pointer, 'pointerdown', hit.target, hit, {button, properties});
      press.touchPrevented = !this.fireTouch(pointer, press, 'touchstart');
    }
    return true;
  }

  /** Releases the button, which clicks unless the pointer panned or went elsewhere. */
  up(pointer: Pointer, button: number, properties: PointerProperties = {}): void {
    if (!pointer.buttons.includes(button)) {
      return;
    }
    pointer.buttons = pointer.buttons.filter((pressed) => pressed !== button);
    const last = pointer.buttons.length === 0;
    const press = pointer.press as Press;
    const downTarget = pointer.targets[button];
    delete pointer.targets[button];
    const detail = pointer.clickCounts[button];
    delete pointer.clickCounts[button];
    if (last) {
      pointer.press = null;
    }

    if (pointer.pointerType === 'mouse') {
      const hit = hitTest(pointer.x, pointer.y);
      this.hoverPointer(pointer, hit);
      this.events.firePointer(pointer, last ? 'pointerup' : 'pointermove', hit.target, hit, {button, properties});
      if (!press.pointerPrevented && !isDisabled(hit.target)) {
        this.events.fireMouse(pointer, 'mouseup', hit.target, hit, {button, detail});
      }
      const ancestors = getComposedPath(downTarget);
      const clicked = getComposedPath(hit.target).find((element) => ancestors.includes(element));
      if (clicked) {
        this.click(pointer, clicked, hit, button, detail);
      }
      return;
    }

    if (!last) {
      return;
    }
    const point = {x: pointer.x - press.offsetX, y: pointer.y - press.offsetY};
    if (!press.panning) {
      this.events.firePointer(pointer, 'pointerup', press.target, point, {button, properties});
      this.leavePointer(pointer);
    }
    const touchEndPrevented = !this.fireTouch(pointer, press, 'touchend', !press.panning);
    if (!press.moved && !press.multiTouch && !press.touchPrevented && !touchEndPrevented) {
      this.tap(pointer, press, hitTest(pointer.x, pointer.y), button);
    }
    restoreSnapping(press.unsnapped);
  }

  /** Cancels the press, as when the system takes the touch over. */
  cancel(pointer: Pointer): void {
    const press = pointer.press;
    pointer.buttons = [];
    pointer.targets = Object.create(null);
    pointer.press = null;
    if (!press) {
      return;
    }
    const point = {x: pointer.x - press.offsetX, y: pointer.y - press.offsetY};
    if (!press.panning) {
      this.events.firePointer(pointer, 'pointercancel', press.target, point);
      this.leavePointer(pointer);
    }
    if (pointer.pointerType !== 'mouse') {
      this.fireTouch(pointer, press, 'touchcancel');
    }
    restoreSnapping(press.unsnapped);
  }

  /** A moving contact: pointer and touch events, or a pan which scrolls. */
  private drag(pointer: Pointer, press: Press, properties: PointerProperties): void {
    const point = {x: pointer.x - press.offsetX, y: pointer.y - press.offsetY};
    if (!press.panning) {
      this.events.firePointer(pointer, 'pointermove', press.target, point, {properties});
    }
    const prevented = !this.fireTouch(pointer, press, 'touchmove', !press.panning);

    const totalX = pointer.x - press.startX;
    const totalY = pointer.y - press.startY;
    if (!press.moved && Math.hypot(totalX, totalY) > TAP_SLOP_PX) {
      press.moved = true;
      const axis = Math.abs(totalX) > Math.abs(totalY) ? 'x' : 'y';
      if (
        !press.touchPrevented &&
        !prevented &&
        !this.getOtherContacts(pointer).length &&
        allowsPan(press.target, axis)
      ) {
        press.panning = true;
        this.events.firePointer(pointer, 'pointercancel', press.target, point);
        this.leavePointer(pointer);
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
  private tap(pointer: Pointer, press: Press, hit: Hit, button: number): void {
    const previous = this.state.mouseOver;
    this.state.mouseOver = getFrameChain(hit.target);
    boundary(previous, this.state.mouseOver, (type, target, relatedTarget) =>
      this.events.fireMouse(null, `mouse${type}`, target, toDocumentPoint(pointer, getOwnerDocument(target)), {
        relatedTarget,
      }),
    );
    const detail = this.getClickCount(hit.target, hit, button);
    if (!isDisabled(hit.target)) {
      this.events.fireMouse(null, 'mousemove', hit.target, hit);
      if (!press.pointerPrevented) {
        if (this.events.fireMouse(null, 'mousedown', hit.target, hit, {button, detail})) {
          focus(hit.target);
        }
        this.events.fireMouse(null, 'mouseup', hit.target, hit, {button, detail});
      }
    }
    this.click(pointer, hit.target, hit, button, detail);
  }

  /** Which click of a series a press on `target` belongs to, decided when it starts. */
  private getClickCount(target: Element, hit: Hit, button: number): number {
    const last = this.state.lastClick;
    const repeated =
      button === 0 &&
      last?.target === target &&
      performance.now() - last.time <= DOUBLE_CLICK_MS &&
      Math.hypot(hit.x - last.x, hit.y - last.y) <= TAP_SLOP_PX;
    return repeated ? last.count + 1 : 1;
  }

  /** Dispatching `click` also runs the activation behaviour: links, checkboxes, submit buttons. */
  private click(pointer: Pointer, target: Element, hit: Hit, button: number, count: number): void {
    if (isDisabled(target)) {
      return;
    }
    if (button !== 0) {
      this.events.fireClick(pointer, 'auxclick', target, hit, {button, detail: 1});
      return;
    }
    this.state.lastClick = {target, time: performance.now(), x: hit.x, y: hit.y, count};
    this.events.fireClick(pointer, 'click', target, hit, {button, detail: count});
    if (count === 2) {
      this.events.fireMouse(null, 'dblclick', target, hit, {button, detail: count});
    }
  }

  private fireTouch(pointer: Pointer, press: Press, type: string, cancelable: boolean = true): boolean {
    const toTouch = (other: Pointer, {target, offsetX, offsetY}: Press): TouchPoint => ({
      id: other.pointerId,
      target,
      x: other.x - offsetX,
      y: other.y - offsetY,
    });
    const active = Object.values(this.state.pointers)
      .filter((other) => other !== pointer && other.pointerType !== 'mouse' && other.press)
      .map((other) => toTouch(other, other.press as Press));
    const changed = toTouch(pointer, press);
    if (type !== 'touchend' && type !== 'touchcancel') {
      active.push(changed);
    }
    return this.events.fireTouch(type, changed, active, cancelable);
  }

  private getOtherContacts(pointer: Pointer): Pointer[] {
    return Object.values(this.state.pointers).filter(
      (other) => other !== pointer && other.pointerType !== 'mouse' && other.press,
    );
  }

  /** Fires the pointer, and for a mouse also the mouse, events of moving over another element. */
  private hoverPointer(pointer: Pointer, hit: Hit): void {
    const previous = pointer.over;
    const over = getFrameChain(hit.target);
    pointer.over = over;
    boundary(previous, over, (type, target, relatedTarget) =>
      this.events.firePointer(pointer, `pointer${type}`, target, toDocumentPoint(pointer, getOwnerDocument(target)), {
        relatedTarget,
      }),
    );
    if (pointer.pointerType === 'mouse') {
      boundary(previous, over, (type, target, relatedTarget) =>
        this.events.fireMouse(pointer, `mouse${type}`, target, toDocumentPoint(pointer, getOwnerDocument(target)), {
          relatedTarget,
        }),
      );
    }
  }

  /** A lifted or cancelled contact leaves what it was over. */
  private leavePointer(pointer: Pointer): void {
    if (pointer.pointerType === 'mouse') {
      return;
    }
    const previous = pointer.over;
    pointer.over = [];
    boundary(previous, [], (type, target, relatedTarget) =>
      this.events.firePointer(pointer, `pointer${type}`, target, toDocumentPoint(pointer, getOwnerDocument(target)), {
        relatedTarget,
      }),
    );
  }
}

/** Focuses what a press on `target` does in a browser: also `tabindex="-1"`, else nothing. */
function focus(target: Element): void {
  if (isOrphaned(target)) {
    return;
  }
  // a press in a frame moves the focus to that frame
  const view = getView(target) as Window;
  if (view.frameElement && view.parent.document.activeElement !== view.frameElement) {
    view.focus();
  }
  const path = getComposedPath(target);
  const focusable = path.find((el) => el.hasAttribute('tabindex') || (isFocusable(el) && !isInEditor(el)));
  const active = getActiveElement(target);
  // in an editor the caret goes to what was pressed, also when the editor already has the focus
  const edited =
    focusable && isEditable(focusable) ? path.find((el) => isEditable(el) && !el.matches(NO_CARET)) : undefined;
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
    selection.setCursorAtEnd(edited);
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

/** `out`, `leave`, `over` and `enter` of moving between what two frame chains end with. */
function boundary(from: Element[], to: Element[], fire: FireBoundary): void {
  // in the document of a frame's parent, the pointer is over the frame
  for (let level = 0; level < Math.max(from.length, to.length); level++) {
    documentBoundary(from[level] ?? null, to[level] ?? null, fire);
  }
}

/** The element, after the frames which hold it, up to the document of the atom. */
function getFrameChain(element: Element): Element[] {
  const chain: Element[] = [];
  for (let next: Element | null = element; next; next = getFrameElement(getOwnerDocument(next))) {
    chain.unshift(next);
  }
  return chain;
}

function documentBoundary(from: Element | null, to: Element | null, fire: FireBoundary): void {
  if (from === to) {
    return;
  }
  const fromPath = getComposedPath(from);
  const toPath = getComposedPath(to);
  // no relatedTarget across documents
  const related = (other: Element | null, target: Element) =>
    other && getOwnerDocument(other) === getOwnerDocument(target) ? other : null;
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
