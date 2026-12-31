import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {importAtomsModule} from '../helpers/atoms-module.js';

// atoms/src references `document`/`TouchEvent` as ambient globals, resolved against whatever
// `installDomGlobals` put on `globalThis`: build fixtures from that same global `document`.
describe('atoms/src/core/events.ts', function () {
  // Regression: https://github.com/appium/appium-remote-debugger/pull/527#discussion_r3745949530
  it('fires a real TouchEvent without the legacy initTouchEvent method', async function () {
    const {fire, EventType} = await importAtomsModule(['core', 'events.ts']);
    const el = document.createElement('div');
    document.body.appendChild(el);
    let seen: Event | null = null;
    el.addEventListener('touchstart', (e) => {
      seen = e;
    });

    // `initTouchEvent` was never standardized, hence the cast
    (TouchEvent.prototype as unknown as {initTouchEvent: () => void}).initTouchEvent = () => {
      throw new Error('initTouchEvent should not be called: it requires a real TouchList');
    };
    try {
      assert.strictEqual(fire(el, EventType.TOUCHSTART), true);
    } finally {
      delete (TouchEvent.prototype as unknown as {initTouchEvent?: unknown}).initTouchEvent;
    }
    assert.ok((seen as unknown) instanceof TouchEvent);
  });
});
