import {DOMImplementation} from '@xmldom/xmldom';
import type {Document, Element} from '@xmldom/xmldom';
import {errors} from 'appium/driver.js';
import fontoxpath from 'fontoxpath';

import {type RawView, Parser} from './parser.js';
import {clean, escapeText, toName} from './text.js';
import type {ViewNode} from './types.js';
import {assertSupported} from './xpath-guard.js';

const IS_ELEMENT = 1;

/** Detox's view hierarchy XML, read by its layout (it is not well-formed XML), as a tree that XPath can run on. */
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

  /** Well-formed XML of the hierarchy, with no space between elements, so any parser finds the nodes XPath runs on. */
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
   * @throws {errors.InvalidSelectorError} If the expression is malformed, unsupported or does not select views
   */
  async select(expression: string, context?: ViewNode): Promise<ViewNode[]> {
    // oxlint-disable-next-line import/no-named-as-default-member -- fontoxpath is CommonJS: Node ESM sees no named exports
    const {evaluateXPathToAsyncIterator} = fontoxpath;
    assertSupported(expression);
    const views: ViewNode[] = [];
    const reject = (reason: string) => new errors.InvalidSelectorError(`The XPath '${expression}' ${reason}`);
    try {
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
