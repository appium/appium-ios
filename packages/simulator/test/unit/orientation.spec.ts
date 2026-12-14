import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import sinon from 'sinon';

import {getOrientation, setOrientation} from '../../lib/extensions/orientation.js';

describe('orientation', function () {
  it('rejects an invalid orientation without reaching the device', async function () {
    const sim: any = {udid: 'sim-udid', _native: {setOrientation: sinon.stub().resolves()}};

    await assert.rejects(setOrientation.call(sim, 'sideways' as any), /'sideways' is not a valid orientation/);
    sinon.assert.notCalled(sim._native.setOrientation);
  });

  it('maps the orientation names to the native values and back', async function () {
    let raw = -1;
    const sim: any = {
      udid: 'sim-udid',
      _native: {
        setOrientation: async (_udid: string, value: number) => {
          raw = value;
        },
        getOrientation: async () => raw,
      },
    };

    await setOrientation.call(sim, 'landscape-left');
    assert.notStrictEqual(raw, -1);
    assert.strictEqual(await getOrientation.call(sim), 'landscape-left');
  });
});
