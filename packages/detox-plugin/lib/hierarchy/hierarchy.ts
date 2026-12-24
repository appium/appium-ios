import {type RawView, Parser} from './parser.js';
import {escapeText, toName} from './text.js';
import type {ViewNode} from './types.js';
import {ancestorsOf} from './views.js';

/** Detox's view hierarchy XML, read by its layout (it is not well-formed XML), as the views and as well-formed XML. */
export class Hierarchy {
  readonly views: ViewNode[] = [];
  private readonly idCounts = new Map<string, number>();
  private readonly windows: RawView[];
  private xml?: string;

  private constructor(windows: RawView[]) {
    this.windows = windows;
    const build = (raw: RawView, parent?: ViewNode): void => {
      const attrs = new Map(raw.attributes);
      const number = (name: string) => (Number.isFinite(Number(attrs.get(name))) ? Number(attrs.get(name)) : 0);
      const frame = {x: number('x'), y: number('y'), width: number('width'), height: number('height')};
      const view: ViewNode = {
        index: this.views.length,
        parent,
        className: attrs.get('class') ?? raw.name,
        id: attrs.get('id') ?? '',
        label: attrs.get('label') ?? '',
        frame,
        origin: {x: (parent?.origin.x ?? 0) + frame.x, y: (parent?.origin.y ?? 0) + frame.y},
      };
      this.views.push(view);
      if (view.id) {
        this.idCounts.set(view.id, (this.idCounts.get(view.id) ?? 0) + 1);
      }
      raw.children.forEach((child) => build(child, view));
    };
    windows.forEach((raw) => build(raw));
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
    this.xml ??= `<?xml version="1.0" encoding="utf-8"?>\n<ViewHierarchy>${this.windows.map(write).join('')}</ViewHierarchy>`;
    return this.xml;
  }

  /** Whether exactly one view has the id. */
  isUniqueId(id: string): boolean {
    return this.idCounts.get(id) === 1;
  }

  /** A view with a unique id that contains the view, to narrow the search for a view that has no id. */
  anchorOf(view: ViewNode): ViewNode | undefined {
    for (const parent of ancestorsOf(view)) {
      if (parent.id && this.isUniqueId(parent.id)) {
        return parent;
      }
    }
    return undefined;
  }
}
