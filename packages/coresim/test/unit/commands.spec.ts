import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {access, readFile} from 'node:fs/promises';
import {constants as osConstants} from 'node:os';
import {PassThrough} from 'node:stream';
import {describe, it, mock} from 'node:test';

import {enrollBiometric, isBiometricEnrolled, sendBiometricMatch} from '../../src/commands/biometric.js';
import {
  getDarwinNotificationState,
  postDarwinNotification,
  setDarwinNotificationState,
} from '../../src/commands/darwin-notification.js';
import {clearLocation, getEnv, openUrl, pushNotification, setLocation} from '../../src/commands/interaction.js';
import {addCertificate, addRootCertificate, resetKeychain} from '../../src/commands/keychain.js';
import {addMedia, addPhoto, addVideo} from '../../src/commands/media.js';
import {shake} from '../../src/commands/misc.js';
import {getPasteboard, setPasteboard} from '../../src/commands/pasteboard.js';
import {getRuntimeRootPath, listProcesses} from '../../src/commands/process.js';
import {SpawnedProcess, spawnProcess} from '../../src/commands/spawn.js';
import {
  getAppearance,
  getContentSize,
  getIncreaseContrast,
  getOrientation,
  setAppearance,
  setContentSize,
  setIncreaseContrast,
  setOrientation,
} from '../../src/commands/ui.js';
import {getWebInspectorSocket} from '../../src/commands/webinspector.js';
import {DeviceOrientation} from '../../src/types.js';

function createFakeProc() {
  const proc = new EventEmitter() as EventEmitter & {stdout: PassThrough; stderr: PassThrough};
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  return proc;
}

describe('coresim process & spawn commands', () => {
  const udid = '11111111-1111-1111-1111-111111111111';

  it('delegates getRuntimeRootPath to device.runtimeRootPath()', async () => {
    const sim = {
      _findDevice: async () => ({runtimeRootPath: () => '/Library/RuntimeRoot'}),
    } as any;
    assert.equal(await getRuntimeRootPath.call(sim, udid), '/Library/RuntimeRoot');
  });

  it('parses launchctl list output into running processes with groups and stripped suffixes', async () => {
    const sim = {
      spawnProcess: mock.fn(async () => {
        const proc = createFakeProc();
        setImmediate(() => {
          proc.stdout.end(
            [
              'PID\tStatus\tLabel',
              '-\t0\tcom.apple.inactive',
              '101\t0\tUIKitApplication:com.example.app[abcd][rb-legacy]',
              '202\t0\tcom.apple.SpringBoard',
              '   ',
              '303\t0',
              '404\t-9\tSystem:com.apple.backboardd',
            ].join('\n'),
          );
          proc.stderr.end();
          proc.emit('exit', 0, null);
        });
        return proc;
      }),
    } as any;

    const procs = await listProcesses.call(sim, udid);
    assert.deepEqual(sim.spawnProcess.mock.calls[0].arguments, [udid, 'launchctl', {arguments: ['launchctl', 'list']}]);
    assert.deepEqual(procs, [
      {pid: 101, group: 'UIKitApplication', name: 'com.example.app'},
      {pid: 202, group: null, name: 'com.apple.SpringBoard'},
      {pid: 404, group: 'System', name: 'com.apple.backboardd'},
    ]);
  });

  it('rejects listProcesses on non-zero exit code, signal termination, or stream error', async () => {
    const simExit = {
      spawnProcess: async () => {
        const proc = createFakeProc();
        setImmediate(() => {
          proc.stdout.end();
          proc.stderr.end('permission denied\n');
          proc.emit('exit', 1, null);
        });
        return proc;
      },
    } as any;
    await assert.rejects(listProcesses.call(simExit, udid), /failed with exit code 1: permission denied/);

    const simSignal = {
      spawnProcess: async () => {
        const proc = createFakeProc();
        setImmediate(() => {
          proc.stdout.end();
          proc.stderr.end();
          proc.emit('exit', null, 'SIGKILL');
        });
        return proc;
      },
    } as any;
    await assert.rejects(listProcesses.call(simSignal, udid), /failed with signal SIGKILL$/);

    const simStreamErr = {
      spawnProcess: async () => {
        const proc = createFakeProc();
        setImmediate(() => {
          proc.stdout.emit('error', new Error('stdout read failed'));
        });
        return proc;
      },
    } as any;
    await assert.rejects(listProcesses.call(simStreamErr, udid), /stdout read failed/);
  });

  it('tracks running state, kill(), and signal-name decoding on SpawnedProcess', (t) => {
    const killCalls: Array<[number, string | number | undefined]> = [];
    t.mock.method(process, 'kill', (pid: number, sig?: string | number) => {
      killCalls.push([pid, sig]);
      return true;
    });

    const proc = Object.assign(Object.create(SpawnedProcess.prototype), new EventEmitter(), {
      pid: 9876,
      exitCode: null,
      signalCode: null,
    }) as SpawnedProcess;

    assert.equal(proc.running, true);
    assert.equal(proc.kill(), true);
    assert.equal(proc.kill('SIGKILL'), true);
    assert.deepEqual(killCalls, [
      [9876, 'SIGTERM'],
      [9876, 'SIGKILL'],
    ]);

    const events: Array<[number | null, NodeJS.Signals | null]> = [];
    proc.on('exit', (code, sig) => events.push([code, sig]));
    proc._handleExit(null, osConstants.signals.SIGABRT);

    assert.equal(proc.running, false);
    assert.equal(proc.exitCode, null);
    assert.equal(proc.signalCode, 'SIGABRT');
    assert.deepEqual(events, [[null, 'SIGABRT']]);
    assert.equal(proc.kill('SIGTERM'), false);
    assert.equal(killCalls.length, 2);

    const unknownSigProc = Object.assign(Object.create(SpawnedProcess.prototype), new EventEmitter(), {
      pid: 9877,
      exitCode: null,
      signalCode: null,
    }) as SpawnedProcess;
    unknownSigProc._handleExit(0, 99999);
    assert.equal(unknownSigProc.exitCode, 0);
    assert.equal(unknownSigProc.signalCode, null);
    assert.equal(unknownSigProc.running, false);
  });

  it('propagates errors from spawnProcess via runCatchingAsync', async () => {
    const sim = {
      _findDevice: async () => ({
        spawn: async () => {
          throw new Error('path escapes runtime root');
        },
      }),
    } as any;
    await assert.rejects(spawnProcess.call(sim, udid, '../etc/passwd'), /path escapes runtime root/);
  });
});

