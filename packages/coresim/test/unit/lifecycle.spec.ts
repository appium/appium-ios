import assert from 'node:assert/strict';
import {describe, it, mock} from 'node:test';

import {
  bootDevice,
  createDevice,
  deleteDevice,
  eraseDevice,
  getBootStatus,
  getDevices,
  getSupportedDeviceTypes,
  getSupportedRuntimes,
  renameDevice,
  shutdownAllDevices,
  shutdownDevice,
  waitForBoot,
} from '../../src/commands/lifecycle.js';
import {SimBootStatus, SimDeviceState, type SimBootInfo} from '../../src/types.js';

function createFakeDevice(overrides: Record<string, any> = {}) {
  return {
    udid: () => 'UDID-1',
    name: () => 'iPhone 16',
    state: () => SimDeviceState.Shutdown,
    deviceTypeIdentifier: () => 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
    runtimeIdentifier: () => 'com.apple.CoreSimulator.SimRuntime.iOS-18-0',
    boot: mock.fn(async (_opts?: Record<string, unknown>) => {}),
    getBootStatus: mock.fn(async (): Promise<SimBootInfo | null> => null),
    shutdown: mock.fn(async () => {}),
    erase: mock.fn(async () => {}),
    rename: mock.fn(async (_name: string) => {}),
    ...overrides,
  };
}

async function advanceUntilSettled<T>(
  promise: Promise<T>,
  advanceStep: () => void,
  maxIterations = 200,
): Promise<{status: 'fulfilled'; value: T} | {status: 'rejected'; reason: unknown}> {
  let outcome: {status: 'fulfilled'; value: T} | {status: 'rejected'; reason: unknown} | undefined;
  const tracked = promise.then(
    (value) => {
      outcome = {status: 'fulfilled', value};
    },
    (reason) => {
      outcome = {status: 'rejected', reason};
    },
  );
  for (let i = 0; i < maxIterations && !outcome; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (outcome) {
      break;
    }
    advanceStep();
  }
  await Promise.race([
    tracked,
    new Promise<never>((_, reject) =>
      setImmediate(() => {
        if (!outcome) {
          reject(new Error(`Promise did not settle within ${maxIterations} virtual timer ticks`));
        }
      }),
    ),
  ]);
  return outcome!;
}

