import {DOMParser} from '@xmldom/xmldom';
import type {Document, Element} from '@xmldom/xmldom';
import {errors} from 'appium/driver.js';
import fontoxpath from 'fontoxpath';

import type {DetoxPredicate} from './elements.js';

export interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What tells a view apart in the hierarchy XML and in Detox's attributes. */
export interface ViewKey {
  className: string;
  id: string;
  label: string;
  /** In the coordinates of the superview (`elementFrame` in Detox's attributes). */
  frame: Frame;
}

/** A view of the hierarchy XML. */
export interface ViewNode extends ViewKey {
  element: Element;
  /** Position of the view in the coordinates of the root, as far as the XML tells (it has no scroll offsets). */
  origin: {x: number; y: number};
}

/** Roundings of the XML (it has whole numbers) and of the sums of its offsets. */
const FRAME_TOLERANCE = 1;
const ORIGIN_TOLERANCE = 3;

const IS_ELEMENT = 1;
const ESCAPES: Record<string, string> = {'<': '&lt;', '>': '&gt;'};
const ENTITY = /^&(?:\w+|#\d+|#x[\da-f]+);/i;

/** Detox's view hierarchy XML, as a tree that XPath can run on. */
export class Hierarchy {
  readonly views: ViewNode[] = [];
  private readonly byElement = new Map<Element, ViewNode>();

  private constructor(private readonly doc: Document) {
    const walk = (parent: Element, x: number, y: number) => {
      for (let node = parent.firstChild; node; node = node.nextSibling) {
        if (node.nodeType !== IS_ELEMENT) {
          continue;
        }
        const element = node as Element;
        const frame = {
          x: num(element, 'x'),
          y: num(element, 'y'),
          width: num(element, 'width'),
          height: num(element, 'height'),
        };
        const view: ViewNode = {
          element,
          className: element.getAttribute('class') || element.tagName,
          id: element.getAttribute('id') ?? '',
          label: element.getAttribute('label') ?? '',
          frame,
          origin: {x: x + frame.x, y: y + frame.y},
        };
        this.views.push(view);
        this.byElement.set(element, view);
        walk(element, view.origin.x, view.origin.y);
      }
    };
    walk(doc.documentElement as Element, 0, 0);
  }

  /** @throws {errors.UnknownError} If the XML cannot be parsed (Detox's is repaired by `toXml` first). */
  static parse(xml: string): Hierarchy {
    const fail = (reason: string) =>
      new errors.UnknownError(`Detox returned a view hierarchy that cannot be parsed: ${reason}`);
    let doc: Document;
    try {
      doc = new DOMParser({
        onError: (level, message) => {
          if (level !== 'warning') {
            throw fail(message);
          }
        },
      }).parseFromString(xml, 'text/xml');
    } catch (err) {
      throw err instanceof errors.UnknownError ? err : fail((err as Error).message);
    }
    if (!doc.documentElement) {
      throw fail('it is empty');
    }
    return new Hierarchy(doc);
  }

  /**
   * Views the expression selects, in document order.
   * @param context - Element-scoped search: the view is the context node of the expression and is not returned
   * @throws {errors.InvalidSelectorError} If the expression is malformed or does not select elements
   */
  select(expression: string, context?: ViewNode): ViewNode[] {
    // oxlint-disable-next-line import/no-named-as-default-member -- fontoxpath is CommonJS: Node ESM sees no named exports
    const {evaluateXPath} = fontoxpath;
    let items: unknown[];
    try {
      items = evaluateXPath(
        expression,
        (context?.element ?? this.doc) as unknown as Node,
        null,
        null,
        evaluateXPath.ALL_RESULTS_TYPE,
      );
    } catch (err) {
      throw new errors.InvalidSelectorError(`Invalid XPath '${expression}': ${(err as Error).message}`);
    }
    const views: ViewNode[] = [];
    for (const item of items) {
      if ((item as Node | null)?.nodeType !== IS_ELEMENT) {
        throw new errors.InvalidSelectorError(`The XPath '${expression}' must select elements`);
      }
      // The root `ViewHierarchy` is not a view
      const view = this.byElement.get(item as unknown as Element);
      if (view && view !== context) {
        views.push(view);
      }
    }
    return views;
  }

  /** The views that look the same as the key (the node itself included). */
  twins(key: ViewKey): ViewNode[] {
    return this.views.filter((view) => sameKey(view, key));
  }
}

/** Detox's attributes of a view as a key, or `undefined` when they lack what the key needs. */
export function keyOf(attrs: Record<string, any>): ViewKey | undefined {
  const frame = attrs.elementFrame;
  if (
    typeof attrs.className !== 'string' ||
    !frame ||
    ![frame.x, frame.y, frame.width, frame.height].every(Number.isFinite)
  ) {
    return undefined;
  }
  return {
    className: attrs.className,
    id: attrs.identifier ?? '',
    label: attrs.label ?? '',
    frame: {x: frame.x, y: frame.y, width: frame.width, height: frame.height},
  };
}

export function sameKey(a: ViewKey, b: ViewKey): boolean {
  return (
    a.className === b.className &&
    a.id === b.id &&
    a.label === b.label &&
    (['x', 'y', 'width', 'height'] as const).every((side) => Math.abs(a.frame[side] - b.frame[side]) <= FRAME_TOLERANCE)
  );
}

/** Detox matcher that finds the view among others (it may find look-alikes too, which `sameKey` tells apart). */
export function predicateOf(key: ViewKey): DetoxPredicate {
  const predicates: DetoxPredicate[] = [{type: 'type', value: key.className}];
  if (key.id) {
    predicates.push({type: 'id', value: key.id, isRegex: false});
  }
  if (key.label) {
    predicates.push({type: 'label', value: key.label, isRegex: false});
  }
  return predicates.length === 1 ? predicates[0] : {type: 'and', predicates};
}

/**
 * Pairs look-alike views of the XML with look-alike views of Detox. The XML says where a view is only up to the scroll
 * offsets of the views around it, so the views are paired when one shift puts all of them onto Detox's positions.
 *
 * @param views - Look-alikes in the XML
 * @param screenFrames - Frames of the look-alikes in the screen's coordinates, as Detox reports them
 * @returns The position in `screenFrames` of every view, or `undefined` when there is not exactly one such shift
 */
export function pairViews(views: ViewNode[], screenFrames: Frame[]): Map<ViewNode, number> | undefined {
  if (views.length !== screenFrames.length || views.length === 0) {
    return undefined;
  }
  if (views.length === 1) {
    return new Map([[views[0], 0]]);
  }
  const found: Map<ViewNode, number>[] = [];
  for (const anchor of screenFrames) {
    const [dx, dy] = [anchor.x - views[0].origin.x, anchor.y - views[0].origin.y];
    const taken = new Set<number>();
    const pairs = new Map<ViewNode, number>();
    for (const view of views) {
      const at = screenFrames.findIndex(
        (frame, i) =>
          !taken.has(i) &&
          Math.abs(frame.x - (view.origin.x + dx)) <= ORIGIN_TOLERANCE &&
          Math.abs(frame.y - (view.origin.y + dy)) <= ORIGIN_TOLERANCE,
      );
      if (at < 0) {
        break;
      }
      taken.add(at);
      pairs.set(view, at);
    }
    if (pairs.size === views.length) {
      found.push(pairs);
    }
  }
  return found.length === 1 ? found[0] : undefined;
}

function num(element: Element, name: string): number {
  const value = Number(element.getAttribute(name));
  return Number.isFinite(value) ? value : 0;
}

/**
 * Makes the XML well-formed. Detox writes Swift generics, such as `Hosting<Content>`, into tag names and `class` values:
 * in names `<` and `>` become `_`, in attribute values entities.
 */
export function toXml(xml: string): string {
  let out = '';
  let i = 0;
  while (i < xml.length) {
    const open = xml.indexOf('<', i);
    if (open < 0) {
      out += xml.slice(i);
      break;
    }
    out += xml.slice(i, open);
    if (xml[open + 1] === '?' || xml[open + 1] === '!') {
      const end = xml.indexOf('>', open);
      i = end < 0 ? xml.length : end + 1;
      out += xml.slice(open, i);
      continue;
    }
    out += '<';
    let j = open + 1;
    if (xml[j] === '/') {
      out += '/';
      j++;
    }
    for (let depth = 0; j < xml.length; j++) {
      const c = xml[j];
      if (c === '<') {
        depth++;
        out += '_';
      } else if (c === '>' && depth > 0) {
        depth--;
        out += '_';
      } else if (c === '>' || (depth === 0 && (c === '/' || /\s/.test(c)))) {
        break;
      } else {
        out += c;
      }
    }
    for (let quote = ''; j < xml.length; j++) {
      const c = xml[j];
      if (quote) {
        out += ESCAPES[c] ?? (c === '&' && !ENTITY.test(xml.slice(j, j + 12)) ? '&amp;' : c);
        quote = c === quote ? '' : quote;
      } else {
        out += c;
        if (c === '"' || c === "'") {
          quote = c;
        } else if (c === '>') {
          j++;
          break;
        }
      }
    }
    i = j;
  }
  return out;
}
