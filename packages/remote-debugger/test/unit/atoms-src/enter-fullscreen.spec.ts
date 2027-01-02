import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {loadAtomsModule} from '../helpers/atoms-module.js';
import {openPage} from '../helpers/webkit.js';

describe('atoms/src/entrypoints/automation/enter_fullscreen.ts', function () {
  // stubbed, as headless WebKit cannot really enter fullscreen
  async function enter(enabled: boolean, initially: boolean, request: 'resolve' | 'reject') {
    const page = await openPage();
    const atom = await loadAtomsModule(page, ['entrypoints', 'automation', 'enter_fullscreen.ts']);
    return await atom.evaluate(
      async ({default: enterFullscreen}, state) => {
        let fullscreen = state.initially;
        let requests = 0;
        Object.defineProperties(document, {
          fullscreenEnabled: {configurable: true, get: () => state.enabled},
          fullscreenElement: {configurable: true, get: () => (fullscreen ? document.documentElement : null)},
        });
        document.documentElement.requestFullscreen = async () => {
          requests++;
          if (state.request === 'reject') {
            throw new TypeError('not allowed');
          }
          fullscreen = true;
        };
        const result = await new Promise<boolean>((resolve) => enterFullscreen(resolve));
        return {result, requests};
      },
      {enabled, initially, request},
    );
  }

  it('requests fullscreen and reports whether it was entered', async function () {
    assert.deepStrictEqual(await enter(true, false, 'resolve'), {result: true, requests: 1});
    assert.deepStrictEqual(await enter(true, false, 'reject'), {result: false, requests: 1});
  });

  it('does not request fullscreen if it is unsupported or already active', async function () {
    assert.deepStrictEqual(await enter(false, false, 'resolve'), {result: false, requests: 0});
    assert.deepStrictEqual(await enter(true, true, 'resolve'), {result: true, requests: 0});
  });
});
