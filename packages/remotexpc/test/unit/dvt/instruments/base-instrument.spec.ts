import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {BaseInstrument} from '../../../../src/services/ios/dvt/instruments/base-instrument.js';

class DummyInstrument extends BaseInstrument {
  static override readonly IDENTIFIER = 'com.example.dummy';

  getChannel() {
    return this.requireChannel();
  }
}

describe('BaseInstrument', function () {
  it('should throw when accessing the channel before initialize()', function () {
    const instrument = new DummyInstrument({makeChannel: async () => ({})} as any);
    assert.throws(() => instrument.getChannel(), /DummyInstrument channel is not initialized/);
  });

  it('should lazily create and cache the channel using the subclass identifier', async function () {
    const requested: string[] = [];
    const fakeChannel = {id: 1};
    const instrument = new DummyInstrument({
      makeChannel: async (identifier: string) => {
        requested.push(identifier);
        return fakeChannel;
      },
    } as any);

    await instrument.initialize();
    await instrument.initialize();

    assert.deepStrictEqual(requested, ['com.example.dummy']);
    assert.strictEqual(instrument.getChannel(), fakeChannel);
  });
});