describe('coresim lifecycle commands', () => {
  it('maps devices, device types, runtimes, and delegates create/delete/boot/status/shutdown/erase/rename', async () => {
    const device = createFakeDevice({
      state: () => SimDeviceState.Booted,
      getBootStatus: mock.fn(async () => ({status: SimBootStatus.Finished, isTerminal: true})),
    });
    const deviceSet = {
      devices: mock.fn(async () => [device]),
      createDevice: mock.fn(async () => device),
      deleteDevice: mock.fn(async () => {}),
    };
    const serviceContext = {
      supportedDeviceTypes: mock.fn(() => [
        {name: 'iPhone 16', identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16'},
      ]),
      supportedRuntimes: mock.fn(() => [
        {name: 'iOS 18.0', identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-18-0', versionString: '18.0'},
      ]),
    };
    const sim = {
      _deviceSet: mock.fn(async () => deviceSet),
      _serviceContext: mock.fn(async () => serviceContext),
      _findDevice: mock.fn(async () => device),
    } as any;

    assert.deepEqual(await getDevices.call(sim), [
      {
        udid: 'UDID-1',
        name: 'iPhone 16',
        state: SimDeviceState.Booted,
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
        runtimeIdentifier: 'com.apple.CoreSimulator.SimRuntime.iOS-18-0',
      },
    ]);
    assert.deepEqual(await getSupportedDeviceTypes.call(sim), [
      {name: 'iPhone 16', identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16'},
    ]);
    assert.deepEqual(await getSupportedRuntimes.call(sim), [
      {name: 'iOS 18.0', identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-18-0', versionString: '18.0'},
    ]);

    const created = await createDevice.call(
      sim,
      'My iPhone',
      'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
      'com.apple.CoreSimulator.SimRuntime.iOS-18-0',
    );
    assert.equal(created.udid, 'UDID-1');
    assert.deepEqual(deviceSet.createDevice.mock.calls[0].arguments, [
      'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
      'com.apple.CoreSimulator.SimRuntime.iOS-18-0',
      'My iPhone',
    ]);

    await deleteDevice.call(sim, 'UDID-1');
    assert.deepEqual(deviceSet.deleteDevice.mock.calls[0].arguments, [device]);

    await bootDevice.call(sim, 'UDID-1');
    await bootDevice.call(sim, 'UDID-1', {disabled: true});
    assert.deepEqual(device.boot.mock.calls[0].arguments, [{}]);
    assert.deepEqual(device.boot.mock.calls[1].arguments, [{disabled: true}]);

    assert.deepEqual(await getBootStatus.call(sim, 'UDID-1'), {status: SimBootStatus.Finished, isTerminal: true});
    await shutdownDevice.call(sim, 'UDID-1');
    await eraseDevice.call(sim, 'UDID-1');
    await renameDevice.call(sim, 'UDID-1', 'Renamed');

    assert.equal(device.shutdown.mock.calls.length, 1);
    assert.equal(device.erase.mock.calls.length, 1);
    assert.deepEqual(device.rename.mock.calls[0].arguments, ['Renamed']);
  });

  it('shutdownAllDevices skips already shut-down devices and swallows per-device failures', async () => {
    const shutdownDev = createFakeDevice({udid: () => 'D1', state: () => SimDeviceState.Shutdown});
    const bootedFailing = createFakeDevice({
      udid: () => 'D2',
      state: () => SimDeviceState.Booted,
      shutdown: mock.fn(async () => {
        throw new Error('transient error');
      }),
    });
    const bootingOk = createFakeDevice({udid: () => 'D3', state: () => SimDeviceState.Booting});
    const sim = {
      _deviceSet: async () => ({devices: async () => [shutdownDev, bootedFailing, bootingOk]}),
    } as any;

    await shutdownAllDevices.call(sim);

    assert.equal(shutdownDev.shutdown.mock.calls.length, 0);
    assert.equal(bootedFailing.shutdown.mock.calls.length, 1);
    assert.equal(bootingOk.shutdown.mock.calls.length, 1);
  });

  describe('waitForBoot', () => {
    it('rejects immediately if the device is neither Booting nor Booted', async () => {
      const sim = {
        _findDevice: async () => createFakeDevice({state: () => SimDeviceState.Shutdown}),
      } as any;
      await assert.rejects(
        waitForBoot.call(sim, 'UDID-1'),
        new RegExp(`Device 'UDID-1' is not booting or booted \\(state: ${SimDeviceState.Shutdown}\\)`),
      );
    });

    it('resolves immediately when already Booted with terminal boot status', async () => {
      const device = createFakeDevice({
        state: () => SimDeviceState.Booted,
        getBootStatus: mock.fn(async () => ({status: SimBootStatus.Finished, isTerminal: true})),
      });
      const sim = {_findDevice: mock.fn(async () => device)} as any;

      await waitForBoot.call(sim, 'UDID-1');
      assert.equal(device.getBootStatus.mock.calls.length, 1);
    });

    it('ignores stale isTerminal while still Booting and waits until Booted + isTerminal', async (t) => {
      t.mock.timers.enable({apis: ['setTimeout']});
      let virtualNow = 1000;
      t.mock.method(performance, 'now', () => virtualNow);

      let state: SimDeviceState = SimDeviceState.Booting;
      let pollCount = 0;
      const device = createFakeDevice({
        state: () => state,
        getBootStatus: mock.fn(async () => {
          pollCount++;
          if (pollCount >= 2) {
            state = SimDeviceState.Booted;
          }
          return {status: SimBootStatus.Finished, isTerminal: true};
        }),
      });
      const sim = {_findDevice: async () => device} as any;

      const outcome = await advanceUntilSettled(waitForBoot.call(sim, 'UDID-1', {timeoutMs: 5000}), () => {
        virtualNow += 500;
        t.mock.timers.tick(500);
      });
      assert.equal(outcome.status, 'fulfilled');

      assert.equal(pollCount, 2);
    });

    it('rejects if the device transitions out of Booting/Booted before or during getBootStatus', async () => {
      let calls = 0;
      const stoppedBefore = createFakeDevice({
        state: () => (++calls === 1 ? SimDeviceState.Booting : SimDeviceState.Shutdown),
      });
      await assert.rejects(
        waitForBoot.call({_findDevice: async () => stoppedBefore} as any, 'UDID-1'),
        new RegExp(`stopped booting before it finished \\(state: ${SimDeviceState.Shutdown}\\)`),
      );

      let state: SimDeviceState = SimDeviceState.Booted;
      const stoppedDuring = createFakeDevice({
        state: () => state,
        getBootStatus: async () => {
          state = SimDeviceState.ShuttingDown;
          return {status: SimBootStatus.Finished, isTerminal: true};
        },
      });
      await assert.rejects(
        waitForBoot.call({_findDevice: async () => stoppedDuring} as any, 'UDID-1'),
        new RegExp(`stopped booting before it finished \\(state: ${SimDeviceState.ShuttingDown}\\)`),
      );
    });

    it('rejects with timeout error when boot does not settle within timeoutMs', async (t) => {
      t.mock.timers.enable({apis: ['setTimeout']});
      let virtualNow = 1000;
      t.mock.method(performance, 'now', () => virtualNow);

      const device = createFakeDevice({
        state: () => SimDeviceState.Booted,
        getBootStatus: async () => ({status: SimBootStatus.WaitingOnDataMigration, isTerminal: false}),
      });
      const sim = {_findDevice: async () => device} as any;

      const outcome = await advanceUntilSettled(waitForBoot.call(sim, 'UDID-1', {timeoutMs: 1000}), () => {
        virtualNow += 500;
        t.mock.timers.tick(500);
      });
      assert.equal(outcome.status, 'rejected');
      assert.ok(outcome.reason instanceof Error);
      assert.match(outcome.reason.message, /did not finish booting within 1000ms/);
    });
  });
});
