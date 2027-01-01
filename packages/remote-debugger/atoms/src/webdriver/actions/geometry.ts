/** Hit testing and coordinates of the viewport of the current browsing context. */
import {BotError, ErrorCode} from '../../core/error.js';
import type {Origin} from './parse.js';

/** The element at a point, with the point in the viewport of its own document. */
export interface Hit {
  target: Element;
  x: number;
  y: number;
}

/** Finds the element at the point, descending into open shadow roots and same-origin frames. */
export function hitTest(x: number, y: number, doc: Document = document): Hit {
  let target = doc.elementFromPoint(x, y) ?? doc.documentElement;
  while (target.shadowRoot) {
    const inner = target.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === target) {
      break;
    }
    target = inner;
  }

  // null for other elements and for cross-origin frames
  const childDocument = (target as HTMLIFrameElement).contentDocument;
  if (childDocument?.documentElement) {
    const rect = target.getBoundingClientRect();
    const style = (doc.defaultView as Window).getComputedStyle(target);
    const childX = x - rect.left - target.clientLeft - parseFloat(style.paddingLeft);
    const childY = y - rect.top - target.clientTop - parseFloat(style.paddingTop);
    return hitTest(childX, childY, childDocument);
  }
  return {target, x, y};
}

/**
 * Resolves the destination of a move or a scroll.
 * @param position Where the pointer is, for the `pointer` origin.
 * @throws {BotError} `move target out of bounds`
 */
export function resolvePoint(
  origin: Origin,
  x: number,
  y: number,
  position: {x: number; y: number},
): {x: number; y: number} {
  let base = {x: 0, y: 0};
  if (origin === 'pointer') {
    base = position;
  } else if (origin !== 'viewport') {
    base = getInViewCenterPoint(origin);
  }
  const point = {x: base.x + x, y: base.y + y};
  if (point.x < 0 || point.y < 0 || point.x > window.innerWidth || point.y > window.innerHeight) {
    throw new BotError(ErrorCode.MOVE_TARGET_OUT_OF_BOUNDS, `(${point.x}, ${point.y}) is out of the viewport`);
  }
  return point;
}

/** Whether the element is in a document of a frame which was removed or navigated. */
export function isOrphaned(element: Element): boolean {
  return !element.ownerDocument.defaultView;
}

/** The element and its ancestors in the flat tree, innermost first: also slots and shadow hosts. */
export function getComposedPath(element: Element | null): Element[] {
  const path: Element[] = [];
  let node: Node | null = element;
  while (node) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      path.push(node as Element);
    }
    node = (node as Element).assignedSlot ?? node.parentNode ?? (node as ShadowRoot).host ?? null;
  }
  return path;
}

/** https://w3c.github.io/webdriver/#dfn-in-view-center-point */
function getInViewCenterPoint(element: Element): {x: number; y: number} {
  const rect = element.getClientRects()[0];
  if (rect) {
    const left = Math.max(0, rect.left);
    const right = Math.min(window.innerWidth, rect.right);
    const top = Math.max(0, rect.top);
    const bottom = Math.min(window.innerHeight, rect.bottom);
    if (left <= right && top <= bottom) {
      return {x: Math.floor((left + right) / 2), y: Math.floor((top + bottom) / 2)};
    }
  }
  throw new BotError(ErrorCode.MOVE_TARGET_OUT_OF_BOUNDS, 'The origin element is out of view');
}
