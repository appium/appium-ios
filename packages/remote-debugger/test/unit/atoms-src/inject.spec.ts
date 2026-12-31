import assert from 'node:assert/strict';
import {beforeEach, describe, it} from 'node:test';

import type {JSHandle} from 'playwright-core';

import {loadAtomsModule} from '../helpers/atoms-module.js';
import {openPage} from '../helpers/webkit.js';

const PRIVATE_NAMES = ['isPlainObjectLike', 'isArrayLike', 'getCache', 'isStale', 'sweep', 'SWEEP_THRESHOLD'];

describe('atoms/src/core/inject.ts', function () {
  let inject: JSHandle<any>;

  beforeEach(async function () {
    const page = await openPage('<div id="a"></div><div id="host"></div>');
    inject = await loadAtomsModule(page, ['core', 'inject.ts'], PRIVATE_NAMES);
  });

  describe('isPlainObjectLike / isArrayLike (private helpers)', function () {
    it('isPlainObjectLike is true for objects and functions, false for primitives and null', async function () {
      const results = await inject.evaluate(({isPlainObjectLike}) =>
        [{}, () => {}, null, 'x', 1].map((value) => isPlainObjectLike(value)),
      );
      assert.deepStrictEqual(results, [true, true, false, false, false]);
    });

    it('isArrayLike is true for real arrays and array-like objects, false otherwise', async function () {
      const results = await inject.evaluate(({isArrayLike}) =>
        [[1, 2], {length: 0}, {}, null, 'a string has a length too'].map((value) => isArrayLike(value)),
      );
      assert.deepStrictEqual(results, [true, true, false, false, false]);
    });
  });

  describe('getCache (private helper)', function () {
    it('initializes a fresh cache on the given document-like object, with a numeric nextId', async function () {
      assert.strictEqual(await inject.evaluate(({getCache}) => typeof getCache({}).nextId), 'number');
    });

    it('returns the same cache object on a repeat call for the same document', async function () {
      assert.ok(
        await inject.evaluate(({getCache}) => {
          const doc = {};
          return getCache(doc) === getCache(doc);
        }),
      );
    });

    it('does not share a cache between two different document-like objects', async function () {
      assert.ok(await inject.evaluate(({getCache}) => getCache({}) !== getCache({})));
    });
  });

  describe('isStale (private helper)', function () {
    it('a closed Window (duck-typed via setInterval) is stale', async function () {
      assert.strictEqual(
        await inject.evaluate(({isStale}) => isStale({}, {setInterval: () => {}, closed: true})),
        true,
      );
    });

    it('an open Window is not stale', async function () {
      assert.strictEqual(
        await inject.evaluate(({isStale}) => isStale({}, {setInterval: () => {}, closed: false})),
        false,
      );
    });

    it('an element still attached to the document is not stale', async function () {
      assert.strictEqual(await inject.evaluate(({isStale}) => isStale(document, document.getElementById('a'))), false);
    });

    it('an element detached from the document is stale', async function () {
      assert.strictEqual(await inject.evaluate(({isStale}) => isStale(document, document.createElement('div'))), true);
    });

    it('an element inside a shadow root attached to the document is not stale', async function () {
      const stale = await inject.evaluate(({isStale}) => {
        const shadowRoot = document.getElementById('host')!.attachShadow({mode: 'open'});
        return isStale(document, shadowRoot.appendChild(document.createElement('span')));
      });
      assert.strictEqual(stale, false);
    });

    it('an element attached to another document is stale', async function () {
      const stale = await inject.evaluate(({isStale}) =>
        isStale(document.implementation.createHTMLDocument(), document.getElementById('a')),
      );
      assert.strictEqual(stale, true);
    });
  });

  describe('wrapValue (exported)', function () {
    it('wraps a ShadowRoot as an element reference instead of recursing on its host back-reference', async function () {
      const {id, w3cId} = await inject.evaluate(({wrapValue, ELEMENT_KEY, W3C_ELEMENT_KEY}) => {
        const wrapped = wrapValue(document.getElementById('host')!.attachShadow({mode: 'open'}));
        return {id: wrapped[ELEMENT_KEY], w3cId: wrapped[W3C_ELEMENT_KEY]};
      });
      assert.strictEqual(typeof id, 'string');
      assert.strictEqual(id, w3cId);
    });
  });

  describe('sweep (private helper)', function () {
    it('removes only the entries of collected elements and of stale strong ones', async function () {
      const result = await inject.evaluate(({getCache, sweep}) => {
        const cache = getCache(document);
        const liveEl = document.getElementById('a')!;
        const detachedEl = document.createElement('div');
        cache.entries.live = {deref: () => liveEl};
        cache.entries.detached = {deref: () => detachedEl};
        cache.entries.collected = {deref: () => undefined};
        cache.entries.closed = {deref: () => ({setInterval: () => {}, closed: true}), strong: true};
        cache.entries.strongLive = {deref: () => liveEl, strong: true};
        cache.entries.strongDetached = {deref: () => detachedEl, strong: true};
        cache.size = 6;

        sweep(cache, document);

        return {keys: Object.keys(cache.entries), size: cache.size};
      });
      assert.deepStrictEqual(result, {keys: ['live', 'detached', 'strongLive'], size: 3});
    });
  });

  describe('addElement / getElement (exported cache API)', function () {
    /** The legacy status code of the error thrown for `key`, or null if it resolves. */
    async function errorCode(key: string): Promise<number | null> {
      return await inject.evaluate(({getElement}, id) => {
        try {
          getElement(id, document);
          return null;
        } catch (err: any) {
          return err.code;
        }
      }, key);
    }

    it('caches an element and round-trips it back out by the returned key', async function () {
      assert.ok(
        await inject.evaluate(({addElement, getElement}) => {
          const el = document.getElementById('a')!;
          return getElement(addElement(el), document) === el;
        }),
      );
    });

    it('returns the same key for the same element added twice', async function () {
      assert.ok(
        await inject.evaluate(({addElement}) => {
          const el = document.getElementById('a')!;
          return addElement(el) === addElement(el);
        }),
      );
    });

    it('getElement throws for an unknown key', async function () {
      assert.strictEqual(await errorCode(':wdc:does-not-exist'), 10);
    });

    for (const key of ['bad%', 'nextId', 'constructor', '__proto__', 'hasOwnProperty', '']) {
      it(`getElement throws a stale element error for the reserved or malformed key '${key}'`, async function () {
        assert.strictEqual(await errorCode(key), 10);
      });
    }

    it('holds elements weakly and windows strongly', async function () {
      const result = await inject.evaluate(({getCache, addElement}) => {
        const el = document.getElementById('a')!;
        const fakeWindow = {setInterval: () => {}, closed: false, ownerDocument: document};
        const {entries, ids} = getCache(document);
        const hasWeakIds = ids instanceof WeakMap;
        const elementIsWeak = entries[addElement(el)] instanceof WeakRef;
        const windowRef = entries[addElement(fakeWindow)];
        return {
          hasWeakIds,
          elementIsWeak,
          windowIsStrong: !(windowRef instanceof WeakRef) && windowRef.deref() === fakeWindow,
        };
      });
      assert.deepStrictEqual(result, {hasWeakIds: true, elementIsWeak: true, windowIsStrong: true});
    });

    it('a detached element is stale, and valid again once re-attached', async function () {
      const key = await inject.evaluate(({addElement}) => {
        const el = document.getElementById('a')!;
        const id = addElement(el);
        (window as any).detached = el;
        el.remove();
        return id;
      });
      assert.strictEqual(await errorCode(key), 10);
      const restored = await inject.evaluate(({addElement, getElement}, id) => {
        const el = document.body.appendChild((window as any).detached);
        return getElement(id, document) === el && addElement(el) === id;
      }, key);
      assert.ok(restored);
    });

    it('a collected element is stale and its entry is dropped', async function () {
      await inject.evaluate(({getCache}) => {
        const cache = getCache(document);
        cache.entries[':wdc:1'] = {deref: () => undefined};
        cache.size = 1;
      });

      assert.strictEqual(await errorCode(':wdc:1'), 10);
      const cache = await inject.evaluate(({getCache}) => {
        const {entries, size} = getCache(document);
        return {keys: Object.keys(entries), size};
      });
      assert.deepStrictEqual(cache, {keys: [], size: 0});
    });

    it('drops closed windows when a new window is added', async function () {
      const {firstId, secondId, keys, size} = await inject.evaluate(({getCache, addElement}) => {
        const fakeWindow = () => ({setInterval: () => {}, closed: false, ownerDocument: document});
        const [first, second] = [fakeWindow(), fakeWindow()];
        const id = addElement(first);
        first.closed = true;
        const nextId = addElement(second);
        const cache = getCache(document);
        return {firstId: id, secondId: nextId, keys: Object.keys(cache.entries), size: cache.size};
      });
      assert.notStrictEqual(secondId, firstId);
      assert.deepStrictEqual(keys, [secondId]);
      assert.strictEqual(size, 1);
    });

    it('sweeps at SWEEP_THRESHOLD, then not before the live entries have doubled', async function () {
      const {threshold, ...result} = await inject.evaluate(({SWEEP_THRESHOLD, getCache, addElement}) => {
        const cache = getCache(document);
        const add = () => addElement(document.body.appendChild(document.createElement('div')));

        for (let i = 0; i < SWEEP_THRESHOLD; i++) {
          cache.entries[`collected-${i}`] = {deref: () => undefined};
        }
        cache.size = SWEEP_THRESHOLD;
        add();
        const sizeAfterSweep = cache.size;
        const firstSweepAt = cache.sweepAt;

        for (let i = 0; i < SWEEP_THRESHOLD; i++) {
          add();
        }
        const secondSweepAt = cache.sweepAt;

        // above the threshold, but below the next sweep
        cache.entries.collected = {deref: () => undefined};
        cache.size++;
        add();
        return {
          threshold: SWEEP_THRESHOLD as number,
          sizeAfterSweep,
          firstSweepAt,
          secondSweepAt,
          keptCollected: 'collected' in cache.entries,
        };
      });
      assert.deepStrictEqual(result, {
        sizeAfterSweep: 1,
        firstSweepAt: threshold,
        secondSweepAt: threshold * 2,
        keptCollected: true,
      });
    });
  });
});
