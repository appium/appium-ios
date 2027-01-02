import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {MessageAux} from '../../../../src/services/ios/dvt/dtx-message.js';
import {DeviceInfo} from '../../../../src/services/ios/dvt/instruments/device-info.js';
import {Sysmontap} from '../../../../src/services/ios/dvt/instruments/sysmontap.js';

function createDvt(
  plists: unknown[] = [],
  opts: {
    processAttrs?: string[];
    systemAttrs?: string[];
    onCall?: (selector: string, args: unknown[]) => void | Promise<void>;
  } = {},
) {
  const calls: Array<{selector: string; expectsReply: boolean; args: unknown[]}> = [];
  const makeChannel = async (identifier: string) => {
    if (identifier === DeviceInfo.IDENTIFIER) {
      let lastSelector = '';
      return {
        call: (selector: string) => async () => {
          lastSelector = selector;
          return 1;
        },
        receiveReply: async () =>
          lastSelector === 'sysmonProcessAttributes'
            ? (opts.processAttrs ?? ['pid', 'name'])
            : (opts.systemAttrs ?? ['cpuCount']),
      };
    }

    return {
      call:
        (selector: string) =>
        async (args?: unknown, expectsReply = true) => {
          const values = args instanceof MessageAux ? args.getValues().map((v) => v.value) : [];
          calls.push({selector, expectsReply, args: values});
          await opts.onCall?.(selector, values);
          return 1;
        },
      receivePlist: async (signal?: AbortSignal) => {
        if (signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        const next = plists.shift();
        if (next instanceof Error) {
          throw next;
        }
        if (next === undefined) {
          throw new Error('socket closed');
        }
        return next;
      },
    };
  };
  return {calls, dvt: {makeChannel} as any};
}

describe('Sysmontap', function () {
  it('should configure using DeviceInfo defaults and clamp intervalMs to minimum', async function () {
    const {dvt, calls} = createDvt([], {
      processAttrs: ['pid', 'cpuUsage'],
      systemAttrs: ['diskRead'],
    });
    const sysmontap = new Sysmontap(dvt);

    await sysmontap.configure({intervalMs: 0});
    assert.deepStrictEqual(sysmontap.getProcessAttributes(), ['pid', 'cpuUsage']);
    assert.deepStrictEqual(sysmontap.getSystemAttributes(), ['diskRead']);

    await sysmontap.start();
    await sysmontap.start(); // idempotent no-op

    assert.deepStrictEqual(calls, [
      {
        selector: 'setConfig_',
        expectsReply: false,
        args: [
          {
            ur: Sysmontap.MINIMUM_INTERVAL_MS,
            bm: 0,
            procAttrs: ['pid', 'cpuUsage'],
            sysAttrs: ['diskRead'],
            cpuUsage: true,
            physFootprint: true,
            sampleInterval: Sysmontap.MINIMUM_INTERVAL_MS * 1_000_000,
          },
        ],
      },
      {selector: 'start', expectsReply: false, args: []},
    ]);

    await sysmontap.stop();
    await sysmontap.stop(); // idempotent no-op
    assert.deepStrictEqual(calls[2], {selector: 'stop', expectsReply: false, args: []});
    assert.strictEqual(calls.length, 3);
  });

  it('should filter heartbeats and zip process and system attributes', async function () {
    const {dvt} = createDvt([
      {DTTapMessagePlist: {k: 8}},
      [null, {Processes: {101: [101, 'SpringBoard'], bad: 'skip'}}],
      [{System: [6]}],
    ]);
    const sysmontap = new Sysmontap(dvt);
    await sysmontap.configure({processAttributes: ['pid', 'name'], systemAttributes: ['cpuCount']});

    const processes = [];
    for await (const snapshot of sysmontap.iterProcesses()) {
      processes.push(snapshot);
    }
    assert.deepStrictEqual(processes, [[{pid: 101, name: 'SpringBoard'}]]);

    const sys = createDvt([[{System: [6]}]]);
    const sysmontap2 = new Sysmontap(sys.dvt);
    await sysmontap2.configure({processAttributes: ['pid'], systemAttributes: ['cpuCount']});
    const systems = [];
    for await (const snapshot of sysmontap2.iterSystem()) {
      systems.push(snapshot);
    }
    assert.deepStrictEqual(systems, [{cpuCount: 6}]);
  });

  it('should stop yielding remaining rows from the current batch after stop()', async function () {
    const {dvt} = createDvt([[{System: [1]}, {System: [2]}, {System: [3]}]]);
    const sysmontap = new Sysmontap(dvt);
    await sysmontap.configure({processAttributes: ['pid'], systemAttributes: ['cpuCount']});

    const seen: unknown[] = [];
    for await (const sample of sysmontap.messages()) {
      seen.push(sample);
      await sysmontap.stop();
    }

    assert.deepStrictEqual(seen, [{System: [1]}]);
  });

  it('should not resurrect sampling if stop() runs while start() is awaiting setConfig_', async function () {
    let sysmontap!: Sysmontap;
    let stopPromise: Promise<void> | undefined;
    const {dvt, calls} = createDvt([], {
      onCall: (selector) => {
        if (selector === 'setConfig_') {
          stopPromise = sysmontap.stop();
        }
      },
    });
    sysmontap = new Sysmontap(dvt);
    await sysmontap.configure({processAttributes: ['pid'], systemAttributes: ['cpuCount']});

    await sysmontap.start();
    await stopPromise;

    assert.deepStrictEqual(
      calls.map((c) => c.selector),
      ['setConfig_'],
    );
  });

  it('should deduplicate concurrent start() calls', async function () {
    const configEntered = Promise.withResolvers<void>();
    const releaseConfig = Promise.withResolvers<void>();
    const {dvt, calls} = createDvt([], {
      onCall: async (selector) => {
        if (selector === 'setConfig_') {
          configEntered.resolve();
          await releaseConfig.promise;
        }
      },
    });
    const sysmontap = new Sysmontap(dvt);
    await sysmontap.configure({processAttributes: ['pid'], systemAttributes: ['cpuCount']});

    const first = sysmontap.start();
    const second = sysmontap.start();
    await configEntered.promise;
    releaseConfig.resolve();
    await Promise.all([first, second]);

    assert.deepStrictEqual(
      calls.map((c) => c.selector),
      ['setConfig_', 'start'],
    );
  });

  it('should wait for the compensating stop write when stop() runs while start is in flight', async function () {
    const startEntered = Promise.withResolvers<void>();
    const releaseStart = Promise.withResolvers<void>();
    const stopEntered = Promise.withResolvers<void>();
    const releaseStop = Promise.withResolvers<void>();
    const {dvt, calls} = createDvt([], {
      onCall: async (selector) => {
        if (selector === 'start') {
          startEntered.resolve();
          await releaseStart.promise;
        } else if (selector === 'stop') {
          stopEntered.resolve();
          await releaseStop.promise;
        }
      },
    });
    const sysmontap = new Sysmontap(dvt);
    await sysmontap.configure({processAttributes: ['pid'], systemAttributes: ['cpuCount']});

    const startPromise = sysmontap.start();
    await startEntered.promise;
    const stopPromise = sysmontap.stop();
    let stopResolved = false;
    void stopPromise.then(() => {
      stopResolved = true;
    });

    releaseStart.resolve();
    await stopEntered.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.strictEqual(stopResolved, false);

    releaseStop.resolve();
    await Promise.all([startPromise, stopPromise]);

    assert.deepStrictEqual(
      calls.map((c) => c.selector),
      ['setConfig_', 'start', 'stop'],
    );
  });

  it('should resolve stop() immediately when the peer is silent during configure() or initialize()', async function () {
    const never = new Promise<never>(() => {});
    const silentChannelDvt = {makeChannel: () => never} as any;
    const sysmontap1 = new Sysmontap(silentChannelDvt);
    await sysmontap1.configure({processAttributes: ['pid'], systemAttributes: ['cpuCount']});
    const start1 = sysmontap1.start();
    await sysmontap1.stop();
    // Unsettled start1 is expected when the peer never replies.
    void start1;

    const silentDeviceInfoDvt = {
      makeChannel: async (identifier: string) => {
        if (identifier === DeviceInfo.IDENTIFIER) {
          return {
            call: () => async () => 1,
            receiveReply: () => never,
          };
        }
        return never;
      },
    } as any;
    const sysmontap2 = new Sysmontap(silentDeviceInfoDvt);
    const start2 = sysmontap2.start();
    await sysmontap2.stop();
    void start2;
  });

  it('should end the stream without throwing on unexpected read errors', async function () {
    const {dvt} = createDvt([new Error('boom')]);
    const sysmontap = new Sysmontap(dvt);
    await sysmontap.configure({processAttributes: ['pid'], systemAttributes: ['cpuCount']});

    const seen: unknown[] = [];
    for await (const sample of sysmontap.messages()) {
      seen.push(sample);
    }

    assert.deepStrictEqual(seen, []);
  });
});
