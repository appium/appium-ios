/** Hit testing and coordinates of the viewport of the current browsing context. */
import {BotError, ErrorCode} from '../../core/error.js';
import type {Origin} from './parse.js';

// of the prototypes, as named controls of a form, and named elements of the document, hide them
const getNativeGetter = <T>(proto: object, name: string): ((node: Node) => T) => {
  const get = Object.getOwnPropertyDescriptor(proto, name)!.get!;
  return (node) => get.call(node) as T;
};
const getNodeType = getNativeGetter<number>(Node.prototype, 'nodeType');
const getParentNode = getNativeGetter<Node | null>(Node.prototype, 'parentNode');
const getAssignedSlot = getNativeGetter<Node | null>(Element.prototype, 'assignedSlot');
const getShadowRoot = getNativeGetter<ShadowRoot | null>(Element.prototype, 'shadowRoot');
export const getOwnerDocument = getNativeGetter<Document>(Node.prototype, 'ownerDocument');
const getDefaultView = getNativeGetter<(Window & typeof globalThis) | null>(Document.prototype, 'defaultView');

/** The window of the document of the element, null if that is gone. */
export function getView(element: Element): (Window & typeof globalThis) | null {
  return getDefaultView(getOwnerDocument(element));
}

/** The `iframe` or `frame` which shows `doc`, up to the document of the atom. */
export function getFrameElement(doc: Document): Element | null {
  return doc === document ? null : (getDefaultView(doc)?.frameElement ?? null);
}

/** The element at a point, with the point in the viewport of its own document. */
export interface Hit {
  target: Element;
  x: number;
  y: number;
}

/** Finds the element at the point, descending into open shadow roots and same-origin frames. */
export function hitTest(x: number, y: number, doc: Document = document): Hit {
  let target = doc.elementFromPoint(x, y) ?? doc.documentElement;
  for (let root = getShadowRoot(target); root; root = getShadowRoot(target)) {
    const inner = root.elementFromPoint(x, y);
    if (!inner || inner === target) {
      break;
    }
    target = inner;
  }

  // null for other elements and for cross-origin frames
  const childDocument = (target as HTMLIFrameElement).contentDocument;
  if (childDocument?.documentElement) {
    const offset = getContentOffset(target);
    return hitTest(x - offset.x, y - offset.y, childDocument);
  }
  return {target, x, y};
}

/** A point of the viewport of the atom, in the viewport of `doc`, which may be the one of a frame. */
export function toDocumentPoint({x, y}: {x: number; y: number}, doc: Document): {x: number; y: number} {
  const frame = getFrameElement(doc);
  if (!frame) {
    return {x, y};
  }
  const outer = toDocumentPoint({x, y}, getOwnerDocument(frame));
  const offset = getContentOffset(frame);
  return {x: outer.x - offset.x, y: outer.y - offset.y};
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
  return !getView(element);
}

/** The element and its ancestors in the flat tree, innermost first: also slots and shadow hosts. */
export function getComposedPath(element: Element | null): Element[] {
  const path: Element[] = [];
  let node: Node | null = element;
  while (node) {
    const type = getNodeType(node);
    if (type === Node.ELEMENT_NODE) {
      path.push(node as Element);
      node = getAssignedSlot(node) ?? getParentNode(node);
    } else {
      // from a shadow root to its host; the document ends the path
      node = type === Node.DOCUMENT_FRAGMENT_NODE ? ((node as ShadowRoot).host ?? null) : null;
    }
  }
  return path;
}

/** Where the viewport of a frame starts, in the viewport of the document of the frame. */
function getContentOffset(frame: Element): {x: number; y: number} {
  const rect = frame.getBoundingClientRect();
  const style = (getView(frame) as Window).getComputedStyle(frame);
  return {
    x: rect.left + frame.clientLeft + parseFloat(style.paddingLeft),
    y: rect.top + frame.clientTop + parseFloat(style.paddingTop),
  };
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
