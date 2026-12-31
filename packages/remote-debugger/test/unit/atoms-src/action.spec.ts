import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {loadAtomsModule} from '../helpers/atoms-module.js';
import {openPage} from '../helpers/webkit.js';

describe('atoms/src/core/action.ts', function () {
  describe('clear', function () {
    it("fires 'input' then 'change', and never the insertion-only 'textInput' (PR #536 review)", async function () {
      const page = await openPage();
      const action = await loadAtomsModule(page, ['core', 'action.ts']);
      const events = await action.evaluate(({clear}) => {
        const input = document.body.appendChild(document.createElement('input'));
        input.value = 'prefilled';
        const seen: string[] = [];
        for (const type of ['textInput', 'input', 'change']) {
          input.addEventListener(type, (e) => seen.push(e.type));
        }
        clear(input);
        return seen;
      });

      // Clearing is a deletion, not an insertion: 'textInput' is spec'd for the latter only
      // (https://w3c.github.io/uievents/event-algo.html#fire-key-input-events), same reasoning
      // updateOnBackspaceOrDelete() in keyboard.ts follows for backspace/delete keystrokes.
      assert.deepStrictEqual(events, ['input', 'change']);
    });
  });
});
