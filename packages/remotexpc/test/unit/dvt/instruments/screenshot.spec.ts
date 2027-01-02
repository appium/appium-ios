import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {Screenshot} from '../../../../src/services/ios/dvt/instruments/screenshot.js';

function createDvt(reply: unknown) {
  const calls: string[] = [];
  const channel = {
    call: (selector: string) => async () => {
      calls.push(selector);
      return 1;
    },
    receiveReply: async () => reply,
  };
  return {calls, dvt: {makeChannel: async () => channel} as any};
}

describe('Screenshot', function () {
  it('should return the captured screenshot buffer', async function () {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const {dvt, calls} = createDvt(png);

    const result = await new Screenshot(dvt).getScreenshot();

    assert.strictEqual(result, png);
    assert.deepStrictEqual(calls, ['takeScreenshot']);
  });

  it('should reject when the device replies with null', async function () {
    const {dvt} = createDvt(null);
    await assert.rejects(new Screenshot(dvt).getScreenshot(), /received null response/);
  });

  it('should reject when the device reply is not a Buffer', async function () {
    const {dvt} = createDvt('not-a-buffer');
    await assert.rejects(new Screenshot(dvt).getScreenshot(), /expected Buffer, got string/);
  });
});
