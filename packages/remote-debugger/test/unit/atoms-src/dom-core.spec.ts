import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {importAtomsModule, loadAtomsModule} from '../helpers/atoms-module.js';
import {openPage} from '../helpers/webkit.js';

// Unlike test/unit/atoms.spec.ts (which evals a compiled, bundled atom in WebKit and asserts on
// the WebDriver-wire response) and test/unit/atoms-loader.spec.ts (which tests lib/atoms.ts's
// Node-side script-generation helpers), this file loads atoms/src/core/dom-core.ts itself as a
// module and calls its functions directly.
//
// `standardizeStyleAttribute` is not exported by dom-core.ts — it's a private helper used only by
// `getAttribute`. It stays that way; `importAtomsModule` reaches it for testing without
// changing the module's real public surface (see test/unit/helpers/atoms-module.ts).
describe('atoms/src/core/dom-core.ts', function () {
  describe('standardizeStyleAttribute (private helper)', function () {
    async function loadStandardizeStyleAttribute() {
      const mod = await importAtomsModule(['core', 'dom-core.ts'], ['standardizeStyleAttribute']);
      return mod.standardizeStyleAttribute as (value: string) => string;
    }

    it('lower-cases property names and appends a trailing semicolon', async function () {
      const standardizeStyleAttribute = await loadStandardizeStyleAttribute();
      assert.strictEqual(standardizeStyleAttribute('Color:RED;Background:BLUE'), 'color:RED;background:BLUE;');
    });

    it('already has a trailing semicolon, so does not double it', async function () {
      const standardizeStyleAttribute = await loadStandardizeStyleAttribute();
      assert.strictEqual(standardizeStyleAttribute('color:red;'), 'color:red;');
    });

    it('does not split on a semicolon inside a quoted value (e.g. a font-family list)', async function () {
      const standardizeStyleAttribute = await loadStandardizeStyleAttribute();
      assert.strictEqual(standardizeStyleAttribute(`content:"a;b";Color:red`), `content:"a;b";color:red;`);
    });

    it('ignores a malformed declaration with no colon', async function () {
      const standardizeStyleAttribute = await loadStandardizeStyleAttribute();
      assert.strictEqual(standardizeStyleAttribute('not-a-declaration;color:red'), 'color:red;');
    });

    it('returns an empty trailing-semicolon string for an empty input', async function () {
      const standardizeStyleAttribute = await loadStandardizeStyleAttribute();
      assert.strictEqual(standardizeStyleAttribute(''), ';');
    });
  });

  /** Loads dom-core.ts into a page with the given markup. */
  async function load(html: string) {
    const page = await openPage(html);
    return await loadAtomsModule(page, ['core', 'dom-core.ts']);
  }

  describe('getAttribute', function () {
    it('for the style attribute, reads the live style object rather than the raw attribute text', async function () {
      // No trailing semicolon in the source markup; the element's `style.cssText` getter (not the
      // raw attribute string) is the one that normalizes this, which is what proves `getAttribute`
      // reads through `.style.cssText` here rather than falling through to `getAttributeNode`.
      const domCore = await load('<div style="color:red"></div>');
      const values = await domCore.evaluate(({getAttribute}) => {
        const el = document.querySelector('div')!;
        return [el.getAttribute('style'), getAttribute(el, 'style')];
      });
      assert.deepStrictEqual(values, ['color:red', 'color: red;']);
    });

    it('returns null for an attribute that is not present', async function () {
      const domCore = await load('<div></div>');
      assert.strictEqual(
        await domCore.evaluate(({getAttribute}) => getAttribute(document.querySelector('div')!, 'data-missing')),
        null,
      );
    });

    it('keeps the case of an SVG attribute name', async function () {
      const domCore = await load('<svg viewBox="0 0 1 1"></svg>');
      assert.strictEqual(
        await domCore.evaluate(({getAttribute}) => getAttribute(document.querySelector('svg')!, 'viewBox')),
        '0 0 1 1',
      );
    });

    it('is case-insensitive on the attribute name of an HTML element', async function () {
      const domCore = await load('<div data-foo="bar"></div>');
      assert.strictEqual(
        await domCore.evaluate(({getAttribute}) => getAttribute(document.querySelector('div')!, 'DATA-FOO')),
        'bar',
      );
    });
  });

  describe('isElement', function () {
    it('matches by tag name, case-insensitively on the requested name', async function () {
      const domCore = await load('<input type="text" />');
      const matches = await domCore.evaluate(({isElement}) => {
        const el = document.querySelector('input')!;
        return [isElement(el, 'INPUT'), isElement(el, 'select')];
      });
      assert.deepStrictEqual(matches, [true, false]);
    });

    it('returns true for any element when no tag name is given', async function () {
      const domCore = await load('<div></div>');
      const matches = await domCore.evaluate(({isElement}) => [
        isElement(document.querySelector('div')),
        isElement(document),
      ]);
      assert.deepStrictEqual(matches, [true, false]);
    });
  });

  describe('isSelectable / isSelected', function () {
    it('a checkbox is selectable, and reflects its checked state', async function () {
      const domCore = await load('<input type="checkbox" checked />');
      const state = await domCore.evaluate(({isSelectable, isSelected}) => {
        const el = document.querySelector('input')!;
        return [isSelectable(el), isSelected(el)];
      });
      assert.deepStrictEqual(state, [true, true]);
    });

    it('a plain div is not selectable, and isSelected throws for it', async function () {
      const domCore = await load('<div></div>');
      assert.strictEqual(
        await domCore.evaluate(({isSelectable}) => isSelectable(document.querySelector('div')!)),
        false,
      );
      await assert.rejects(domCore.evaluate(({isSelected}) => isSelected(document.querySelector('div')!)));
    });
  });
});
