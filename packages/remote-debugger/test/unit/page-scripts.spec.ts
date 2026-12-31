import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {runInNewContext} from 'node:vm';

import {createAsyncCallback, createPagePromise} from '../../lib/page-scripts/async-execute.js';
import {measureDocument, scrollUntilStable} from '../../lib/page-scripts/screenshot.js';
import {toCallExpression, toFunctionBody} from '../../lib/page-scripts/serialize.js';

// Scripts run from their source only, as in the page: without access to their module
function run(script: (...args: any[]) => unknown, globals: object, args: unknown[] = []): any {
  return runInNewContext(`(function () {${toFunctionBody(script)}}).apply(null, args)`, {...globals, args});
}

describe('page scripts', function () {
  describe('measureDocument', function () {
    function measure(direction: string, writingMode: string) {
      const root = {
        clientWidth: 400,
        clientHeight: 700,
        scrollWidth: 1000,
        scrollHeight: 900,
        getAttribute: () => null,
      };
      const result = run(measureDocument, {
        document: {scrollingElement: root, documentElement: root, body: root},
        getComputedStyle: () => ({direction, writingMode}),
        window: {pageXOffset: 5, pageYOffset: 6},
        performance: {timeOrigin: 42},
      });
      // drop the prototype of the other realm
      return {...result};
    }

    const size = {width: 1000, height: 900, scrollX: 5, scrollY: 6, documentId: 42};

    for (const [direction, writingMode, x, y] of [
      ['ltr', 'horizontal-tb', 0, 0],
      ['rtl', 'horizontal-tb', -600, 0],
      ['ltr', 'vertical-rl', -600, 0],
      ['rtl', 'vertical-lr', 0, -200],
    ] as const) {
      it(`returns the origin of a ${direction} ${writingMode} document`, function () {
        assert.deepStrictEqual(measure(direction, writingMode), {x, y, ...size});
      });
    }
  });

  describe('scrollUntilStable', function () {
    function makeGlobals(scrollTo: (window: any, opts: {left: number; top: number}) => void) {
      const window = {pageXOffset: 0, pageYOffset: 0, scrollTo: (opts: any) => scrollTo(window, opts)};
      return {window, performance: {timeOrigin: 42}, setTimeout: (fn: () => void) => setImmediate(fn)};
    }

    it('resolves to true once the position holds', async function () {
      const globals = makeGlobals((window, {left, top}) => {
        window.pageXOffset = left;
        window.pageYOffset = top;
      });
      assert.strictEqual(await run(scrollUntilStable, globals, [1, 2, 42]), true);
      assert.deepStrictEqual([globals.window.pageXOffset, globals.window.pageYOffset], [1, 2]);
    });

    it('resolves to false if the position never holds', async function () {
      assert.strictEqual(
        await run(
          scrollUntilStable,
          makeGlobals(() => {}),
          [1, 2, 42],
        ),
        false,
      );
    });

    it('resolves to null without scrolling on another document', async function () {
      const globals = makeGlobals(() => assert.fail('Must not scroll'));
      assert.strictEqual(await run(scrollUntilStable, globals, [1, 2, 41]), null);
    });
  });

  it('createAsyncCallback resolves the promise of createPagePromise', async function () {
    const context = {window: {} as Record<string, any>};
    const promise = runInNewContext(toCallExpression(createPagePromise, 'result'), context);
    runInNewContext(toCallExpression(createAsyncCallback, 'result'), context)(7);
    assert.strictEqual(await promise, 7);
    assert.strictEqual(context.window.result, promise);
    assert.strictEqual(context.window.resultValue, 7);
  });
});
