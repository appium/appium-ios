import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {WEB_ELEMENT_ID_PREFIX, isWebElementId} from '../../../lib/utils/element.js';
import {importAtomsModule, loadAtomsModule} from '../helpers/atoms-module.js';
import {openPage} from '../helpers/webkit.js';

describe('web element id', function () {
  it('has the prefix of the atoms', async function () {
    const {ELEMENT_KEY_PREFIX} = await importAtomsModule(['core', 'inject.ts']);
    assert.strictEqual(WEB_ELEMENT_ID_PREFIX, ELEMENT_KEY_PREFIX);
  });

  it('accepts the ids made by the atoms', async function () {
    const page = await openPage('<div id="a"></div>');
    const inject = await loadAtomsModule(page, ['core', 'inject.ts']);
    const id = await inject.evaluate(({addElement}) => addElement(document.getElementById('a')!));
    assert.strictEqual(isWebElementId(id), true);
  });

  for (const id of [':wdc:1', ':wdc:1628151649325']) {
    it(`accepts '${id}'`, function () {
      assert.strictEqual(isWebElementId(id), true);
    });
  }

  for (const id of ['', ':wdc:', ':wdc:abc', 'wdc:1', ':wdc:1 ', 'nextId', 'bad%', 5, null, undefined, {}]) {
    it(`rejects ${JSON.stringify(id)}`, function () {
      assert.strictEqual(isWebElementId(id), false);
    });
  }
});
