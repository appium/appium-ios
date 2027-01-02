import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {DTX_CONSTANTS, MessageAux} from '../../../../src/services/ios/dvt/dtx-message.js';
import {ProcessControl} from '../../../../src/services/ios/dvt/instruments/process-control.js';

function createChannel(replies: Record<string, unknown> = {}, outputFrames: Array<[string, unknown[]]> = []) {
  const calls: Array<{
    selector: string;
    expectsReply: boolean;
    values: Array<{type: number; value: unknown}>;
  }> = [];
  let nextId = 1;
  const idToSelector = new Map<number, string>();
  const channel = {
    call:
      (selector: string) =>
      async (args?: unknown, expectsReply = true) => {
        const id = nextId++;
        idToSelector.set(id, selector);
        calls.push({
          selector,
          expectsReply,
          values: args instanceof MessageAux ? args.getValues() : [],
        });
        return id;
      },
    receiveReply: async (id: number) => {
      const selector = idToSelector.get(id)!;
      return replies[selector];
    },
    receivePlistWithAux: async () => {
      const frame = outputFrames.shift();
      if (!frame) {
        throw new Error('channel closed');
      }
      return frame;
    },
  };
  return {calls, channel};
}

describe('ProcessControl', function () {
  it('should swap (sig, pid) order as archived objects in sendSignal_toPid_', async function () {
    const {calls, channel} = createChannel({sendSignal_toPid_: {ok: true}});
    const pc = new ProcessControl({makeChannel: async () => channel} as any);

    const res = await pc.signal(4242, 15);

    assert.deepStrictEqual(res, {ok: true});
    assert.strictEqual(calls[0].selector, 'sendSignal_toPid_');
    assert.deepStrictEqual(calls[0].values, [
      {type: DTX_CONSTANTS.AUX_TYPE_OBJECT, value: 15},
      {type: DTX_CONSTANTS.AUX_TYPE_OBJECT, value: 4242},
    ]);
  });

  it('should send killPid_ as a fire-and-forget call', async function () {
    const {calls, channel} = createChannel();
    const pc = new ProcessControl({makeChannel: async () => channel} as any);

    await pc.kill(99);

    assert.deepStrictEqual(calls, [
      {
        selector: 'killPid_',
        expectsReply: false,
        values: [{type: DTX_CONSTANTS.AUX_TYPE_OBJECT, value: 99}],
      },
    ]);
  });

  it('should disable memory limits and reject when the device returns falsy', async function () {
    const ok = createChannel({requestDisableMemoryLimitsForPid_: true});
    await new ProcessControl({makeChannel: async () => ok.channel} as any).disableMemoryLimitForPid(77);
    assert.deepStrictEqual(ok.calls[0].values, [{type: DTX_CONSTANTS.AUX_TYPE_INT32, value: 77}]);

    const fail = createChannel({requestDisableMemoryLimitsForPid_: false});
    await assert.rejects(
      new ProcessControl({makeChannel: async () => fail.channel} as any).disableMemoryLimitForPid(77),
      /Failed to disable memory limit for PID 77/,
    );
  });

  it('should return PID or throw on non-numeric reply for getPidForBundleIdentifier', async function () {
    const found = createChannel({processIdentifierForBundleIdentifier_: 512});
    assert.strictEqual(
      await new ProcessControl({makeChannel: async () => found.channel} as any).getPidForBundleIdentifier(
        'com.example.app',
      ),
      512,
    );

    const bad = createChannel({processIdentifierForBundleIdentifier_: 'oops'});
    await assert.rejects(
      new ProcessControl({makeChannel: async () => bad.channel} as any).getPidForBundleIdentifier('com.example.app'),
      /Unexpected response/,
    );
  });

  it('should launch with defaults and extraOptions, and throw on non-numeric reply', async function () {
    const selector = 'launchSuspendedProcessWithDevicePath_bundleIdentifier_environment_arguments_options_';
    const ok = createChannel({[selector]: 1234});
    const pid = await new ProcessControl({makeChannel: async () => ok.channel} as any).launch({
      bundleId: 'com.example.app',
      arguments: ['--flag'],
      environment: {FOO: 'bar'},
      startSuspended: true,
      killExisting: false,
      extraOptions: {CustomKey: 1},
    });
    assert.strictEqual(pid, 1234);
    assert.deepStrictEqual(
      ok.calls[0].values.map((v) => v.value),
      ['', 'com.example.app', {FOO: 'bar'}, ['--flag'], {StartSuspendedKey: true, KillExisting: false, CustomKey: 1}],
    );

    const fail = createChannel({[selector]: {error: 'not found'}});
    await assert.rejects(
      new ProcessControl({makeChannel: async () => fail.channel} as any).launch({bundleId: 'missing.app'}),
      /Failed to launch process/,
    );
  });

  it('should parse output events with bigint, number, NSDate, and missing timestamps', async function () {
    const {channel} = createChannel({}, [
      ['otherSelector:', ['ignored', 1]],
      ['outputReceived:fromProcess:atTime:', ['too-short']],
      ['outputReceived:fromProcess:atTime:', ['big', 10, 100n]],
      ['outputReceived:fromProcess:atTime:', ['num', 11, 200]],
      ['outputReceived:fromProcess:atTime:', ['ns', 12, {'NS.time': 300.9}]],
      ['outputReceived:fromProcess:atTime:', ['none', 13]],
    ]);
    const pc = new ProcessControl({makeChannel: async () => channel} as any);

    const events = [];
    for await (const ev of pc.outputEvents()) {
      events.push(ev);
    }

    assert.deepStrictEqual(events, [
      {pid: 10, message: 'big', timestamp: 100n},
      {pid: 11, message: 'num', timestamp: 200n},
      {pid: 12, message: 'ns', timestamp: 300n},
      {pid: 13, message: 'none', timestamp: undefined},
    ]);
  });
});
