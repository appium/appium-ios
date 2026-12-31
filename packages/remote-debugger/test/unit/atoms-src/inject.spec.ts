import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {JSDOM} from 'jsdom';

import {importAtomsModule, importAtomsModuleInternal} from '../helpers/atoms-module.js';

describe('atoms/src/core/inject.ts', function () {
  describe('isPlainObjectLike / isArrayLike (private helpers)', function () {
    async function load() {
      return importAtomsModuleInternal(['core', 'inject.ts'], ['isPlainObjectLike', 'isArrayLike']);
    }

    it('isPlainObjectLike is true for objects and functions, false for primitives and null', async function () {
      const {isPlainObjectLike} = await load();
      assert.strictEqual(isPlainObjectLike({}), true);
      assert.strictEqual(
        isPlainObjectLike(() => {}),
        true,
      );
      assert.strictEqual(isPlainObjectLike(null), false);
      assert.strictEqual(isPlainObjectLike('x'), false);
      assert.strictEqual(isPlainObjectLike(1), false);
    });

    it('isArrayLike is true for real arrays and array-like objects, false otherwise', async function () {
      const {isArrayLike} = await load();
      assert.strictEqual(isArrayLike([1, 2]), true);
      assert.strictEqual(isArrayLike({length: 0}), true);
      assert.strictEqual(isArrayLike({}), false);
      assert.strictEqual(isArrayLike(null), false);
      assert.strictEqual(isArrayLike('a string has a length too'), false);
    });
  });

  describe('getCache (private helper)', function () {
    async function load() {
      const mod = await importAtomsModuleInternal(['core', 'inject.ts'], ['getCache']);
      return mod.getCache as (doc?: any) => Record<string, unknown> & {nextId?: number};
    }

    it('initializes a fresh cache on the given document-like object, with a numeric nextId', async function () {
      const getCache = await load();
      const doc: any = {};
      const cache = getCache(doc);
      assert.strictEqual(typeof cache.nextId, 'number');
    });

    it('returns the same cache object on a repeat call for the same document', async function () {
      const getCache = await load();
      const doc: any = {};
      assert.strictEqual(getCache(doc), getCache(doc));
    });

    it('does not share a cache between two different document-like objects', async function () {
      const getCache = await load();
      const cacheA = getCache({} as any);
      const cacheB = getCache({} as any);
      assert.notStrictEqual(cacheA, cacheB);
    });
  });

  describe('isStale (private helper)', function () {
    async function load() {
      const mod = await importAtomsModuleInternal(['core', 'inject.ts'], ['isStale']);
      return mod.isStale as (doc: any, el: any) => boolean;
    }

    it('a closed Window (duck-typed via setInterval) is stale', async function () {
      const isStale = await load();
      const fakeWindow = {setInterval: () => {}, closed: true};
      assert.strictEqual(isStale({} as any, fakeWindow), true);
    });

    it('an open Window is not stale', async function () {
      const isStale = await load();
      const fakeWindow = {setInterval: () => {}, closed: false};
      assert.strictEqual(isStale({} as any, fakeWindow), false);
    });

    it('an element still attached to the document is not stale', async function () {
      const isStale = await load();
      const {window} = new JSDOM('<div id="attached"></div>');
      const el = window.document.getElementById('attached')!;
      assert.strictEqual(isStale(window.document, el), false);
    });

    it('an element detached from the document is stale', async function () {
      const isStale = await load();
      const {window} = new JSDOM('<body></body>');
      const el = window.document.createElement('div'); // never appended
      assert.strictEqual(isStale(window.document, el), true);
    });

    it('an element inside a shadow root attached to the document is not stale', async function () {
      const isStale = await load();
      const {window} = new JSDOM('<div id="host"></div>');
      const host = window.document.getElementById('host')!;
      const shadowRoot = host.attachShadow({mode: 'open'});
      const inner = window.document.createElement('span');
      shadowRoot.appendChild(inner);
      assert.strictEqual(isStale(window.document, inner), false);
    });

    it('an element attached to another document is stale', async function () {
      const isStale = await load();
      const {window} = new JSDOM('<span></span>');
      const other = new JSDOM('').window;
      assert.strictEqual(isStale(other.document, window.document.querySelector('span')), true);
    });
  });

  describe('wrapValue (exported)', function () {
    it('wraps a ShadowRoot as an element reference instead of recursing on its host back-reference', async function () {
      const {wrapValue, ELEMENT_KEY, W3C_ELEMENT_KEY} = await importAtomsModule(['core', 'inject.ts']);
      const {window} = new JSDOM('<div id="host"></div>');
      const host = window.document.getElementById('host')!;
      const shadowRoot = host.attachShadow({mode: 'open'});

      const wrapped = wrapValue(shadowRoot) as Record<string, unknown>;
      assert.strictEqual(typeof wrapped[ELEMENT_KEY], 'string');
      assert.strictEqual(wrapped[ELEMENT_KEY], wrapped[W3C_ELEMENT_KEY]);
    });
  });

  describe('sweep (private helper)', function () {
    it('removes only the entries of collected elements and of stale strong ones', async function () {
      const {getCache, sweep} = await importAtomsModuleInternal(['core', 'inject.ts'], ['getCache', 'sweep']);
      const {window} = new JSDOM('<div id="attached"></div>');
      const doc = window.document;

      const cache = getCache(doc);
      const liveEl = doc.getElementById('attached')!;
      const detachedEl = doc.createElement('div');
      cache.entries.live = {deref: () => liveEl};
      cache.entries.detached = {deref: () => detachedEl};
      cache.entries.collected = {deref: () => undefined};
      cache.entries.closed = {deref: () => ({setInterval: () => {}, closed: true}), strong: true};
      cache.entries.strongLive = {deref: () => liveEl, strong: true};
      cache.entries.strongDetached = {deref: () => detachedEl, strong: true};
      cache.size = 6;

      sweep(cache, doc);

      assert.deepStrictEqual(Object.keys(cache.entries), ['live', 'detached', 'strongLive']);
      assert.strictEqual(cache.size, 3);
    });
  });

  describe('addElement / getElement (exported cache API)', function () {
    it('caches an element and round-trips it back out by the returned key', async function () {
      const {addElement, getElement} = await importAtomsModule(['core', 'inject.ts']);
      const {window} = new JSDOM('<div id="a"></div>');
      const el = window.document.getElementById('a')!;
      const key = addElement(el);
      assert.strictEqual(getElement(key, window.document), el);
    });

    it('returns the same key for the same element added twice', async function () {
      const {addElement} = await importAtomsModule(['core', 'inject.ts']);
      const {window} = new JSDOM('<div id="a"></div>');
      const el = window.document.getElementById('a')!;
      assert.strictEqual(addElement(el), addElement(el));
    });

    it('getElement throws for an unknown key', async function () {
      const {getElement} = await importAtomsModule(['core', 'inject.ts']);
      const {window} = new JSDOM('<div></div>');
      assert.throws(() => getElement(':wdc:does-not-exist', window.document));
    });

    for (const key of ['bad%', 'nextId', 'constructor', '__proto__', 'hasOwnProperty', '']) {
      it(`getElement throws a stale element error for the reserved or malformed key '${key}'`, async function () {
        const {getElement} = await importAtomsModule(['core', 'inject.ts']);
        const {window} = new JSDOM('<div></div>');
        assert.throws(
          () => getElement(key, window.document),
          (err: any) => err.code === 10,
        );
      });
    }

    it('holds elements weakly and windows strongly', async function () {
      const {getCache, addElement} = await importAtomsModuleInternal(['core', 'inject.ts'], ['getCache']);
      const {window} = new JSDOM('<div id="a"></div>');
      const el = window.document.getElementById('a')!;
      const fakeWindow = {setInterval: () => {}, closed: false, ownerDocument: window.document};
      const {entries, ids} = getCache(window.document);

      assert.ok(ids instanceof WeakMap);
      assert.ok(entries[addElement(el)] instanceof WeakRef);
      const windowRef = entries[addElement(fakeWindow)];
      assert.ok(!(windowRef instanceof WeakRef));
      assert.strictEqual(windowRef.deref(), fakeWindow);
    });

    it('a detached element is stale, and valid again once re-attached', async function () {
      const {addElement, getElement} = await importAtomsModule(['core', 'inject.ts']);
      const {window} = new JSDOM('<body></body>');
      const el = window.document.createElement('div');
      window.document.body.appendChild(el);
      const key = addElement(el);

      el.remove();
      assert.throws(
        () => getElement(key, window.document),
        (err: any) => err.code === 10,
      );
      window.document.body.appendChild(el);
      assert.strictEqual(getElement(key, window.document), el);
      assert.strictEqual(addElement(el), key);
    });

    it('a collected element is stale and its entry is dropped', async function () {
      const {getCache, getElement} = await importAtomsModuleInternal(['core', 'inject.ts'], ['getCache']);
      const {window} = new JSDOM('<body></body>');
      const cache = getCache(window.document);
      cache.entries[':wdc:1'] = {deref: () => undefined};
      cache.size = 1;

      assert.throws(
        () => getElement(':wdc:1', window.document),
        (err: any) => err.code === 10,
      );
      assert.deepStrictEqual(Object.keys(cache.entries), []);
      assert.strictEqual(cache.size, 0);
    });

    it('drops closed windows when a new window is added', async function () {
      const {getCache, addElement} = await importAtomsModuleInternal(['core', 'inject.ts'], ['getCache']);
      const {window} = new JSDOM('<div></div>');
      const fakeWindow = () => ({setInterval: () => {}, closed: false, ownerDocument: window.document});
      const [first, second] = [fakeWindow(), fakeWindow()];
      const firstId = addElement(first);

      first.closed = true;
      const secondId = addElement(second);

      const cache = getCache(window.document);
      assert.notStrictEqual(secondId, firstId);
      assert.deepStrictEqual(Object.keys(cache.entries), [secondId]);
      assert.strictEqual(cache.size, 1);
    });

    it('sweeps at SWEEP_THRESHOLD, then not before the live entries have doubled', async function () {
      const {SWEEP_THRESHOLD, getCache, addElement} = await importAtomsModuleInternal(
        ['core', 'inject.ts'],
        ['SWEEP_THRESHOLD', 'getCache'],
      );
      const {window} = new JSDOM('<body></body>');
      const doc = window.document;
      const cache = getCache(doc);
      const add = () => addElement(doc.body.appendChild(doc.createElement('div')));

      for (let i = 0; i < SWEEP_THRESHOLD; i++) {
        cache.entries[`collected-${i}`] = {deref: () => undefined};
      }
      cache.size = SWEEP_THRESHOLD;
      add();
      assert.strictEqual(cache.size, 1);
      assert.strictEqual(cache.sweepAt, SWEEP_THRESHOLD);

      for (let i = 0; i < SWEEP_THRESHOLD; i++) {
        add();
      }
      assert.strictEqual(cache.sweepAt, SWEEP_THRESHOLD * 2);

      // above the threshold, but below the next sweep
      cache.entries.collected = {deref: () => undefined};
      cache.size++;
      add();
      assert.ok('collected' in cache.entries);
    });
  });
});