describe('coresim biometric, keychain, and delegation commands', () => {
  const udid = '22222222-2222-2222-2222-222222222222';

  it('handles biometric enrollment, verification failure, and match notifications', async () => {
    let state = 0n;
    const posted: Array<[string, string]> = [];
    const sim = {
      getDarwinNotificationState: mock.fn(async () => state),
      setDarwinNotificationState: mock.fn(async (_u: string, _name: string, next: bigint) => {
        state = next;
      }),
      postDarwinNotification: mock.fn(async (u: string, name: string) => {
        posted.push([u, name]);
      }),
    } as any;

    assert.equal(await isBiometricEnrolled.call(sim, udid), false);
    await enrollBiometric.call(sim, udid);
    assert.equal(await isBiometricEnrolled.call(sim, udid), true);
    await enrollBiometric.call(sim, udid, false);
    assert.equal(await isBiometricEnrolled.call(sim, udid), false);

    sim.setDarwinNotificationState = mock.fn(async () => {});
    await assert.rejects(enrollBiometric.call(sim, udid, true), /Failed to set biometric enrolled state/);

    await sendBiometricMatch.call(sim, udid);
    await sendBiometricMatch.call(sim, udid, false, 'faceId');
    assert.deepEqual(posted.slice(-2), [
      [udid, 'com.apple.BiometricKit_Sim.fingerTouch.match'],
      [udid, 'com.apple.BiometricKit_Sim.pearl.nomatch'],
    ]);
    await assert.rejects(sendBiometricMatch.call(sim, udid, true, 'toString' as any), /not a valid biometric/);
  });

  it('handles keychain path pass-through, Buffer temp-file lifecycle, and cleanup on failure', async () => {
    const seen: Array<{certPath: string; isRoot: boolean; contents?: string}> = [];
    const device = {
      addCertificate: mock.fn(async (certPath: string, isRoot: boolean) => {
        const entry: {certPath: string; isRoot: boolean; contents?: string} = {certPath, isRoot};
        if (certPath.endsWith('.pem')) {
          entry.contents = await readFile(certPath, 'utf8');
        }
        seen.push(entry);
      }),
      resetKeychain: mock.fn(async () => {}),
    };
    const sim = {_findDevice: async () => device} as any;

    await addCertificate.call(sim, udid, '/path/to/cert.der');
    assert.deepEqual(seen[0], {certPath: '/path/to/cert.der', isRoot: false});

    const pem = '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n';
    await addRootCertificate.call(sim, udid, Buffer.from(pem));
    assert.equal(seen[1].isRoot, true);
    assert.equal(seen[1].contents, pem);
    await assert.rejects(access(seen[1].certPath), {code: 'ENOENT'});

    let failingTmpPath = '';
    device.addCertificate = mock.fn(async (certPath: string) => {
      failingTmpPath = certPath;
      throw new Error('invalid cert');
    });
    await assert.rejects(addCertificate.call(sim, udid, Buffer.from('bad')), /invalid cert/);
    await assert.rejects(access(failingTmpPath), {code: 'ENOENT'});

    await resetKeychain.call(sim, udid);
    assert.equal(device.resetKeychain.mock.calls.length, 1);
  });

  it('delegates ui, interaction, darwin-notification, media, pasteboard, webinspector, and misc commands', async () => {
    const device = {
      getUIAppearance: mock.fn(async () => 2),
      setUIAppearance: mock.fn(async () => {}),
      getIncreaseContrast: mock.fn(async () => 1),
      setIncreaseContrast: mock.fn(async () => {}),
      getContentSize: mock.fn(async () => 5),
      setContentSize: mock.fn(async () => {}),
      setOrientation: mock.fn(async () => {}),
      getOrientation: mock.fn(async () => DeviceOrientation.LandscapeLeft),
      getenv: mock.fn(async () => '/Users/sim'),
      openUrl: mock.fn(async () => {}),
      setLocation: mock.fn(async () => {}),
      clearLocation: mock.fn(async () => {}),
      sendPushNotification: mock.fn(async () => {}),
      darwinNotificationGetState: mock.fn(async () => 42n),
      darwinNotificationSetState: mock.fn(async () => {}),
      postDarwinNotification: mock.fn(async () => {}),
      addMedia: mock.fn(async () => {}),
      addPhoto: mock.fn(async () => {}),
      addVideo: mock.fn(async () => {}),
      getPasteboard: mock.fn(async () => 'copied'),
      setPasteboard: mock.fn(async () => {}),
      getWebInspectorSocket: mock.fn(async () => '/tmp/webinspector.sock'),
    };
    const postDarwin = mock.fn(async () => {});
    const sim = {
      _findDevice: async () => device,
      postDarwinNotification: postDarwin,
    } as any;

    assert.equal(await getAppearance.call(sim, udid), 2);
    await setAppearance.call(sim, udid, 1);
    assert.equal(await getIncreaseContrast.call(sim, udid), 1);
    await setIncreaseContrast.call(sim, udid, true);
    assert.equal(await getContentSize.call(sim, udid), 5);
    await setContentSize.call(sim, udid, 7);
    await setOrientation.call(sim, udid, DeviceOrientation.Portrait);
    assert.equal(await getOrientation.call(sim, udid), DeviceOrientation.LandscapeLeft);

    assert.equal(await getEnv.call(sim, udid, 'HOME'), '/Users/sim');
    await openUrl.call(sim, udid, 'https://appium.io');
    await setLocation.call(sim, udid, 37.77, -122.41, 15);
    await setLocation.call(sim, udid, 37.77, -122.41);
    await clearLocation.call(sim, udid);
    await pushNotification.call(sim, udid, 'com.example.app', {aps: {alert: 'Hi'}});

    assert.equal(await getDarwinNotificationState.call(sim, udid, 'com.example.evt'), 42n);
    await setDarwinNotificationState.call(sim, udid, 'com.example.evt', 99n);
    await postDarwinNotification.call(sim, udid, 'com.example.evt');

    await addMedia.call(sim, udid, ['/a.png', '/b.mp4']);
    await addPhoto.call(sim, udid, '/a.png');
    await addVideo.call(sim, udid, '/b.mp4');
    assert.equal(await getPasteboard.call(sim, udid), 'copied');
    await setPasteboard.call(sim, udid, 'hello');
    assert.equal(await getWebInspectorSocket.call(sim, udid), '/tmp/webinspector.sock');
    await shake.call(sim, udid);

    assert.deepEqual(device.setUIAppearance.mock.calls[0].arguments, [1]);
    assert.deepEqual(device.setIncreaseContrast.mock.calls[0].arguments, [true]);
    assert.deepEqual(device.setContentSize.mock.calls[0].arguments, [7]);
    assert.deepEqual(device.setOrientation.mock.calls[0].arguments, [DeviceOrientation.Portrait]);
    assert.deepEqual(device.setLocation.mock.calls[0].arguments, [37.77, -122.41, 15]);
    assert.deepEqual(device.setLocation.mock.calls[1].arguments, [37.77, -122.41, undefined]);
    assert.deepEqual(device.sendPushNotification.mock.calls[0].arguments, ['com.example.app', {aps: {alert: 'Hi'}}]);
    assert.deepEqual(device.darwinNotificationSetState.mock.calls[0].arguments, ['com.example.evt', 99n]);
    assert.deepEqual(device.addMedia.mock.calls[0].arguments, [['/a.png', '/b.mp4']]);
    assert.deepEqual(device.setPasteboard.mock.calls[0].arguments, ['hello']);
    assert.deepEqual(postDarwin.mock.calls[0].arguments, [udid, 'com.apple.UIKit.SimulatorShake']);
  });
});
