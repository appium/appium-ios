import {errors} from 'appium/driver.js';

const ATTRIBUTE = /[ ]([A-Za-z_][\w.-]*)="/y;
const ATTRIBUTE_FROM = / ([A-Za-z_][\w.-]*)="/g;
const CDATA = /\n[ \t]*<!\[CDATA\[/y;
/** The attributes Detox writes, which only a value can end at. */
const ATTRIBUTES = new Set([
  'alpha',
  'class',
  'focused',
  'height',
  'id',
  'label',
  'tag',
  'text',
  'value',
  'visibility',
  'width',
  'x',
  'y',
]);

/** A view as Detox writes it. */
export interface RawView {
  name: string;
  attributes: [string, string][];
  children: RawView[];
  /** The page of a web view. */
  html?: string;
}

/** Reads the text of Detox's hierarchy into views. */
export class Parser {
  private pos = 0;

  constructor(private readonly text: string) {}

  /** The views below the root `ViewHierarchy`. */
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
      const end = this.endOfValue(from, key, depth);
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

  /** Where the value that starts at `from` ends: at a quote that a later attribute or the end of the tag (as indented) follows. */
  private endOfValue(from: number, key: string, depth: number): number {
    const {text} = this;
    const tagEnd = tagEndAt(depth);
    for (let at = text.indexOf('"', from); at >= 0; at = text.indexOf('"', at + 1)) {
      ATTRIBUTE.lastIndex = at + 1;
      const next = ATTRIBUTE.exec(text);
      tagEnd.lastIndex = at + 1;
      if ((next && ATTRIBUTES.has(next[1]) && next[1] > key) || tagEnd.test(text)) {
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

const TAG_ENDS = new Map<number, RegExp>();

/** What Detox writes after the last attribute of a view at the depth: a leaf, a parent, a web view, or a parent cut at the depth limit. */
function tagEndAt(depth: number): RegExp {
  let tagEnd = TAG_ENDS.get(depth);
  if (!tagEnd) {
    const [here, below, above] = [depth, depth + 1, depth - 1].map((n) => ` {${n}}`);
    tagEnd = new RegExp(`(?: />\\n(?:${here}<|${above}</)|>\\n(?:${below}<|${here}\\t<!\\[CDATA\\[|${here}</))`, 'y');
    TAG_ENDS.set(depth, tagEnd);
  }
  return tagEnd;
}
