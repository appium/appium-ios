import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {describe, it} from 'node:test';

import {DeviceOrientation, SimDeviceState} from '@appium/coresim';
import type {NativeSimctl} from '@appium/coresim';
import sinon from 'sinon';

import {toSimulatorListEntry} from '../../lib/native/device-info.js';
import {DEFAULTS_PATH, LAUNCHCTL_PATH, spawnAndWait} from '../../lib/native/spawn.js';
import {getSystemRoot} from '../../lib/native/system-root.js';
import {
  appearanceToRaw,
  contentSizeToRaw,
  contrastToEnabled,
  orientationToRaw,
  rawToAppearance,
  rawToContentSize,
  rawToContrast,
  rawToOrientation,
} from '../../lib/native/ui-mappings.js';

const UDID = 'SIM-UDID-1234';

function createFakeProcess(onReady: (proc: EventEmitter & {stderr: PassThrough}) => void) {
  const proc = Object.assign(new EventEmitter(), {stdout: new PassThrough(), stderr: new PassThrough()});
  setImmediate(() => onReady(proc));
  return proc;
}

describe('native helpers', function () {
  describe('ui-mappings', function () {
    it('maps appearance strings case-insensitively and back', function () {
      assert.strictEqual(appearanceToRaw('light'), 1);
      assert.strictEqual(appearanceToRaw('DARK'), 2);
      assert.strictEqual(rawToAppearance(1), 'light');
      assert.strictEqual(rawToAppearance(2), 'dark');
      assert.strictEqual(rawToAppearance(99), 'unknown');

      assert.throws(() => appearanceToRaw('sepia'), /'sepia' is not a valid appearance/);
    });

    it('maps contrast raw enum values and boolean setter strings', function () {
      assert.strictEqual(rawToContrast(0), 'unsupported');
      assert.strictEqual(rawToContrast(1), 'disabled');
      assert.strictEqual(rawToContrast(2), 'enabled');
      assert.strictEqual(rawToContrast(42), 'unknown');

      assert.strictEqual(contrastToEnabled('enabled'), true);
      assert.strictEqual(contrastToEnabled('DISABLED'), false);
      assert.throws(() => contrastToEnabled('auto'), /'auto' is not a valid increase contrast value/);
    });

    it('round-trips all content size categories and rejects invalid values', function () {
      const expectedSizes: Array<[string, number]> = [
        ['extra-small', 1],
        ['small', 2],
        ['medium', 3],
        ['large', 4],
        ['extra-large', 5],
        ['extra-extra-large', 6],
        ['extra-extra-extra-large', 7],
        ['accessibility-medium', 8],
        ['accessibility-large', 9],
        ['accessibility-extra-large', 10],
        ['accessibility-extra-extra-large', 11],
        ['accessibility-extra-extra-extra-large', 12],
      ];

      for (const [name, raw] of expectedSizes) {
        assert.strictEqual(contentSizeToRaw(name), raw);
        assert.strictEqual(contentSizeToRaw(name.toUpperCase()), raw);
        assert.strictEqual(rawToContentSize(raw), name);
      }

      assert.strictEqual(rawToContentSize(0), 'unknown');
      assert.throws(() => contentSizeToRaw('huge'), /'huge' is not a valid content size/);
    });

    it('round-trips all device orientations and rejects invalid values', function () {
      const expectedOrientations: Array<[string, DeviceOrientation]> = [
        ['portrait', DeviceOrientation.Portrait],
        ['portrait-upside-down', DeviceOrientation.PortraitUpsideDown],
        ['landscape-left', DeviceOrientation.LandscapeLeft],
        ['landscape-right', DeviceOrientation.LandscapeRight],
      ];

      for (const [name, raw] of expectedOrientations) {
        assert.strictEqual(orientationToRaw(name), raw);
        assert.strictEqual(orientationToRaw(name.toUpperCase()), raw);
        assert.strictEqual(rawToOrientation(raw), name);
      }

      assert.strictEqual(rawToOrientation(999), 'unknown');
      assert.throws(() => orientationToRaw('upside-down'), /'upside-down' is not a valid orientation/);
    });
  });

  describe('device-info', function () {
    it('maps all known SimDeviceState values and runtime identifiers', function () {
      const cases: Array<[SimDeviceState, string]> = [
        [SimDeviceState.Creating, 'Creating'],
        [SimDeviceState.Shutdown, 'Shutdown'],
        [SimDeviceState.Booting, 'Booting'],
        [SimDeviceState.Booted, 'Booted'],
        [SimDeviceState.ShuttingDown, 'Shutting Down'],
      ];

      for (const [state, expectedState] of cases) {
        const entry = toSimulatorListEntry({
          udid: UDID,
          name: 'iPhone 16',
          state,
          deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
          runtimeIdentifier: 'com.apple.CoreSimulator.SimRuntime.iOS-18-2',
        } as any);

        assert.deepStrictEqual(entry, {
          udid: UDID,
          name: 'iPhone 16',
          state: expectedState,
          sdk: '18.2',
          platform: 'iOS',
          deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
          runtimeIdentifier: 'com.apple.CoreSimulator.SimRuntime.iOS-18-2',
        });
      }
    });

    it('leaves trailing patch dashes intact and falls back on unrecognized runtimes/states', function () {
      const patchEntry = toSimulatorListEntry({
        udid: UDID,
        name: 'Apple TV',
        state: SimDeviceState.Booted,
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.Apple-TV',
        runtimeIdentifier: 'com.apple.CoreSimulator.SimRuntime.tvOS-18-0-1',
      } as any);
      assert.strictEqual(patchEntry.platform, 'tvOS');
      assert.strictEqual(patchEntry.sdk, '18.0-1');

      const unknownEntry = toSimulatorListEntry({
        udid: UDID,
        name: 'Custom',
        state: 999 as SimDeviceState,
        deviceTypeIdentifier: 'custom-type',
        runtimeIdentifier: 'unrecognized-runtime',
      } as any);
      assert.strictEqual(unknownEntry.state, 'unknown');
      assert.strictEqual(unknownEntry.platform, '');
      assert.strictEqual(unknownEntry.sdk, '');
    });
  });

  describe('system-root', function () {
    it('returns trimmed IPHONE_SIMULATOR_ROOT value', async function () {
      const nativeSimctl = {
        getEnv: sinon.stub().resolves('  /Library/Developer/CoreSimulator/Volumes/iOS_22/RuntimeRoot  \n'),
      } as unknown as NativeSimctl;

      const root = await getSystemRoot(nativeSimctl, UDID);
      assert.strictEqual(root, '/Library/Developer/CoreSimulator/Volumes/iOS_22/RuntimeRoot');
      sinon.assert.calledOnceWithExactly(nativeSimctl.getEnv as sinon.SinonStub, UDID, 'IPHONE_SIMULATOR_ROOT');
    });

    it('throws when IPHONE_SIMULATOR_ROOT is missing or empty', async function () {
      for (const emptyValue of [undefined, null, '']) {
        const nativeSimctl = {
          getEnv: sinon.stub().resolves(emptyValue),
        } as unknown as NativeSimctl;

        await assert.rejects(
          getSystemRoot(nativeSimctl, UDID),
          /The IPHONE_SIMULATOR_ROOT environment variable value cannot be retrieved/,
        );
      }
    });
  });

  describe('spawnAndWait', function () {
    it('kills a stalled command after 60 seconds without waiting for another event', async function () {
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      try {
        const proc = Object.assign(new EventEmitter(), {
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill: sinon.stub(),
        });
        const nativeSimctl = {spawnProcess: sinon.stub().resolves(proc)} as unknown as NativeSimctl;

        const result = assert.rejects(spawnAndWait(nativeSimctl, UDID, DEFAULTS_PATH), {
          name: 'TimeoutError',
          message: /'\/usr\/bin\/defaults' timed out after 60000 ms: busy$/,
        });
        await clock.tickAsync(59_999);
        sinon.assert.notCalled(proc.kill);
        proc.stderr.emit('data', Buffer.from(' busy\n'));
        await Promise.all([clock.tickAsync(1), result]);
        sinon.assert.calledOnceWithExactly(proc.kill, 'SIGKILL');
        assert.strictEqual(proc.listenerCount('exit'), 0);
        assert.strictEqual(proc.stderr.listenerCount('data'), 0);
      } finally {
        clock.restore();
      }
    });

    it('keeps the original deadline when a command exits before its stderr check', async function () {
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      const proc = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: sinon.stub(),
      });
      try {
        const sim = {spawnProcess: sinon.stub().resolves(proc)} as unknown as NativeSimctl;
        const result = assert.rejects(
          spawnAndWait(sim, UDID, DEFAULTS_PATH, [], {timeoutMs: 100, checkStderr: assert.fail}),
          {
            name: 'TimeoutError',
          },
        );
        await clock.tickAsync(99);
        proc.emit('exit', 0, null);
        await clock.tickAsync(1);
        await result;
        assert.equal(proc.stderr.listenerCount('data'), 0);
        assert.equal(proc.stderr.listenerCount('end'), 0);
        assert.equal(proc.stdout.destroyed, true);
        assert.equal(proc.stderr.destroyed, true);
      } finally {
        clock.restore();
      }
    });

    it('uses the requested deadline and keeps a failed kill as the timeout cause', async function () {
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      try {
        const cause = new Error('already exited');
        const proc = Object.assign(new EventEmitter(), {
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill: sinon.stub().throws(cause),
        });
        const nativeSimctl = {spawnProcess: sinon.stub().resolves(proc)} as unknown as NativeSimctl;
        const result = assert.rejects(
          spawnAndWait(nativeSimctl, UDID, DEFAULTS_PATH, [], {timeoutMs: 125}),
          (err: Error) => {
            assert.strictEqual(err.name, 'TimeoutError');
            assert.match(err.message, /timed out after 125 ms/);
            assert.strictEqual(err.cause, cause);
            return true;
          },
        );
        await clock.tickAsync(124);
        sinon.assert.notCalled(proc.kill);
        await Promise.all([clock.tickAsync(1), result]);
        sinon.assert.calledOnceWithExactly(proc.kill, 'SIGKILL');
        assert.strictEqual(proc.listenerCount('exit'), 0);
        assert.strictEqual(proc.stderr.listenerCount('data'), 0);
      } finally {
        clock.restore();
      }
    });

    it('rejects invalid deadlines before spawning a command', async function () {
      const spawnProcess = sinon.stub();
      const nativeSimctl = {spawnProcess} as unknown as NativeSimctl;
      for (const timeoutMs of [0, -1, 1.5, NaN, Infinity, 2_147_483_648]) {
        await assert.rejects(spawnAndWait(nativeSimctl, UDID, DEFAULTS_PATH, [], {timeoutMs}), RangeError);
      }
      sinon.assert.notCalled(spawnProcess);
    });

    it('clears the deadline and closes both pipes when the command exits normally', async function () {
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      try {
        const proc = createFakeProcess((child) => child.emit('exit', 0, null));
        const nativeSimctl = {spawnProcess: sinon.stub().resolves(proc)} as unknown as NativeSimctl;

        await spawnAndWait(nativeSimctl, UDID, LAUNCHCTL_PATH);
        assert.strictEqual(clock.countTimers(), 0);
        assert.equal(proc.stdout.destroyed, true);
        assert.equal(proc.stderr.destroyed, true);
        assert.strictEqual(proc.stderr.listenerCount('data'), 0);
      } finally {
        clock.restore();
      }
    });

    it('omits the environment property when environment is not provided', async function () {
      const spawnProcess = sinon.stub().callsFake(async () =>
        createFakeProcess((proc) => {
          proc.emit('exit', 0, null);
        }),
      );
      const nativeSimctl = {spawnProcess} as unknown as NativeSimctl;

      await spawnAndWait(nativeSimctl, UDID, LAUNCHCTL_PATH, ['stop', 'com.apple.SpringBoard']);

      sinon.assert.calledOnce(spawnProcess);
      const [udid, execPath, options] = spawnProcess.firstCall.args;
      assert.strictEqual(udid, UDID);
      assert.strictEqual(execPath, LAUNCHCTL_PATH);
      assert.deepStrictEqual(options, {
        arguments: [LAUNCHCTL_PATH, 'stop', 'com.apple.SpringBoard'],
      });
      assert.strictEqual('environment' in options, false);
    });

    it('defaults args to empty array and passes environment when provided', async function () {
      const spawnProcess = sinon.stub().callsFake(async () =>
        createFakeProcess((proc) => {
          proc.emit('exit', 0, null);
        }),
      );
      const nativeSimctl = {spawnProcess} as unknown as NativeSimctl;

      await spawnAndWait(nativeSimctl, UDID, DEFAULTS_PATH, undefined, {environment: {FOO: 'bar'}});

      const [, , options] = spawnProcess.firstCall.args;
      assert.deepStrictEqual(options, {
        arguments: [DEFAULTS_PATH],
        environment: {FOO: 'bar'},
      });
    });

    it('closes both pipes and includes trimmed stderr when the process exits non-zero', async function () {
      const proc = createFakeProcess((child) => {
        child.stderr.emit('data', Buffer.from('permission '));
        child.stderr.emit('data', Buffer.from('denied\n'));
        child.emit('exit', 1, null);
      });
      const nativeSimctl = {spawnProcess: sinon.stub().resolves(proc)} as unknown as NativeSimctl;

      await assert.rejects(spawnAndWait(nativeSimctl, UDID, LAUNCHCTL_PATH, ['unload', '/tmp/a.plist']), {
        name: 'Error',
        message: "'/bin/launchctl' failed with exit code 1: permission denied",
      });
      assert.equal(proc.stdout.destroyed, true);
      assert.equal(proc.stderr.destroyed, true);
    });

    it('includes stderr arriving after a non-zero exit without running the stderr check', async function () {
      const proc = createFakeProcess((child) => {
        child.emit('exit', 1, null);
        setImmediate(() => child.stderr.end('permission denied\n'));
      });
      const sim = {spawnProcess: sinon.stub().resolves(proc)} as unknown as NativeSimctl;

      await assert.rejects(spawnAndWait(sim, UDID, LAUNCHCTL_PATH, [], {checkStderr: assert.fail}), {
        name: 'Error',
        message: "'/bin/launchctl' failed with exit code 1: permission denied",
      });
    });

    it('preserves a non-zero exit at the original deadline if stderr stays open', async function () {
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      try {
        const proc = Object.assign(new EventEmitter(), {
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill: sinon.stub(),
        });
        const sim = {spawnProcess: sinon.stub().resolves(proc)} as unknown as NativeSimctl;
        const result = assert.rejects(
          spawnAndWait(sim, UDID, LAUNCHCTL_PATH, [], {timeoutMs: 100, checkStderr: assert.fail}),
          {name: 'Error', message: "'/bin/launchctl' failed with exit code 1: denied"},
        );
        await clock.tickAsync(98);
        proc.stderr.write('denied');
        proc.emit('exit', 1, null);
        await clock.tickAsync(1);
        assert.equal(proc.stderr.destroyed, false);
        await Promise.all([clock.tickAsync(1), result]);
        sinon.assert.notCalled(proc.kill);
        assert.equal(proc.stderr.listenerCount('end'), 0);
        assert.equal(proc.stderr.destroyed, true);
        assert.equal(proc.stdout.destroyed, true);
      } finally {
        clock.restore();
      }
    });

    it('omits stderr suffix when stderr is empty or whitespace-only', async function () {
      const spawnProcess = sinon.stub().callsFake(async () =>
        createFakeProcess((proc) => {
          proc.stderr.emit('data', Buffer.from('   \n'));
          proc.emit('exit', 2, null);
        }),
      );
      const nativeSimctl = {spawnProcess} as unknown as NativeSimctl;

      await assert.rejects(
        spawnAndWait(nativeSimctl, UDID, DEFAULTS_PATH, ['read']),
        (err: Error) => err.message === "'/usr/bin/defaults' failed with exit code 2",
      );
    });

    it('reports termination signal when the process exits via signal', async function () {
      const spawnProcess = sinon.stub().callsFake(async () =>
        createFakeProcess((proc) => {
          proc.stderr.emit('data', Buffer.from('killed'));
          proc.emit('exit', null, 'SIGKILL');
        }),
      );
      const nativeSimctl = {spawnProcess} as unknown as NativeSimctl;

      await assert.rejects(
        spawnAndWait(nativeSimctl, UDID, LAUNCHCTL_PATH, ['load', '/tmp/a.plist']),
        /'\/bin\/launchctl' failed with signal SIGKILL: killed/,
      );
    });
  });
});
