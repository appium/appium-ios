import {mkdir, mkdtemp, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

/** Element of the fake app; fields mirror Detox's `getAttributes` answer. */
export interface FakeElement {
  identifier?: string;
  label?: string;
  type?: string;
  text?: string;
  value?: string;
  enabled?: boolean;
  /** Frame in the screen's coordinates, as in Detox's attributes. */
  frame?: {x: number; y: number; width: number; height: number};
  visible?: boolean;
  /** Frame in the superview's coordinates. */
  elementFrame?: {x: number; y: number; width: number; height: number};
  /** Superclasses, nearest first; Detox's `type` matcher also matches subclasses. */
  kinds?: string[];
  /** Name for `within` to point at when the element has no identifier. */
  key?: string;
  /** Identifier (or key) of the containing element (its superview). */
  within?: string;
  /** Identity of the view; defaults to one derived from the element's position. */
  layer?: string;
  /** What a screenshot of the element does: a file is written (default), the file is missing, no path is reported, the path is a directory, or it is outside the data dir (also through a link). */
  screenshot?: 'file' | 'missing' | 'no-path' | 'directory' | 'outside' | 'symlink';
  /** Where the fake app saved the last screenshot. */
  savedTo?: string;
  /** The class as the hierarchy XML writes it, when it is not `type` (a Swift class has no module there). */
  xmlClass?: string;
  /** The frame the XML has, when it is not `elementFrame` (a transformed view). */
  xmlFrame?: {x: number; y: number; width: number; height: number};
  /** The hierarchy XML does not list the view (it changed since). */
  hidden?: boolean;
  /** The page of a web view, as the XML has it. */
  html?: string;
  /** How many times a tap reached the element (also when Detox taps it to focus). */
  taps?: number;
}

/** Bytes the fake app saves as an element screenshot. */
export const FAKE_PNG = Buffer.from('89504e470d0a1a0a', 'hex');

/** Reply function for {@link FakeApp} that answers Detox `invoke` messages from a list of elements. */
export function elementsReply(
  elements: FakeElement[],
  base: (msg: any) => any,
  dataDir = tmpdir(),
): (msg: any) => Promise<any> {
  const matches = (el: FakeElement, p: any): boolean => {
    switch (p.type) {
      case 'id':
        return el.identifier === p.value;
      case 'label':
        return el.label === p.value;
      case 'type':
        return el.type === p.value || (el.kinds ?? []).includes(p.value);
      case 'and':
        return p.predicates.every((sub: any) => matches(el, sub));
      case 'or':
        return p.predicates.some((sub: any) => matches(el, sub));
      case 'ancestor': {
        const parents =
          el.within === undefined ? [] : elements.filter((other) => (other.key ?? other.identifier) === el.within);
        return parents.some(
          (parent) => matches(parent, p.predicate) || matches(parent, {type: 'ancestor', predicate: p.predicate}),
        );
      }
      default:
        throw new Error(`fake app: unsupported predicate ${JSON.stringify(p)}`);
    }
  };
  return async (msg: any) => {
    if (msg.type === 'generateViewHierarchyXml') {
      return {type: 'generateViewHierarchyXmlResult', params: {viewHierarchy: hierarchyXml(elements)}};
    }
    if (msg.type !== 'invoke') {
      return base(msg);
    }
    const {type, action, expectation, predicate, atIndex, params} = msg.params;
    // Detox rejects a class the app does not have while it builds the matcher
    if (
      predicate.type === 'type' &&
      !elements.some((el) => el.type === predicate.value) &&
      predicate.value.startsWith('NoSuch')
    ) {
      return {type: 'testFailed', params: {details: `Unknown class “${predicate.value}”`}};
    }
    const found = elements.filter((el) => matches(el, predicate));
    const target = found[atIndex ?? 0];
    const matcher = `MATCHER(${JSON.stringify(predicate)}) AT INDEX(${atIndex ?? 0})`;
    if (found.length === 0) {
      return {type: 'testFailed', params: {details: `No elements found for “${matcher}”`}};
    }
    if (!target) {
      return {
        type: 'testFailed',
        params: {details: `Index ${atIndex} beyond bounds [0 .. ${found.length - 1}] for “${matcher}”`},
      };
    }
    if (type === 'expectation') {
      return expectation === 'toBeVisible' && target.visible === false
        ? {
            type: 'testFailed',
            params: {
              details:
                "Failed expectation: TOBEVISIBLE WITH MATCHER(...), View “<UIView: 0x1>” is not visible: View is clipped by one or more of its superviews' bounds",
            },
          }
        : {type: 'invokeResult', params: {}};
    }
    switch (action) {
      case 'getAttributes': {
        const attrs = (el: FakeElement) => ({
          ...el,
          className: el.type,
          layer: el.layer ?? `<CALayer: ${elements.indexOf(el)}>`,
        });
        return {
          type: 'invokeResult',
          params: atIndex === undefined && found.length > 1 ? {elements: found.map(attrs)} : attrs(target),
        };
      }
      case 'takeScreenshot': {
        if (target.screenshot === 'no-path') {
          return {type: 'invokeResult', params: {}};
        }
        let screenshotPath = path.join(dataDir, `fake-detox-${elements.indexOf(target)}.png`);
        target.savedTo = screenshotPath;
        if (target.screenshot === 'outside' || target.screenshot === 'symlink') {
          const outside = path.join(await mkdtemp(path.join(tmpdir(), 'fake-detox-outside-')), 'secret.png');
          await writeFile(outside, FAKE_PNG);
          target.savedTo = outside;
          if (target.screenshot === 'symlink') {
            await symlink(outside, screenshotPath);
          } else {
            screenshotPath = outside;
          }
        } else if (target.screenshot === 'directory') {
          await mkdir(screenshotPath, {recursive: true});
        } else if (target.screenshot !== 'missing') {
          await writeFile(screenshotPath, FAKE_PNG);
        }
        return {type: 'invokeResult', params: {screenshotPath}};
      }
      case 'tap':
        target.taps = (target.taps ?? 0) + 1;
        if (target.enabled === false) {
          return {type: 'testFailed', params: {details: 'The view is not hittable'}};
        }
        return {type: 'invokeResult', params: {}};
      case 'typeText':
      case 'clearText':
        // Like Detox: tap to focus first, only then find out the element takes no text
        target.taps = (target.taps ?? 0) + 1;
        if (!['UITextField', 'UITextView'].some((k) => target.type === k || target.kinds?.includes(k))) {
          return {type: 'testFailed', params: {details: 'Element does not support text input'}};
        }
        target.text =
          action === 'clearText'
            ? ''
            : [...params[0]].reduce((text, ch) => (ch === '\b' ? text.slice(0, -1) : text + ch), target.text ?? '');
        return {type: 'invokeResult', params: {}};
      case 'swipe':
      case 'scroll':
      case 'scrollTo':
      case 'longPress':
      case 'multiTap':
      case 'pinch':
      case 'pinchWithAngle':
      case 'replaceText':
      case 'tapReturnKey':
      case 'tapBackspaceKey':
      case 'adjustSliderToPosition':
      case 'setColumnToValue':
      case 'setDatePickerDate':
        if (target.enabled === false) {
          return {type: 'testFailed', params: {details: 'The view is not hittable'}};
        }
        return {type: 'invokeResult', params: {}};
      default:
        return {type: 'error', params: {error: `fake app: unsupported action ${action}`}};
    }
  };
}

/** The view hierarchy as Detox writes it: raw values, empty ones left out, sorted attributes, siblings in reverse. */
function hierarchyXml(elements: FakeElement[]): string {
  const render = (el: FakeElement, depth: number, parent?: FakeElement): string => {
    const {x, y, width, height} = el.xmlFrame ?? el.elementFrame ?? {x: 0, y: 0, width: 0, height: 0};
    const attrs: Record<string, string> = {
      alpha: '1.0',
      class: el.xmlClass ?? el.type ?? 'UIView',
      focused: 'false',
      height: String(Math.trunc(height)),
      id: el.identifier ?? '',
      label: el.label ?? '',
      text: el.type === 'UILabel' || el.type === 'UITextView' ? (el.text ?? '') : '',
      value: el.value ?? '',
      visibility: 'visible',
      width: String(Math.trunc(width)),
      ...(parent ? {x: String(Math.trunc(x)), y: String(Math.trunc(y))} : {}),
    };
    const written = Object.entries(attrs)
      .filter(([, value]) => value !== '')
      .map(([key, value]) => ` ${key}="${value}"`)
      .sort()
      .join('');
    const indent = ' '.repeat(depth);
    const tag = attrs.class;
    const children = elements
      .filter(
        (child) =>
          !child.hidden && (el.key ?? el.identifier) !== undefined && child.within === (el.key ?? el.identifier),
      )
      .reverse();
    if (el.html !== undefined) {
      return `\n${indent}<${tag}${written}>\n${indent}\t<![CDATA[${el.html}]]>\n${indent}</${tag}>`;
    }
    return children.length === 0
      ? `\n${indent}<${tag}${written} />`
      : `\n${indent}<${tag}${written}>${children.map((child) => render(child, depth + 1, el)).join('')}\n${indent}</${tag}>`;
  };
  const roots = elements.filter((el) => !el.hidden && el.within === undefined).reverse();
  return `<?xml version="1.0" encoding="utf-8"?>\n<ViewHierarchy>${roots.map((el) => render(el, 1)).join('')}\n</ViewHierarchy>`;
}
