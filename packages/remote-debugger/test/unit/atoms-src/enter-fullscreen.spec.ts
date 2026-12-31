import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {importAtomsModule} from '../helpers/atoms-module.js';

describe('atoms/src/entrypoints/automation/enter_fullscreen.ts', function () {
  // jsdom has no Fullscreen API
  async function enter(enabled: boolean, initially: boolean, request: 'resolve' | 'reject') {
    const {default: enterFullscreen} = await importAtomsModule(['entrypoints', 'automation', 'enter_fullscreen.ts']);
    let fullscreen = initially;
    let requests = 0;
    Object.defineProperties(document, {
      fullscreenEnabled: {configurable: true, get: () => enabled},
      fullscreenElement: {configurable: true, get: () => (fullscreen ? document.documentElement : null)},
    });
    document.documentElement.requestFullscreen = async () => {
      requests++;
      if (request === 'reject') {
        throw new TypeError('not allowed');
      }
      fullscreen = true;
    };
    const result = await new Promise<boolean>((resolve) => enterFullscreen(resolve));
    return {result, requests};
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
