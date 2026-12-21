import {DOMImplementation} from '@xmldom/xmldom';
import type {Document, Element} from '@xmldom/xmldom';
import {errors} from 'appium/driver.js';
import fontoxpath from 'fontoxpath';

/** A rectangle in points. */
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
  /** Position among the views of the hierarchy (document order). */
  index: number;
  parent?: ViewNode;
  /** Position of the view in the coordinates of the root, as far as the XML tells (it has no scroll offsets). */
  origin: {x: number; y: number};
}

/** Roundings of the XML (it has whole numbers) and of the sums of its offsets. */
const FRAME_TOLERANCE = 1;
const ORIGIN_TOLERANCE = 3;

const IS_ELEMENT = 1;
const ATTRIBUTE = /[ ]([A-Za-z_][\w.-]*)="/y;
const ATTRIBUTE_FROM = / ([A-Za-z_][\w.-]*)="/g;
const TAG_END = /( \/>|>)\n[ \t]*</y;
const CDATA = /\n[ \t]*<!\[CDATA\[/y;

/** A view as Detox writes it. */
interface RawView {
  name: string;
  attributes: [string, string][];
  children: RawView[];
  /** The page of a web view. */
  html?: string;
}

/**
 * Detox's view hierarchy: the XML it writes (`ViewHierarchyGenerator.swift`), parsed into a tree that XPath can run on.
 * Detox's XML is not well-formed: names are Swift types (`Hosting<A, B>`, tuples) and values are not escaped. So it is read
 * by its layout, not as XML: attributes come sorted, each value ends at the next attribute or at the end of the tag
 * followed by a new line, and the page of a web view is a CDATA block.
 */
export class Hierarchy {
  readonly views: ViewNode[] = [];
  private readonly byElement = new Map<Element, ViewNode>();
  private readonly idCounts = new Map<string, number>();
  private readonly doc: Document;
  private readonly windows: RawView[];

  private constructor(windows: RawView[]) {
    this.windows = windows;
    this.doc = new DOMImplementation().createDocument(null, 'ViewHierarchy', null);
    const build = (raw: RawView, parent: ViewNode | undefined, container: Element): void => {
      const attrs = new Map(raw.attributes);
      const number = (name: string) => (Number.isFinite(Number(attrs.get(name))) ? Number(attrs.get(name)) : 0);
      const frame = {x: number('x'), y: number('y'), width: number('width'), height: number('height')};
      const element = this.doc.createElement(toName(raw.name));
      for (const [key, value] of raw.attributes) {
        element.setAttribute(key, clean(value));
      }
      if (raw.html !== undefined) {
        element.appendChild(this.doc.createTextNode(clean(raw.html)));
      }
      container.appendChild(element);
      const view: ViewNode = {
        element,
        index: this.views.length,
        parent,
        className: attrs.get('class') ?? raw.name,
        id: attrs.get('id') ?? '',
        label: attrs.get('label') ?? '',
        frame,
        origin: {x: (parent?.origin.x ?? 0) + frame.x, y: (parent?.origin.y ?? 0) + frame.y},
      };
      this.views.push(view);
      this.byElement.set(element, view);
      if (view.id) {
        this.idCounts.set(view.id, (this.idCounts.get(view.id) ?? 0) + 1);
      }
      raw.children.forEach((child) => build(child, view, element));
    };
    windows.forEach((raw) => build(raw, undefined, this.doc.documentElement as Element));
  }

  /** @throws {errors.UnknownError} If the text does not have the layout of Detox's hierarchy. */
  static parse(text: string): Hierarchy {
    return new Hierarchy(new Parser(text).parse());
  }

  /**
   * Well-formed XML of the hierarchy, the document XPath runs on. There is no space between elements, so that a parser that
   * reads it finds the same nodes (`node()[1]`, `text()`) as the plugin does.
   */
  toXml(): string {
    const write = (raw: RawView): string => {
      const name = toName(raw.name);
      const attributes = raw.attributes.map(([key, value]) => ` ${key}="${escapeText(value, true)}"`).join('');
      if (raw.html !== undefined) {
        return `<${name}${attributes}>${escapeText(raw.html, false)}</${name}>`;
      }
      return raw.children.length === 0
        ? `<${name}${attributes}/>`
        : `<${name}${attributes}>${raw.children.map(write).join('')}</${name}>`;
    };
    return `<?xml version="1.0" encoding="utf-8"?>\n<ViewHierarchy>${this.windows.map(write).join('')}</ViewHierarchy>`;
  }

  /**
   * Views the expression selects, in document order.
   * @param context - Element-scoped search: the view is the context node of the expression and is not returned
   * @throws {errors.InvalidSelectorError} If the expression is malformed, does not select elements or selects more nodes
   *   than there are views
   */
  async select(expression: string, context?: ViewNode): Promise<ViewNode[]> {
    // oxlint-disable-next-line import/no-named-as-default-member -- fontoxpath is CommonJS: Node ESM sees no named exports
    const {evaluateXPathToAsyncIterator} = fontoxpath;
    const views: ViewNode[] = [];
    const reject = (reason: string) => new errors.InvalidSelectorError(`The XPath '${expression}' ${reason}`);
    try {
      // Items are taken one by one, so that a huge sequence (`1 to 100000000`) is not built in memory
      let count = 0;
      for await (const item of evaluateXPathToAsyncIterator(expression, (context?.element ?? this.doc) as unknown)) {
        if ((item as Node | null)?.nodeType !== IS_ELEMENT) {
          throw reject('must select elements');
        }
        if (++count > this.views.length + 1) {
          throw reject('selects more nodes than the screen has views');
        }
        // The root `ViewHierarchy` is not a view
        const view = this.byElement.get(item as unknown as Element);
        if (view && view !== context) {
          views.push(view);
        }
      }
    } catch (err) {
      throw err instanceof errors.InvalidSelectorError
        ? err
        : new errors.InvalidSelectorError(`Invalid XPath '${expression}': ${(err as Error).message}`);
    }
    return views;
  }

  /**
   * The views that look the same as the key (the node itself included).
   * @param within - Only the descendants of this view
   */
  twins(key: ViewKey, within?: ViewNode): ViewNode[] {
    return this.views.filter((view) => sameKey(view, key) && (!within || isDescendant(view, within)));
  }

  /** Whether exactly one view has the id. */
  isUniqueId(id: string): boolean {
    return this.idCounts.get(id) === 1;
  }

  /** A view with a unique id that contains the view, to narrow the search for a view that has no id. */
  anchorOf(view: ViewNode): ViewNode | undefined {
    for (let parent = view.parent; parent; parent = parent.parent) {
      if (parent.id && this.isUniqueId(parent.id)) {
        return parent;
      }
    }
    return undefined;
  }
}

function isDescendant(view: ViewNode, ancestor: ViewNode): boolean {
  for (let parent = view.parent; parent; parent = parent.parent) {
    if (parent === ancestor) {
      return true;
    }
  }
  return false;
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
    // The XML has the sizes as whole numbers, cut as Swift's `Int(_:)` does
    frame: {x: frame.x, y: frame.y, width: Math.trunc(frame.width), height: Math.trunc(frame.height)},
  };
}

/**
 * Whether the views are the same one, as far as the XML and Detox's attributes tell: the class to the module, the id and
 * label as the XML can hold them, the size exactly (both come from the same frame, `keyOf` cuts Detox's to whole numbers) and
 * the position to a point (the XML takes it from the bounds, converted to the superview).
 */
export function sameKey(a: ViewKey, b: ViewKey): boolean {
  return (
    sameClass(a.className, b.className) &&
    clean(a.id) === clean(b.id) &&
    clean(a.label) === clean(b.label) &&
    a.frame.width === b.frame.width &&
    a.frame.height === b.frame.height &&
    Math.abs(a.frame.x - b.frame.x) <= FRAME_TOLERANCE &&
    Math.abs(a.frame.y - b.frame.y) <= FRAME_TOLERANCE
  );
}

/** The XML names a Swift class without its module (`CheckoutButton`), Detox with it (`MyApp.CheckoutButton`). */
function sameClass(a: string, b: string): boolean {
  const bare = (name: string) => {
    const generic = name.indexOf('<');
    const head = generic < 0 ? name : name.slice(0, generic);
    return head.slice(head.lastIndexOf('.') + 1) + (generic < 0 ? '' : name.slice(generic));
  };
  return a === b || bare(a) === bare(b);
}

/**
 * Pairs look-alike views of the XML with look-alike views of Detox. The XML says where a view is only up to the scroll
 * offsets of the views around it, so the views are paired when one shift puts all of them onto Detox's positions.
 *
 * @param views - Look-alikes in the XML
 * @param screenFrames - Frames of the look-alikes in the screen's coordinates, as Detox reports them
 * @returns The position in `screenFrames` of every view, or `undefined` when there is not exactly one such shift, or when
 *   the shift leaves a view with more than one position
 */
export function pairViews(views: ViewNode[], screenFrames: Frame[]): Map<ViewNode, number> | undefined {
  if (views.length !== screenFrames.length || views.length === 0) {
    return undefined;
  }
  if (views.length === 1) {
    return new Map([[views[0], 0]]);
  }
  // Frames by grid cell, so that a position is looked up in constant time
  const cell = ORIGIN_TOLERANCE * 2;
  const cellOf = (value: number) => Math.floor(value / cell);
  const grid = new Map<string, number[]>();
  screenFrames.forEach((frame, i) => {
    const key = `${cellOf(frame.x)},${cellOf(frame.y)}`;
    const bucket = grid.get(key);
    if (bucket) {
      bucket.push(i);
    } else {
      grid.set(key, [i]);
    }
  });
  const near = (x: number, y: number): number[] => {
    const hits: number[] = [];
    for (let cx = cellOf(x) - 1; cx <= cellOf(x) + 1; cx++) {
      for (let cy = cellOf(y) - 1; cy <= cellOf(y) + 1; cy++) {
        for (const i of grid.get(`${cx},${cy}`) ?? []) {
          if (
            Math.abs(screenFrames[i].x - x) <= ORIGIN_TOLERANCE &&
            Math.abs(screenFrames[i].y - y) <= ORIGIN_TOLERANCE
          ) {
            hits.push(i);
          }
        }
      }
    }
    return hits;
  };
  let found: Map<ViewNode, number> | undefined;
  for (const anchor of screenFrames) {
    const [dx, dy] = [anchor.x - views[0].origin.x, anchor.y - views[0].origin.y];
    const options = views.map((view) => near(view.origin.x + dx, view.origin.y + dy));
    if (options.some((hits) => hits.length === 0)) {
      continue; // This shift leaves a view without a position
    }
    // A shift fits when every view has exactly one position and no two share it: with more, which view is which is a guess
    if (options.some((hits) => hits.length > 1) || new Set(options.map(([i]) => i)).size < views.length) {
      return undefined;
    }
    if (found) {
      return undefined;
    }
    found = new Map(views.map((view, i) => [view, options[i][0]]));
  }
  return found;
}

/** Characters that XML 1.0 forbids, even as references (form feed, say), become U+FFFD. */
function clean(text: string): string {
  return text.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '\uFFFD');
}

