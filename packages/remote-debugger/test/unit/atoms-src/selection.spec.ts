import assert from 'node:assert/strict';
import {beforeEach, describe, it} from 'node:test';

import type {JSHandle} from 'playwright-core';

import {loadAtomsModule} from '../helpers/atoms-module.js';
import {openPage} from '../helpers/webkit.js';

describe('atoms/src/core/selection.ts', function () {
  let selection: JSHandle<any>;

  beforeEach(async function () {
    const page = await openPage();
    selection = await loadAtomsModule(page, ['core', 'selection.ts']);
    await page.evaluate(() => {
      (window as any).makeContentEditableDiv = (text = '') => {
        const div = document.body.appendChild(document.createElement('div'));
        div.contentEditable = 'true';
        div.textContent = text;
        return div;
      };
    });
  });

  // Simulates atoms/src/core/keyboard.ts's `updateOnCharacter` character-by-character, the same
  // sequence a real keypress loop drives.
  async function typeCharacters(div: JSHandle<any>, characters: string): Promise<void> {
    await selection.evaluate(
      (api, [el, text]) => {
        for (const character of text) {
          const newPos = api.getStart(el) + 1;
          if (!api.supportsSelection(el)) {
            throw new Error('the element does not support selection');
          }
          api.setText(el, character);
          api.setStart(el, newPos);
        }
      },
      [div, characters] as const,
    );
  }

  async function makeContentEditableDiv(text = ''): Promise<JSHandle<any>> {
    return await selection.evaluateHandle((_api, value) => (window as any).makeContentEditableDiv(value), text);
  }

  const textOf = async (div: JSHandle<any>) => await div.evaluate((el) => el.textContent);

  describe('supportsSelection', function () {
    it('is true for an <input>', async function () {
      assert.strictEqual(
        await selection.evaluate(({supportsSelection}) => supportsSelection(document.createElement('input'))),
        true,
      );
    });

    it('is true for a content-editable element (issue #2803)', async function () {
      const div = await makeContentEditableDiv();
      assert.strictEqual(await selection.evaluate((api, el) => api.supportsSelection(el), div), true);
    });

    it('is false for a plain, non-editable element', async function () {
      assert.strictEqual(
        await selection.evaluate(({supportsSelection}) => supportsSelection(document.createElement('div'))),
        false,
      );
    });
  });

  describe('getLength', function () {
    it("returns an <input>'s value length", async function () {
      const length = await selection.evaluate(({getLength}) =>
        getLength(Object.assign(document.createElement('input'), {value: 'hello'})),
      );
      assert.strictEqual(length, 5);
    });

    it("returns a content-editable element's text length", async function () {
      const div = await makeContentEditableDiv('hello');
      assert.strictEqual(await selection.evaluate((api, el) => api.getLength(el), div), 5);
    });
  });

  describe('typing into a content-editable element', function () {
    it('inserts typed characters at the cursor, one at a time', async function () {
      const div = await makeContentEditableDiv();

      await typeCharacters(div, 'abc');

      assert.strictEqual(await textOf(div), 'abc');
      assert.deepStrictEqual(await selection.evaluate((api, el) => api.getEndPoints(el), div), [3, 3]);
    });

    it('replaces backspace-selected text, matching updateOnBackspaceOrDelete', async function () {
      const div = await makeContentEditableDiv();
      await typeCharacters(div, 'abc');

      // Mirrors keyboard.ts's updateOnBackspaceOrDelete for a BACKSPACE with no existing selection.
      const result = await selection.evaluate((api, el) => {
        api.checkCanUpdateSelection(el);
        const before = api.getEndPoints(el);
        api.setStart(el, before[1] - 1);
        api.setEnd(el, before[1]);

        const selected = api.getEndPoints(el);
        const textChanged = !(selected[0] === api.getLength(el) || selected[1] === 0);
        api.setText(el, '');
        return {before, selected, textChanged, text: el.textContent};
      }, div);

      assert.deepStrictEqual(result, {before: [3, 3], selected: [2, 3], textChanged: true, text: 'ab'});
    });

    it('inserts in the middle of existing text when the cursor is repositioned', async function () {
      const div = await makeContentEditableDiv('ac');
      await selection.evaluate((api, el) => api.setCursorPosition(el, 1), div);

      await typeCharacters(div, 'b');

      assert.strictEqual(await textOf(div), 'abc');
    });

    it('fires exactly one cancelable beforeinput and no native input event of its own', async function () {
      const div = await makeContentEditableDiv();
      const events = await div.evaluateHandle((el) => {
        const seen: string[] = [];
        el.addEventListener('beforeinput', (e: Event) => seen.push(e.type));
        el.addEventListener('input', (e: Event) => seen.push(e.type));
        return seen;
      });

      await typeCharacters(div, 'a');

      // Only beforeinput — the caller (keyboard.ts) is solely responsible for firing `input`,
      // avoiding the double `input` event execCommand('insertText') would have produced.
      assert.deepStrictEqual(await events.jsonValue(), ['beforeinput']);
    });

    it('skips the edit when a beforeinput listener calls preventDefault()', async function () {
      const div = await makeContentEditableDiv('a');
      await selection.evaluate((api, el) => {
        api.setCursorPosition(el, 1);
        el.addEventListener('beforeinput', (e: Event) => e.preventDefault());
        api.setText(el, 'b');
      }, div);

      assert.strictEqual(await textOf(div), 'a');
    });
  });
});
