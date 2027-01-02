/** The scrolling which browsers do by themselves for trusted wheel and touch input only. */
import {getComposedPath, getFrameElement, getOwnerDocument, getView} from './geometry.js';

const SCROLLABLE_OVERFLOW = ['auto', 'scroll', 'overlay'];

type Axis = 'x' | 'y';

/** A scroll container whose snapping is off during a gesture, with its inline style. */
export interface Unsnapped {
  element: HTMLElement;
  value: string;
  priority: string;
}

/** What a gesture on `target` starts to scroll: a scroll container, else the root of its document. */
export function getScrollContainer(target: Element, deltaX: number, deltaY: number): Element {
  const view = getView(target) as Window;
  const root = getOwnerDocument(target).documentElement;
  const viewport = getViewportElement(getOwnerDocument(target));
  const container = getComposedPath(target).find((element) => {
    if (element === root || element === viewport) {
      return false;
    }
    const style = view.getComputedStyle(element);
    return (deltaX && isScrollable(element, style, 'x')) || (deltaY && isScrollable(element, style, 'y'));
  });
  return container ?? root;
}

/**
 * Scrolls the nearest scrollable ancestors of `target`, chaining what is left to the outer ones.
 * Their snapping gets suspended: pass `unsnapped` to `restoreSnapping` when the gesture ends.
 */
export function scrollFrom(target: Element, deltaX: number, deltaY: number, unsnapped: Unsnapped[]): void {
  const left = {x: deltaX, y: deltaY};
  const doc = getOwnerDocument(target);
  const view = getView(target);
  if (!view) {
    return;
  }
  const viewport = getViewportElement(doc);
  for (const element of getComposedPath(target)) {
    if (element === doc.documentElement || element === viewport) {
      continue;
    }
    const style = view.getComputedStyle(element);
    for (const axis of ['x', 'y'] as Axis[]) {
      if (!left[axis] || !isScrollable(element, style, axis)) {
        continue;
      }
      unsnap(element as HTMLElement, unsnapped);
      left[axis] -= scrollElement(element, axis, left[axis]);
      if ((axis === 'x' ? style.overscrollBehaviorX : style.overscrollBehaviorY) !== 'auto') {
        left[axis] = 0;
      }
    }
    if (!left.x && !left.y) {
      return;
    }
  }

  const {overflowX, overflowY} = view.getComputedStyle(viewport);
  const hidden = (overflow: string) => overflow === 'hidden' || overflow === 'clip';
  const before = {x: view.scrollX, y: view.scrollY};
  if (left.x || left.y) {
    unsnap(doc.documentElement, unsnapped);
  }
  view.scrollBy({left: hidden(overflowX) ? 0 : left.x, top: hidden(overflowY) ? 0 : left.y, behavior: 'instant'});
  left.x -= view.scrollX - before.x;
  left.y -= view.scrollY - before.y;

  // null for the top window and for a cross-origin parent
  const frame = getFrameElement(doc);
  if ((left.x || left.y) && frame) {
    scrollFrom(frame, left.x, left.y, unsnapped);
  }
}

/** Turns snapping back on, which brings what was scrolled to a snap point. */
export function restoreSnapping(unsnapped: Unsnapped[]): void {
  for (const {element, value, priority} of unsnapped.splice(0)) {
    if (value) {
      element.style.setProperty('scroll-snap-type', value, priority);
    } else {
      element.style.removeProperty('scroll-snap-type');
    }
    // WebKit only snaps when the position changes; an axis which does not snap ends up where it was
    const {scrollLeft: left, scrollTop: top} = element;
    element.scrollTo({left: left - 1, top: top - 1, behavior: 'instant'});
    element.scrollTo({left, top, behavior: 'instant'});
  }
}

/** Whether `touch-action` allows panning along the axis, up to the nearest scroll container. */
export function allowsPan(target: Element, axis: Axis): boolean {
  const view = getView(target);
  if (!view) {
    return true;
  }
  const allowed = axis === 'x' ? ['pan-x', 'pan-left', 'pan-right'] : ['pan-y', 'pan-up', 'pan-down'];
  for (const element of getComposedPath(target)) {
    const style = view.getComputedStyle(element);
    const value = style.touchAction;
    if (value && value !== 'auto' && value !== 'manipulation' && !value.split(' ').some((v) => allowed.includes(v))) {
      return false;
    }
    if (isScrollable(element, style, axis)) {
      break;
    }
  }
  return true;
}

/** The element whose `overflow` applies to the viewport: `body`, unless the root has its own. */
function getViewportElement(doc: Document): Element {
  const root = doc.documentElement;
  const style = (getView(root) as Window).getComputedStyle(root);
  return style.overflowX === 'visible' && style.overflowY === 'visible' ? (doc.body ?? root) : root;
}

function isScrollable(element: Element, style: CSSStyleDeclaration, axis: Axis): boolean {
  return axis === 'x'
    ? SCROLLABLE_OVERFLOW.includes(style.overflowX) && element.scrollWidth > element.clientWidth
    : SCROLLABLE_OVERFLOW.includes(style.overflowY) && element.scrollHeight > element.clientHeight;
}

/** Else every small step of a gesture snaps back. */
function unsnap(element: HTMLElement, unsnapped: Unsnapped[]): void {
  const snapType = getView(element)?.getComputedStyle(element).scrollSnapType;
  if (!snapType || snapType === 'none' || unsnapped.some((other) => other.element === element)) {
    return;
  }
  unsnapped.push({
    element,
    value: element.style.getPropertyValue('scroll-snap-type'),
    priority: element.style.getPropertyPriority('scroll-snap-type'),
  });
  element.style.setProperty('scroll-snap-type', 'none', 'important');
}

/** @return How far it scrolled. */
function scrollElement(element: Element, axis: Axis, delta: number): number {
  const property = axis === 'x' ? 'scrollLeft' : 'scrollTop';
  const before = element[property];
  // not `scrollBy`, which WebKit of iOS 18 applies to an overflow scroller twice
  element.scrollTo({[axis === 'x' ? 'left' : 'top']: before + delta, behavior: 'instant'});
  return element[property] - before;
}
