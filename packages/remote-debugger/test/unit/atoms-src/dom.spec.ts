import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {importAtomsModule, loadAtomsModule} from '../helpers/atoms-module.js';
import {openPage} from '../helpers/webkit.js';

const NAMES = [
  'toCamelCase',
  'trimExcludingNonBreakingSpace',
  'concatenateCleanedLines',
  'getAreaRelativeRect',
  'appendVisibleTextLinesFromTextNode',
];

describe('atoms/src/core/dom.ts', function () {
  describe('toCamelCase (private helper)', function () {
    it('converts a kebab-case CSS property name to camelCase', async function () {
      const {toCamelCase} = await importAtomsModule(['core', 'dom.ts'], NAMES);
      assert.strictEqual(toCamelCase('background-color'), 'backgroundColor');
      assert.strictEqual(toCamelCase('color'), 'color');
    });
  });

  describe('trimExcludingNonBreakingSpace (private helper)', function () {
    it('trims regular leading/trailing whitespace', async function () {
      const {trimExcludingNonBreakingSpace} = await importAtomsModule(['core', 'dom.ts'], NAMES);
      assert.strictEqual(trimExcludingNonBreakingSpace('  \t hello \n '), 'hello');
    });

    it('leaves a leading/trailing non-breaking space untouched', async function () {
      const {trimExcludingNonBreakingSpace} = await importAtomsModule(['core', 'dom.ts'], NAMES);
      const nbsp = String.fromCharCode(0xa0);
      assert.strictEqual(trimExcludingNonBreakingSpace(`${nbsp}hello${nbsp}`), `${nbsp}hello${nbsp}`);
    });
  });

  describe('concatenateCleanedLines (private helper)', function () {
    it('joins lines with newlines, trims the overall result, and converts NBSP to a regular space', async function () {
      const {concatenateCleanedLines} = await importAtomsModule(['core', 'dom.ts'], NAMES);
      const nbsp = String.fromCharCode(0xa0);
      assert.strictEqual(concatenateCleanedLines(['  a  ', `b${nbsp}c`, '  ']), `a\nb c`);
    });
  });

  /** Loads dom.ts, with the private helpers, into a page with the given markup. */
  async function load(html?: string) {
    const page = await openPage(html);
    return await loadAtomsModule(page, ['core', 'dom.ts'], NAMES);
  }

  describe('getAreaRelativeRect (private helper)', function () {
    async function getRect(shape: string, coords: string): Promise<number[]> {
      const dom = await load(`<map><area shape="${shape}" coords="${coords}" /></map>`);
      return await dom.evaluate(({getAreaRelativeRect}) => {
        const {left, top, width, height} = getAreaRelativeRect(document.querySelector('area'));
        return [left, top, width, height];
      });
    }

    it('computes a rect for shape="rect"', async function () {
      assert.deepStrictEqual(await getRect('rect', '10,20,110,70'), [10, 20, 100, 50]);
    });

    it('computes a bounding rect for shape="circle"', async function () {
      assert.deepStrictEqual(await getRect('circle', '50,50,10'), [40, 40, 20, 20]);
    });

    it('returns a zero-size rect for an unsupported shape', async function () {
      assert.deepStrictEqual(await getRect('default', ''), [0, 0, 0, 0]);
    });
  });

  describe('appendVisibleTextLinesFromTextNode (private helper)', function () {
    async function run(text: string, whitespace: string | null, textTransform: string | null): Promise<string> {
      const dom = await load();
      return await dom.evaluate(
        ({appendVisibleTextLinesFromTextNode}, args) => {
          const lines: string[] = [''];
          appendVisibleTextLinesFromTextNode(
            document.createTextNode(args.text),
            lines,
            args.whitespace,
            args.textTransform,
          );
          return lines.join('\n');
        },
        {text, whitespace, textTransform},
      );
    }

    it('strips zero-width characters before they can be mistaken for regular spaces', async function () {
      const zeroWidthSpace = String.fromCharCode(0x200b);
      const result = await run(`a${zeroWidthSpace}b`, 'normal', null);
      assert.strictEqual(result, 'ab');
    });

    it('capitalizes the first letter of each word', async function () {
      const result = await run('hello world', 'normal', 'capitalize');
      assert.strictEqual(result, 'Hello World');
    });

    it('does not treat an underscore as a word separator (protects snake_case)', async function () {
      const result = await run('hello_world', 'normal', 'capitalize');
      assert.strictEqual(result, 'Hello_world');
    });

    it('uppercase/lowercase transforms apply to the whole text', async function () {
      assert.strictEqual(await run('Hello', 'normal', 'uppercase'), 'HELLO');
      assert.strictEqual(await run('Hello', 'normal', 'lowercase'), 'hello');
    });

    it('collapses runs of breaking whitespace to a single space for normal/nowrap', async function () {
      const result = await run('a   b\tc', 'normal', null);
      assert.strictEqual(result, 'a b c');
    });

    it('preserves whitespace runs (as non-breaking spaces) for pre/pre-wrap', async function () {
      const nbsp = String.fromCharCode(0xa0);
      const result = await run('a  b', 'pre', null);
      assert.strictEqual(result, `a${nbsp}${nbsp}b`);
    });
  });

  describe('getActiveElement (exported)', function () {
    it('pierces into an open shadow root to find the actual focused element (appium/appium#16697)', async function () {
      // document.activeElement alone only ever reports the shadow host, not the focused element
      // inside it, which broke keyboard focus-tracking for custom elements like a masked input.
      const dom = await load('<div id="host"></div>');
      const result = await dom.evaluate(({getActiveElement}) => {
        const host = document.getElementById('host')!;
        const input = host.attachShadow({mode: 'open'}).appendChild(document.createElement('input'));
        input.focus();
        return [document.activeElement === host, getActiveElement(document) === input];
      });
      assert.deepStrictEqual(result, [true, true]);
    });

    it('returns the top-level active element when there is no shadow root involved', async function () {
      const dom = await load('<input id="a"/>');
      assert.ok(
        await dom.evaluate(({getActiveElement}) => {
          const el = document.getElementById('a')!;
          el.focus();
          return getActiveElement(document) === el;
        }),
      );
    });

    it('falls back to the document body when nothing is explicitly focused', async function () {
      const dom = await load();
      assert.ok(await dom.evaluate(({getActiveElement}) => getActiveElement(document) === document.body));
    });
  });
});