/** A valid XML name for the name of a Swift type: every other character becomes `_`. */
function toName(name: string): string {
  const valid = name.replace(/[^\p{L}\p{N}_.-]/gu, '_');
  return /^[\p{L}_]/u.test(valid) ? valid : `_${valid}`;
}

function escapeText(text: string, attribute: boolean): string {
  const escaped = clean(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return attribute
    ? escaped.replace(/"/g, '&quot;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;').replace(/\t/g, '&#9;')
    : escaped;
}

class Parser {
  private pos = 0;

  constructor(private readonly text: string) {}

  parse(): RawView[] {
    const root = '<ViewHierarchy>';
    const start = this.text.indexOf(root);
    if (start < 0) {
      throw this.fail('there is no <ViewHierarchy>');
    }
    this.pos = start + root.length;
    return this.children(0, 'ViewHierarchy');
  }

  /** The views up to and including the closing tag of the parent. */
  private children(depth: number, parent: string): RawView[] {
    const views: RawView[] = [];
    for (;;) {
      this.skipSpace();
      if (this.text.startsWith('</', this.pos)) {
        const close = `</${parent}>`;
        if (!this.text.startsWith(close, this.pos)) {
          throw this.fail(`expected ${close}`);
        }
        this.pos += close.length;
        return views;
      }
      views.push(this.view(depth + 1));
    }
  }

  private view(depth: number): RawView {
    const {text} = this;
    if (text[this.pos] !== '<') {
      throw this.fail('expected a tag');
    }
    // The name is a Swift type, which may contain spaces and angle brackets: it ends at the first attribute
    ATTRIBUTE_FROM.lastIndex = this.pos + 1;
    const first = ATTRIBUTE_FROM.exec(text);
    if (!first) {
      throw this.fail('a tag has no attributes');
    }
    const name = text.slice(this.pos + 1, first.index);
    this.pos = first.index;
    const attributes: [string, string][] = [];
    for (;;) {
      ATTRIBUTE.lastIndex = this.pos;
      const attribute = ATTRIBUTE.exec(text);
      if (!attribute) {
        break;
      }
      const [from, key] = [this.pos + attribute[0].length, attribute[1]];
      const end = this.endOfValue(from, key);
      attributes.push([key, text.slice(from, end)]);
      this.pos = end + 1;
    }
    if (text.startsWith(' />', this.pos)) {
      this.pos += 3;
      return {name, attributes, children: []};
    }
    if (text[this.pos] !== '>') {
      throw this.fail(`the tag <${name}> does not end`);
    }
    this.pos++;
    CDATA.lastIndex = this.pos;
    if (CDATA.exec(text)) {
      const close = `]]>\n${' '.repeat(depth)}</${name}>`;
      const end = text.indexOf(close, CDATA.lastIndex);
      if (end < 0) {
        throw this.fail(`the page in <${name}> does not end`);
      }
      const html = text.slice(CDATA.lastIndex, end);
      this.pos = end + close.length;
      return {name, attributes, children: [], html};
    }
    return {name, attributes, children: this.children(depth, name)};
  }

  /**
   * Where the value that starts at `from` ends: at a quote that is followed by a later attribute, or by the end of the
   * tag and a new line. Values are not escaped, so this is the best the layout allows.
   */
  private endOfValue(from: number, key: string): number {
    const {text} = this;
    for (let at = text.indexOf('"', from); at >= 0; at = text.indexOf('"', at + 1)) {
      ATTRIBUTE.lastIndex = at + 1;
      const next = ATTRIBUTE.exec(text);
      TAG_END.lastIndex = at + 1;
      if ((next && next[1] > key) || TAG_END.test(text)) {
        return at;
      }
    }
    throw this.fail(`the value of '${key}' does not end`);
  }

  private skipSpace(): void {
    while (/\s/.test(this.text[this.pos] ?? '')) {
      this.pos++;
    }
  }

  private fail(reason: string): Error {
    const line = this.text.slice(0, this.pos).split('\n').length;
    return new errors.UnknownError(`Detox returned a view hierarchy that cannot be read (line ${line}): ${reason}`);
  }
}
