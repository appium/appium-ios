import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {PassThrough} from 'node:stream';
import {afterEach, beforeEach, describe, it, mock} from 'node:test';

import {fs, plist} from '@appium/support';

import {getPermission, grantPermission, resetPermission, revokePermission} from '../../src/commands/permissions.js';
import {SimDeviceState, type SimPermissionService} from '../../src/types.js';
import {SpringBoard} from '../../src/utils/index.js';

function createFakeProc() {
  const proc = new EventEmitter() as EventEmitter & {stdout: PassThrough; stderr: PassThrough};
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  return proc;
}

async function readNotificationSettings(
  storePath: string,
  bundleId: string,
): Promise<{allowsNotifications: boolean; criticalAlertSetting: number} | undefined> {
  const content = (await plist.parsePlistFile(storePath)) as {sectionInfo: Record<string, Buffer>};
  const raw = content.sectionInfo[bundleId];
  if (!raw) {
    return undefined;
  }
  const archive = (await plist.parsePlist(raw)) as {$objects: Array<Record<string, unknown>>};
  const settings = archive.$objects[3];
  return {
    allowsNotifications: Boolean(settings.allowsNotifications),
    criticalAlertSetting: Number(settings.criticalAlertSetting),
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

describe('coresim permissions commands', () => {
  const udid = '11111111-2222-3333-4444-555555555555';
  let dataPath: string;

  beforeEach(async () => {
    dataPath = await mkdtemp(path.join(tmpdir(), 'coresim-perms-'));
  });

  afterEach(async () => {
    await rm(dataPath, {recursive: true, force: true, maxRetries: 10, retryDelay: 50});
  });

  it('maps every supported TCC service identifier on grant, revoke, reset, and get', async () => {
    const expected: Record<Exclude<SimPermissionService, 'notifications'>, string> = {
      calendar: 'kTCCServiceCalendar',
      camera: 'kTCCServiceCamera',
      contacts: 'kTCCServiceAddressBook',
      faceid: 'kTCCServiceFaceID',
      health: 'kTCCServiceMSO',
      homekit: 'kTCCServiceWillow',
      medialibrary: 'kTCCServiceMediaLibrary',
      microphone: 'kTCCServiceMicrophone',
      motion: 'kTCCServiceMotion',
      photos: 'kTCCServicePhotos',
      reminders: 'kTCCServiceReminders',
      siri: 'kTCCServiceSiri',
      speech: 'kTCCServiceSpeechRecognition',
      usertracking: 'kTCCServiceUserTracking',
    };

    const grant = mock.fn(async () => {});
    const revoke = mock.fn(async () => {});
    const reset = mock.fn(async () => {});
    const get = mock.fn(async () => 'granted' as const);
    const sim = {
      _findDevice: mock.fn(async () => ({
        grantPermission: grant,
        revokePermission: revoke,
        resetPermission: reset,
        getPermission: get,
      })),
    } as any;

    for (const [service, identifier] of Object.entries(expected) as Array<
      [Exclude<SimPermissionService, 'notifications'>, string]
    >) {
      await grantPermission.call(sim, udid, service, 'com.example.app');
      await revokePermission.call(sim, udid, service, 'com.example.app');
      await resetPermission.call(sim, udid, service, 'com.example.app');
      assert.equal(await getPermission.call(sim, udid, service, 'com.example.app'), 'granted');

      assert.deepEqual(grant.mock.calls.at(-1)?.arguments, [identifier, 'com.example.app', 'granted']);
      assert.deepEqual(revoke.mock.calls.at(-1)?.arguments, [identifier, 'com.example.app']);
      assert.deepEqual(reset.mock.calls.at(-1)?.arguments, [identifier, 'com.example.app']);
      assert.deepEqual(get.mock.calls.at(-1)?.arguments, [identifier, 'com.example.app']);
    }
  });

  it('allows limited status for photos and rejects invalid status/service combinations', async () => {
    const grant = mock.fn(async () => {});
    const findDevice = mock.fn(async () => ({grantPermission: grant}));
    const sim = {_findDevice: findDevice} as any;

    await grantPermission.call(sim, udid, 'photos', 'com.example.app', 'limited');
    assert.deepEqual(grant.mock.calls[0].arguments, ['kTCCServicePhotos', 'com.example.app', 'limited']);

    await assert.rejects(
      grantPermission.call(sim, udid, 'camera', 'com.example.app', 'limited'),
      /'limited' is only a valid status for the 'photos' service, not 'camera'/,
    );
    await assert.rejects(
      grantPermission.call(sim, udid, 'camera', 'com.example.app', 'critical'),
      /'critical' is only a valid status for the 'notifications' service, not 'camera'/,
    );
    await assert.rejects(
      grantPermission.call(sim, udid, 'location' as SimPermissionService, 'com.example.app'),
      /'location' is not a supported permission/,
    );
    await assert.rejects(
      getPermission.call(sim, udid, 'notifications', 'com.example.app'),
      /The status of the 'notifications' permission cannot be read/,
    );
    assert.equal(findDevice.mock.calls.length, 1);
  });

  it('writes BulletinBoardStore for notifications on a shut-down device without touching SpringBoard', async () => {
    const listProcesses = mock.fn(async () => []);
    const spawnProcess = mock.fn(async () => createFakeProc());
    const sim = {
      _options: {bulletinBoardVersions: [2, 3]},
      _findDevice: async () => ({
        dataPath: () => dataPath,
        state: () => SimDeviceState.Shutdown,
      }),
      listProcesses,
      spawnProcess,
    } as any;

    const storePath = path.join(dataPath, 'Library', 'BulletinBoard', 'VersionedSectionInfo.plist');

    await grantPermission.call(sim, udid, 'notifications', 'com.example.app');
    assert.deepEqual(await readNotificationSettings(storePath, 'com.example.app'), {
      allowsNotifications: true,
      criticalAlertSetting: 0,
    });

    await grantPermission.call(sim, udid, 'notifications', 'com.example.app', 'critical');
    assert.deepEqual(await readNotificationSettings(storePath, 'com.example.app'), {
      allowsNotifications: true,
      criticalAlertSetting: 2,
    });

    await revokePermission.call(sim, udid, 'notifications', 'com.example.app');
    assert.deepEqual(await readNotificationSettings(storePath, 'com.example.app'), {
      allowsNotifications: false,
      criticalAlertSetting: 0,
    });

    await resetPermission.call(sim, udid, 'notifications', 'com.example.app');
    assert.equal(await readNotificationSettings(storePath, 'com.example.app'), undefined);

    assert.equal(listProcesses.mock.calls.length, 0);
    assert.equal(spawnProcess.mock.calls.length, 0);
  });

  it('pauses and restarts SpringBoard when updating notifications on a booted device', async (t) => {
    const signals: Array<[number, string | number | undefined]> = [];
    t.mock.method(process, 'kill', (pid: number, sig?: string | number) => {
      signals.push([pid, sig]);
      return true;
    });

    let listCall = 0;
    const sim = {
      _options: {bulletinBoardVersions: [2, 3]},
      _findDevice: async () => ({
        dataPath: () => dataPath,
        state: () => SimDeviceState.Booted,
      }),
      listProcesses: mock.fn(async () => {
        listCall++;
        return [{pid: listCall === 1 ? 4100 : 4200, group: null, name: 'com.apple.SpringBoard'}];
      }),
      spawnProcess: mock.fn(async () => {
        const proc = createFakeProc();
        setImmediate(() => {
          proc.stderr.end();
          proc.emit('exit', 0, null);
        });
        return proc;
      }),
    } as any;

    await grantPermission.call(sim, udid, 'notifications', 'com.example.app');

    assert.deepEqual(signals, [
      [4100, 'SIGSTOP'],
      [4100, 'SIGCONT'],
    ]);
    assert.deepEqual(sim.spawnProcess.mock.calls[0].arguments, [
      udid,
      'launchctl',
      {arguments: ['launchctl', 'stop', 'com.apple.SpringBoard']},
    ]);
    const storePath = path.join(dataPath, 'Library', 'BulletinBoard', 'VersionedSectionInfo.plist');
    assert.equal(await fs.exists(storePath), true);
    assert.deepEqual(await readNotificationSettings(storePath, 'com.example.app'), {
      allowsNotifications: true,
      criticalAlertSetting: 0,
    });
  });

  it('resumes SpringBoard without restarting when resetPermission has nothing to write', async (t) => {
    const signals: Array<[number, string | number | undefined]> = [];
    t.mock.method(process, 'kill', (pid: number, sig?: string | number) => {
      signals.push([pid, sig]);
      return true;
    });

    const spawnProcess = mock.fn(async () => createFakeProc());
    const sim = {
      _options: {bulletinBoardVersions: [2, 3]},
      _findDevice: async () => ({
        dataPath: () => dataPath,
        state: () => SimDeviceState.Booted,
      }),
      listProcesses: mock.fn(async () => [{pid: 5100, group: null, name: 'com.apple.SpringBoard'}]),
      spawnProcess,
    } as any;

    await resetPermission.call(sim, udid, 'notifications', 'com.example.missing');

    assert.deepEqual(signals, [
      [5100, 'SIGSTOP'],
      [5100, 'SIGCONT'],
    ]);
    assert.equal(spawnProcess.mock.calls.length, 0);
  });
});

describe('SpringBoard utility', () => {
  const udid = '11111111-2222-3333-4444-555555555555';

  it('retries pause when SIGSTOP gets ESRCH and succeeds once a new pid appears', async (t) => {
    t.mock.timers.enable({apis: ['setTimeout']});
    let virtualNow = 1000;
    t.mock.method(performance, 'now', () => virtualNow);

    const signals: Array<[number, string | number | undefined]> = [];
    let attempt = 0;
    t.mock.method(process, 'kill', (pid: number, sig?: string | number) => {
      signals.push([pid, sig]);
      if (pid === 101 && sig === 'SIGSTOP') {
        const err = Object.assign(new Error('no such process'), {code: 'ESRCH'});
        throw err;
      }
      return true;
    });

    const sim = {
      listProcesses: mock.fn(async () => {
        attempt++;
        return [{pid: attempt === 1 ? 101 : 102, group: null, name: 'com.apple.SpringBoard'}];
      }),
      spawnProcess: mock.fn(),
    } as any;

    const sb = new SpringBoard(sim, udid);
    const pauseOutcome = await advanceUntilSettled(sb.pause(), () => {
      virtualNow += 300;
      t.mock.timers.tick(300);
    });
    assert.equal(pauseOutcome.status, 'fulfilled');

    sb.resume();
    assert.deepEqual(signals, [
      [101, 'SIGSTOP'],
      [102, 'SIGSTOP'],
      [102, 'SIGCONT'],
    ]);
  });

  it('reports generic not-running error when SpringBoard never appears or process.kill throws non-ESRCH', async (t) => {
    t.mock.timers.enable({apis: ['setTimeout']});
    let virtualNow = 1000;
    t.mock.method(performance, 'now', () => virtualNow);

    const simMissing = {
      listProcesses: mock.fn(async () => []),
      spawnProcess: mock.fn(),
    } as any;
    const sbMissing = new SpringBoard(simMissing, udid);
    const missingOutcome = await advanceUntilSettled(sbMissing.pause(), () => {
      virtualNow += 5_000;
      t.mock.timers.tick(300);
    });
    assert.equal(missingOutcome.status, 'rejected');
    assert.ok(missingOutcome.reason instanceof Error);
    assert.match(missingOutcome.reason.message, /com\.apple\.SpringBoard is not running/);

    // SpringBoard.pause() catches all waitForCondition failures and deliberately falls back to the
    // generic "not running" message, while a non-ESRCH error aborts retries immediately.
    t.mock.method(process, 'kill', () => {
      throw Object.assign(new Error('operation not permitted'), {code: 'EPERM'});
    });
    const listProcessesPerm = mock.fn(async () => [{pid: 401, group: null, name: 'com.apple.SpringBoard'}]);
    const simPerm = {
      listProcesses: listProcessesPerm,
      spawnProcess: mock.fn(),
    } as any;
    const sbPerm = new SpringBoard(simPerm, udid);
    await assert.rejects(sbPerm.pause(), /com\.apple\.SpringBoard is not running/);
    assert.equal(listProcessesPerm.mock.calls.length, 1);
  });

  it('rejects restart when a new SpringBoard pid does not appear within timeout', async (t) => {
    t.mock.timers.enable({apis: ['setTimeout']});
    let virtualNow = 1000;
    t.mock.method(performance, 'now', () => virtualNow);
    t.mock.method(process, 'kill', () => true);

    const sim = {
      listProcesses: mock.fn(async () => [{pid: 501, group: null, name: 'com.apple.SpringBoard'}]),
      spawnProcess: mock.fn(async () => {
        const proc = createFakeProc();
        setImmediate(() => {
          proc.stderr.end();
          proc.emit('exit', 0, null);
        });
        return proc;
      }),
    } as any;

    const sb = new SpringBoard(sim, udid);
    await sb.pause();
    const restartOutcome = await advanceUntilSettled(sb.restart(), () => {
      virtualNow += 5_000;
      t.mock.timers.tick(300);
    });
    assert.equal(restartOutcome.status, 'rejected');
    assert.ok(restartOutcome.reason instanceof Error);
    assert.match(restartOutcome.reason.message, /com\.apple\.SpringBoard did not restart within 30000ms/);
  });

  it('always resumes SpringBoard if launchctl stop fails and formats exit code, signal, and stderr', async (t) => {
    const signals: Array<[number, string | number | undefined]> = [];
    t.mock.method(process, 'kill', (pid: number, sig?: string | number) => {
      signals.push([pid, sig]);
      return true;
    });

    const sim = {
      listProcesses: mock.fn(async () => [{pid: 201, group: null, name: 'com.apple.SpringBoard'}]),
      spawnProcess: mock.fn(async () => {
        const proc = createFakeProc();
        setImmediate(() => {
          proc.stderr.end('service busy\n');
          proc.emit('exit', 3, null);
        });
        return proc;
      }),
    } as any;

    const sb = new SpringBoard(sim, udid);
    await sb.pause();
    await assert.rejects(
      sb.restart(),
      /'launchctl stop com\.apple\.SpringBoard' failed with exit code 3: service busy/,
    );
    assert.deepEqual(signals, [
      [201, 'SIGSTOP'],
      [201, 'SIGCONT'],
    ]);
  });

  it('surfaces stream errors from launchctl stop and still resumes SpringBoard', async (t) => {
    const signals: Array<[number, string | number | undefined]> = [];
    t.mock.method(process, 'kill', (pid: number, sig?: string | number) => {
      signals.push([pid, sig]);
      return true;
    });

    const sim = {
      listProcesses: mock.fn(async () => [{pid: 301, group: null, name: 'com.apple.SpringBoard'}]),
      spawnProcess: mock.fn(async () => {
        const proc = createFakeProc();
        setImmediate(() => {
          proc.stderr.emit('error', new Error('broken pipe'));
        });
        return proc;
      }),
    } as any;

    const sb = new SpringBoard(sim, udid);
    await sb.pause();
    await assert.rejects(sb.restart(), /broken pipe/);
    assert.deepEqual(signals, [
      [301, 'SIGSTOP'],
      [301, 'SIGCONT'],
    ]);
  });
});
