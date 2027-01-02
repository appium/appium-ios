import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {MessageAux} from '../../../../src/services/ios/dvt/dtx-message.js';
import {Graphics} from '../../../../src/services/ios/dvt/instruments/graphics.js';

describe('Graphics', function () {
  it('should start sampling, yield plist frames, and stop sampling when iteration ends', async function () {
    const events: string[] = [];
    const queue = [{fps: 60}, {fps: 59}];
    const channel = {
      call: (selector: string) => async (args?: unknown) => {
        if (args instanceof MessageAux) {
          events.push(`call ${selector} ${JSON.stringify(args.getValues().map((v) => v.value))}`);
        } else {
          events.push(`call ${selector}`);
        }
        return 1;
      },
      receiveReply: async () => {
        events.push('reply');
      },
      receivePlist: async () => queue.shift(),
    };
    const graphics = new Graphics({makeChannel: async () => channel} as any);

    const received: unknown[] = [];
    for await (const frame of graphics.messages()) {
      received.push(frame);
      if (received.length === 2) {
        break;
      }
    }

    assert.deepStrictEqual(received, [{fps: 60}, {fps: 59}]);
    assert.deepStrictEqual(events, ['call startSamplingAtTimeInterval_ [0]', 'reply', 'call stopSampling']);
  });

  it('should stop sampling when receivePlist throws', async function () {
    let stopCalled = 0;
    const channel = {
      call: (selector: string) => async () => {
        if (selector === 'stopSampling') {
          stopCalled++;
        }
        return 1;
      },
      receiveReply: async () => {},
      receivePlist: async () => {
        throw new Error('channel closed');
      },
    };
    const graphics = new Graphics({makeChannel: async () => channel} as any);

    await assert.rejects(async () => {
      for await (const _frame of graphics.messages()) {
        assert.fail('should not yield');
      }
    }, /channel closed/);
    assert.strictEqual(stopCalled, 1);
  });
});
