import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {importAtomsModule, importAtomsModuleInternal} from '../helpers/atoms-module.js';

describe('atoms/src/core/color.ts', function () {
  describe('standardizeColor', function () {
    it('passes non-color properties through unchanged', async function () {
      const {standardizeColor} = await importAtomsModule(['core', 'color.ts']);
      assert.strictEqual(standardizeColor('display', 'block'), 'block');
    });

    it('standardizes an rgb value of a computed style to rgba', async function () {
      const {standardizeColor} = await importAtomsModule(['core', 'color.ts']);
      assert.strictEqual(standardizeColor('color', 'rgb(255, 0, 0)'), 'rgba(255, 0, 0, 1)');
    });

    it('passes an already-rgb(a) value through as-is (matched, then reassembled unchanged)', async function () {
      const {standardizeColor} = await importAtomsModule(['core', 'color.ts']);
      assert.strictEqual(standardizeColor('color', 'rgba(1, 2, 3, 0.5)'), 'rgba(1, 2, 3, 0.5)');
    });

    it('passes an unparsable color value through unchanged', async function () {
      const {standardizeColor} = await importAtomsModule(['core', 'color.ts']);
      assert.strictEqual(standardizeColor('color', 'not-a-color'), 'not-a-color');
    });
  });

  describe('maybeParseRgbaColor (private helper)', function () {
    async function load() {
      const mod = await importAtomsModuleInternal(['core', 'color.ts'], ['maybeParseRgbaColor']);
      return mod.maybeParseRgbaColor as (s: string) => [number, number, number, number] | null;
    }

    it('parses "rgba(r, g, b, a)"', async function () {
      const maybeParseRgbaColor = await load();
      assert.deepStrictEqual(maybeParseRgbaColor('rgba(10, 20, 30, 0.5)'), [10, 20, 30, 0.5]);
    });

    it('parses the bare "(r, g, b, a)" form (no "rgba" prefix)', async function () {
      const maybeParseRgbaColor = await load();
      assert.deepStrictEqual(maybeParseRgbaColor('(10, 20, 30, 1)'), [10, 20, 30, 1]);
    });

    it('returns null when a component is out of range', async function () {
      const maybeParseRgbaColor = await load();
      assert.strictEqual(maybeParseRgbaColor('rgba(300, 0, 0, 1)'), null);
    });

    it('returns null for a non-matching string', async function () {
      const maybeParseRgbaColor = await load();
      assert.strictEqual(maybeParseRgbaColor('rgb(1, 2, 3)'), null);
    });
  });

  describe('maybeParseRgbColor (private helper)', function () {
    async function load() {
      const mod = await importAtomsModuleInternal(['core', 'color.ts'], ['maybeParseRgbColor']);
      return mod.maybeParseRgbColor as (s: string) => [number, number, number, number] | null;
    }

    it('parses "rgb(r, g, b)", defaulting alpha to 1', async function () {
      const maybeParseRgbColor = await load();
      assert.deepStrictEqual(maybeParseRgbColor('rgb(10, 20, 30)'), [10, 20, 30, 1]);
    });

    it('returns null when a component is out of range', async function () {
      const maybeParseRgbColor = await load();
      assert.strictEqual(maybeParseRgbColor('rgb(999, 0, 0)'), null);
    });

    it('rejects a leading-zero component (not a valid CSS integer)', async function () {
      const maybeParseRgbColor = await load();
      assert.strictEqual(maybeParseRgbColor('rgb(01, 2, 3)'), null);
    });
  });
});
