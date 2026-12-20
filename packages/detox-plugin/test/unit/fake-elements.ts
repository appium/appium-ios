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
  /** Identifier of the containing element (its superview). */
  within?: string;
  /** Identity of the view; defaults to one derived from the element's position. */
  layer?: string;
  /** What a screenshot of the element does: a file is written (default), the file is missing, no path is reported, the path is a directory, or it is outside the data dir (also through a link). */
  screenshot?: 'file' | 'missing' | 'no-path' | 'directory' | 'outside' | 'symlink';
  /** Where the fake app saved the last screenshot. */
  savedTo?: string;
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
        const parents = el.within === undefined ? [] : elements.filter((other) => other.identifier === el.within);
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

/** The view hierarchy as Detox writes it: the tag is the class, the frame is in the superview's coordinates. */
function hierarchyXml(elements: FakeElement[]): string {
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const render = (el: FakeElement): string => {
    const {x, y, width, height} = el.elementFrame ?? {x: 0, y: 0, width: 0, height: 0};
    const attrs = [
      `class="${el.type ?? 'UIView'}"`,
      ...(el.identifier === undefined ? [] : [`id="${escape(el.identifier)}"`]),
      ...(el.label === undefined ? [] : [`label="${escape(el.label)}"`]),
      ...(el.text === undefined ? [] : [`text="${escape(el.text)}"`]),
      `x="${x}" y="${y}" width="${width}" height="${height}"`,
    ].join(' ');
    // As in the real XML, a Swift generic such as `Hosting<Content>` is written as it is, and siblings come in reverse
    const tag = el.type ?? 'UIView';
    const children = elements
      .filter((child) => el.identifier !== undefined && child.within === el.identifier)
      .reverse();
    return `<${tag} ${attrs}>${children.map(render).join('')}</${tag}>`;
  };
  const roots = elements.filter((el) => el.within === undefined).reverse();
  return `<?xml version="1.0" encoding="utf-8"?><ViewHierarchy>${roots.map(render).join('')}</ViewHierarchy>`;
}
