/** The scrolling which browsers do by themselves for trusted wheel and touch input only. */
import {getComposedPath} from './geometry.js';

const SCROLLABLE_OVERFLOW = ['auto', 'scroll', 'overlay'];

type Axis = 'x' | 'y';

/** Scrolls the nearest scrollable ancestors of `target`, chaining what is left to the outer ones. */
export function scrollFrom(target: Element, deltaX: number, deltaY: number): void {
  const left = {x: deltaX, y: deltaY};
  const doc = target.ownerDocument;
  const view = doc.defaultView;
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
  view.scrollBy({left: hidden(overflowX) ? 0 : left.x, top: hidden(overflowY) ? 0 : left.y, behavior: 'instant'});
  left.x -= view.scrollX - before.x;
  left.y -= view.scrollY - before.y;

  // null for the top window and for a cross-origin parent
  if ((left.x || left.y) && view.frameElement) {
    scrollFrom(view.frameElement, left.x, left.y);
  }
}

/** Whether `touch-action` allows panning along the axis, up to the nearest scroll container. */
export function allowsPan(target: Element, axis: Axis): boolean {
  const view = target.ownerDocument.defaultView;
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
  const style = (doc.defaultView as Window).getComputedStyle(root);
  return style.overflowX === 'visible' && style.overflowY === 'visible' ? (doc.body ?? root) : root;
}

function isScrollable(element: Element, style: CSSStyleDeclaration, axis: Axis): boolean {
  return axis === 'x'
    ? SCROLLABLE_OVERFLOW.includes(style.overflowX) && element.scrollWidth > element.clientWidth
    : SCROLLABLE_OVERFLOW.includes(style.overflowY) && element.scrollHeight > element.clientHeight;
}

/** @return How far it scrolled. */
function scrollElement(element: Element, axis: Axis, delta: number): number {
  const property = axis === 'x' ? 'scrollLeft' : 'scrollTop';
  const before = element[property];
  // not `scrollBy`, which WebKit of iOS 18 applies to an overflow scroller twice
  element.scrollTo({[axis === 'x' ? 'left' : 'top']: before + delta, behavior: 'instant'});
  return element[property] - before;
}
