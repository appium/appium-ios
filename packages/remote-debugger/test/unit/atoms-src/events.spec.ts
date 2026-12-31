import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {loadAtomsModule} from '../helpers/atoms-module.js';
import {openPage} from '../helpers/webkit.js';

describe('atoms/src/core/events.ts', function () {
  // Regression: https://github.com/appium/appium-remote-debugger/pull/527#discussion_r3745949530
  it('fires a real TouchEvent without the legacy initTouchEvent method', async function () {
    const page = await openPage();
    const events = await loadAtomsModule(page, ['core', 'events.ts']);
    const result = await events.evaluate(({fire, EventType}) => {
      const el = document.body.appendChild(document.createElement('div'));
      let seen: Event | null = null;
      el.addEventListener('touchstart', (e) => {
        seen = e;
      });
      // `initTouchEvent` was never standardized, hence the cast
      (TouchEvent.prototype as unknown as {initTouchEvent: () => void}).initTouchEvent = () => {
        throw new Error('initTouchEvent should not be called: it requires a real TouchList');
      };
      return {fired: fire(el, EventType.TOUCHSTART), isTouchEvent: (seen as unknown) instanceof TouchEvent};
    });
    assert.deepStrictEqual(result, {fired: true, isTouchEvent: true});
  });
});
