import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {PassThrough} from 'node:stream';
import {afterEach, beforeEach, describe, it, mock} from 'node:test';

import sinon from 'sinon';
import * as teenProcess from 'teen_process';

let currentExec: (...args: any[]) => any = async () => ({stdout: '', stderr: ''});

mock.module('teen_process', {
  namedExports: {
    ...teenProcess,
    exec: (...args: any[]) => currentExec(...args),
  },
});

const {backupKeychains, clearKeychains, restoreKeychains} = await import('../../lib/extensions/keychain.js');
const {LAUNCHCTL_PATH} = await import('../../lib/native/spawn.js');

const UDID = 'SIM-KEYCHAIN-UDID';

function fakeSuccessfulExit(stderr = '') {
  const proc = Object.assign(new EventEmitter(), {stdout: new PassThrough(), stderr: new PassThrough()});
  setImmediate(() => {
    proc.emit('exit', 0, null);
    setImmediate(() => proc.stderr.end(stderr));
  });
  return proc;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

describe('keychain extension', function () {
  let sandbox: sinon.SinonSandbox;
  let execStub: sinon.SinonStub;
  let tmpRoot: string;
  let keychainDir: string;
  let launchDaemonsDir: string;
  let securitydPlist: string;
  let sim: any;

  beforeEach(async function () {
    sandbox = sinon.createSandbox();
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'appium-sim-keychain-'));
    keychainDir = path.join(tmpRoot, 'Keychains');
    launchDaemonsDir = path.join(tmpRoot, 'LaunchDaemons');
    securitydPlist = path.join(launchDaemonsDir, 'com.apple.securityd.plist');
    await fs.mkdir(keychainDir, {recursive: true});
    await fs.mkdir(launchDaemonsDir, {recursive: true});

    execStub = sandbox.stub().callsFake(async (cmd: string, args: string[]) => {
      if (cmd === 'zip') {
        await fs.writeFile(args[1], 'zip-bytes');
      }
      return {stdout: '', stderr: ''};
    });
    currentExec = execStub;

    sim = {
      udid: UDID,
      keychainPath: keychainDir,
      _keychainsBackupPath: null,
      log: {
        info: sandbox.stub(),
        debug: sandbox.stub(),
        warn: sandbox.stub(),
      },
      isRunning: sandbox.stub().resolves(false),
      getLaunchDaemonsRoot: sandbox.stub().resolves(launchDaemonsDir),
      _native: {
        spawnProcess: sandbox.stub().callsFake(async () => fakeSuccessfulExit()),
      },
    };
  });

  afterEach(async function () {
    sandbox.restore();
    if (typeof sim._keychainsBackupPath === 'string') {
      await fs.rm(sim._keychainsBackupPath, {force: true});
    }
    await fs.rm(tmpRoot, {recursive: true, force: true});
  });

  describe('backupKeychains', function () {
    it('returns false and cleans up any previous backup when keychains directory is empty or missing', async function () {
      const staleBackup = path.join(tmpRoot, 'stale-backup.zip');
      await fs.writeFile(staleBackup, 'old');
      sim._keychainsBackupPath = staleBackup;

      assert.strictEqual(await backupKeychains.call(sim), false);
      assert.strictEqual(sim._keychainsBackupPath, null);
      assert.strictEqual(await pathExists(staleBackup), false);
      sinon.assert.notCalled(execStub);

      await fs.rm(keychainDir, {recursive: true, force: true});
      assert.strictEqual(await backupKeychains.call(sim), false);
      sinon.assert.notCalled(execStub);
    });

    it('zips keychains into a temp archive and deletes the prior archive on repeated backup', async function () {
      await fs.writeFile(path.join(keychainDir, 'keychain-2.db'), 'db');

      assert.strictEqual(await backupKeychains.call(sim), true);
      const firstBackup = sim._keychainsBackupPath;
      assert.strictEqual(typeof firstBackup, 'string');
      assert.ok(firstBackup.endsWith('.zip'));
      assert.strictEqual(await pathExists(firstBackup), true);

      sinon.assert.calledOnceWithExactly(execStub, 'zip', ['-r', firstBackup, `Keychains${path.sep}`], {
        cwd: tmpRoot,
      });

      assert.strictEqual(await backupKeychains.call(sim), true);
      const secondBackup = sim._keychainsBackupPath;
      assert.notStrictEqual(secondBackup, firstBackup);
      assert.strictEqual(await pathExists(firstBackup), false);
      assert.strictEqual(await pathExists(secondBackup), true);
    });

    it('wraps zip execution failures with original error context and cause', async function () {
      await fs.writeFile(path.join(keychainDir, 'keychain-2.db'), 'db');
      const cause = Object.assign(new Error('exit 12'), {stderr: 'zip failed'});
      execStub.rejects(cause);

      await assert.rejects(backupKeychains.call(sim), (err: any) => {
        assert.match(err.message, /Cannot create keychains backup.*Original error: zip failed/);
        assert.strictEqual(err.cause, cause);
        return true;
      });
    });
  });

  for (const operation of [clearKeychains, restoreKeychains]) {
    it(`continues ${operation.name} and reloads securityd when it was already unloaded`, async function () {
      await fs.writeFile(securitydPlist, '<plist/>');
      sim._keychainsBackupPath = path.join(tmpRoot, 'backup.zip');
      await fs.writeFile(sim._keychainsBackupPath, 'zip');
      sim.isRunning.resolves(true);
      const marker = path.join(keychainDir, 'marker');
      await fs.writeFile(marker, 'old');
      sim._native.spawnProcess
        .onFirstCall()
        .callsFake(async () => fakeSuccessfulExit('Unload failed: 113: Could not find specified service\n'));

      await operation.bind(sim)();

      assert.equal(await pathExists(marker), false);
      sinon.assert.calledTwice(sim._native.spawnProcess);
      assert.deepEqual(sim._native.spawnProcess.secondCall.args[2].arguments, [LAUNCHCTL_PATH, 'load', securitydPlist]);
    });

    it(`keeps files untouched on a zero-exit unload failure in ${operation.name}`, async function () {
      await fs.writeFile(securitydPlist, '<plist/>');
      sim._keychainsBackupPath = path.join(tmpRoot, 'backup.zip');
      await fs.writeFile(sim._keychainsBackupPath, 'zip');
      sim.isRunning.resolves(true);
      const marker = path.join(keychainDir, 'marker');
      await fs.writeFile(marker, 'unchanged');
      sim._native.spawnProcess
        .onFirstCall()
        .callsFake(async () => fakeSuccessfulExit('Unload failed: 2: No such file\n'));
      sim._native.spawnProcess
        .onSecondCall()
        .callsFake(async () => fakeSuccessfulExit('Load failed: 37: Operation already in progress\n'));

      await assert.rejects(operation.bind(sim)(), /Unload failed: 2/);
      assert.equal(await fs.readFile(marker, 'utf8'), 'unchanged');
      assert.equal(await fs.readFile(sim._keychainsBackupPath, 'utf8'), 'zip');
      sinon.assert.notCalled(execStub);
      sinon.assert.calledTwice(sim._native.spawnProcess);
      sinon.assert.notCalled(sim.log.warn);
    });

    it(`preserves the first error if reloading securityd also fails in ${operation.name}`, async function () {
      await fs.writeFile(securitydPlist, '<plist/>');
      sim._keychainsBackupPath = path.join(tmpRoot, 'backup.zip');
      await fs.writeFile(sim._keychainsBackupPath, 'zip');
      sim.isRunning.resolves(true);
      const original = new Error('unload failed');
      sim._native.spawnProcess.onFirstCall().rejects(original);
      sim._native.spawnProcess.onSecondCall().rejects(new Error('load failed'));

      await assert.rejects(operation.bind(sim)(), (err) => err === original);
      sinon.assert.calledOnceWithMatch(sim.log.warn, /load failed/);
    });

    it(`reloads securityd without modifying keychains if unload fails in ${operation.name}`, async function () {
      await fs.writeFile(securitydPlist, '<plist/>');
      sim._keychainsBackupPath = path.join(tmpRoot, 'backup.zip');
      await fs.writeFile(sim._keychainsBackupPath, 'zip');
      sim.isRunning.resolves(true);
      const marker = path.join(keychainDir, 'marker');
      await fs.writeFile(marker, 'unchanged');
      sim._native.spawnProcess.onFirstCall().rejects(new Error('unload timed out'));

      await assert.rejects(operation.bind(sim)(), /unload timed out/);
      assert.strictEqual(await fs.readFile(marker, 'utf8'), 'unchanged');
      sinon.assert.notCalled(execStub);
      assert.deepStrictEqual(sim._native.spawnProcess.args, [
        [UDID, LAUNCHCTL_PATH, {arguments: [LAUNCHCTL_PATH, 'unload', securitydPlist]}],
        [UDID, LAUNCHCTL_PATH, {arguments: [LAUNCHCTL_PATH, 'load', securitydPlist]}],
      ]);
    });
  }

  describe('restoreKeychains', function () {
    it('throws when no backup archive exists', async function () {
      await assert.rejects(restoreKeychains.call(sim), /The keychains backup archive does not exist/);

      sim._keychainsBackupPath = path.join(tmpRoot, 'missing.zip');
      await assert.rejects(restoreKeychains.call(sim), /The keychains backup archive does not exist/);
    });

    it('restores while simulator is shut down, applies comma-separated exclude patterns, and deletes the backup', async function () {
      const backupFile = path.join(tmpRoot, 'backup.zip');
      await fs.writeFile(backupFile, 'zip');
      await fs.writeFile(path.join(keychainDir, 'old.db'), 'old');
      sim._keychainsBackupPath = backupFile;
      sim.isRunning.resolves(false);

      const result = await restoreKeychains.call(sim, '*.db*, secret.sqlite ');

      assert.strictEqual(result, true);
      assert.strictEqual(sim._keychainsBackupPath, null);
      assert.strictEqual(await pathExists(backupFile), false);
      assert.strictEqual(await pathExists(path.join(keychainDir, 'old.db')), false);
      assert.strictEqual(await pathExists(keychainDir), true);
      sinon.assert.notCalled(sim._native.spawnProcess);
      sinon.assert.calledOnceWithExactly(execStub, 'unzip', [
        '-o',
        backupFile,
        '-x',
        '*.db*',
        '-x',
        'secret.sqlite',
        '-d',
        tmpRoot,
      ]);
    });

    it('throws before touching files when simulator is running and securityd plist is missing', async function () {
      const backupFile = path.join(tmpRoot, 'backup.zip');
      await fs.writeFile(backupFile, 'zip');
      sim._keychainsBackupPath = backupFile;
      sim.isRunning.resolves(true);

      await assert.rejects(
        restoreKeychains.call(sim),
        /Cannot clear keychains because '.*com\.apple\.securityd\.plist' does not exist/,
      );
      sinon.assert.notCalled(sim._native.spawnProcess);
      sinon.assert.notCalled(execStub);
    });

    it('unloads securityd, unzips with array excludePatterns, deletes the backup, and reloads securityd when simulator is running', async function () {
      await fs.writeFile(securitydPlist, '<plist/>');
      const backupFile = path.join(tmpRoot, 'backup.zip');
      await fs.writeFile(backupFile, 'zip');
      await fs.writeFile(path.join(keychainDir, 'old.db'), 'old');
      sim._keychainsBackupPath = backupFile;
      sim.isRunning.resolves(true);

      const sequence: string[] = [];
      sim._native.spawnProcess.callsFake(async (_udid: string, _bin: string, opts: {arguments: string[]}) => {
        sequence.push(opts.arguments[1]);
        return fakeSuccessfulExit();
      });
      execStub.callsFake(async (cmd: string) => {
        sequence.push(cmd);
        return {stdout: '', stderr: ''};
      });

      const result = await restoreKeychains.call(sim, ['*.tmp', '*.db-wal']);

      assert.strictEqual(result, true);
      assert.strictEqual(sim._keychainsBackupPath, null);
      assert.strictEqual(await pathExists(backupFile), false);
      assert.strictEqual(await pathExists(path.join(keychainDir, 'old.db')), false);
      assert.strictEqual(await pathExists(keychainDir), true);
      assert.deepStrictEqual(sequence, ['unload', 'unzip', 'load']);
      sinon.assert.calledOnceWithExactly(execStub, 'unzip', [
        '-o',
        backupFile,
        '-x',
        '*.tmp',
        '-x',
        '*.db-wal',
        '-d',
        tmpRoot,
      ]);
      assert.deepStrictEqual(sim._native.spawnProcess.firstCall.args, [
        UDID,
        LAUNCHCTL_PATH,
        {arguments: [LAUNCHCTL_PATH, 'unload', securitydPlist]},
      ]);
      assert.deepStrictEqual(sim._native.spawnProcess.secondCall.args, [
        UDID,
        LAUNCHCTL_PATH,
        {arguments: [LAUNCHCTL_PATH, 'load', securitydPlist]},
      ]);
    });

    it('unloads and reloads securityd around unzip when simulator is running, even if unzip fails', async function () {
      await fs.writeFile(securitydPlist, '<plist/>');
      const backupFile = path.join(tmpRoot, 'backup.zip');
      await fs.writeFile(backupFile, 'zip');
      sim._keychainsBackupPath = backupFile;
      sim.isRunning.resolves(true);

      const cause = Object.assign(new Error('unzip err'), {stdout: 'corrupt archive'});
      execStub.rejects(cause);

      await assert.rejects(restoreKeychains.call(sim, ['*.tmp']), (err: any) => {
        assert.match(err.message, /Cannot restore keychains.*Original error: corrupt archive/);
        assert.strictEqual(err.cause, cause);
        return true;
      });

      sinon.assert.calledTwice(sim._native.spawnProcess);
      assert.deepStrictEqual(sim._native.spawnProcess.firstCall.args, [
        UDID,
        LAUNCHCTL_PATH,
        {arguments: [LAUNCHCTL_PATH, 'unload', securitydPlist]},
      ]);
      assert.deepStrictEqual(sim._native.spawnProcess.secondCall.args, [
        UDID,
        LAUNCHCTL_PATH,
        {arguments: [LAUNCHCTL_PATH, 'load', securitydPlist]},
      ]);
    });
  });

  for (const [operation, action] of [
    [clearKeychains, 'cleared'],
    [restoreKeychains, 'restored'],
  ] as const) {
    it(`reports a zero-exit load failure after keychains were ${action}`, async function () {
      await fs.writeFile(securitydPlist, '<plist/>');
      sim._keychainsBackupPath = path.join(tmpRoot, 'backup.zip');
      await fs.writeFile(sim._keychainsBackupPath, 'zip');
      sim.isRunning.resolves(true);
      sim._native.spawnProcess
        .onSecondCall()
        .callsFake(async () =>
          fakeSuccessfulExit('Load failed: 37: Operation already in progress\nLoad failed: 2: No such file\n'),
        );
      await assert.rejects(operation.bind(sim)(), new RegExp(`Keychains were ${action}.*Load failed: 2`, 's'));
    });

    it(`reports that keychains were ${action} if only the reload fails`, async function () {
      await fs.writeFile(securitydPlist, '<plist/>');
      const backupFile = path.join(tmpRoot, 'backup.zip');
      await fs.writeFile(backupFile, 'zip');
      sim._keychainsBackupPath = backupFile;
      sim.isRunning.resolves(true);
      const cause = Object.assign(new Error('load timed out'), {name: 'TimeoutError'});
      sim._native.spawnProcess.onSecondCall().rejects(cause);
      await assert.rejects(operation.bind(sim)(), (err: Error) => {
        assert.strictEqual(err.cause, cause);
        assert.strictEqual(err.name, 'TimeoutError');
        assert.match(
          err.message,
          new RegExp(`Keychains were ${action}, but reloading securityd failed.*load timed out`),
        );
        return true;
      });
      if (action === 'restored') {
        assert.strictEqual(sim._keychainsBackupPath, null);
        assert.strictEqual(await pathExists(backupFile), false);
      }
    });
  }

  describe('clearKeychains', function () {
    it('throws when securityd plist does not exist', async function () {
      await assert.rejects(
        clearKeychains.call(sim),
        /Cannot clear keychains because '.*com\.apple\.securityd\.plist' does not exist/,
      );
      sinon.assert.notCalled(sim._native.spawnProcess);
    });

    it('unloads securityd, clears and recreates keychain directory, then reloads securityd', async function () {
      await fs.writeFile(securitydPlist, '<plist/>');
      const dbFile = path.join(keychainDir, 'keychain-2.db');
      await fs.writeFile(dbFile, 'secret');

      await clearKeychains.call(sim);

      assert.strictEqual(await pathExists(dbFile), false);
      assert.strictEqual(await pathExists(keychainDir), true);
      sinon.assert.calledTwice(sim._native.spawnProcess);
      assert.deepStrictEqual(sim._native.spawnProcess.firstCall.args, [
        UDID,
        LAUNCHCTL_PATH,
        {arguments: [LAUNCHCTL_PATH, 'unload', securitydPlist]},
      ]);
      assert.deepStrictEqual(sim._native.spawnProcess.secondCall.args, [
        UDID,
        LAUNCHCTL_PATH,
        {arguments: [LAUNCHCTL_PATH, 'load', securitydPlist]},
      ]);
    });

    it('still unloads and reloads securityd when keychain directory does not exist', async function () {
      await fs.writeFile(securitydPlist, '<plist/>');
      await fs.rm(keychainDir, {recursive: true, force: true});

      await clearKeychains.call(sim);

      assert.strictEqual(await pathExists(keychainDir), false);
      sinon.assert.calledTwice(sim._native.spawnProcess);
    });
  });
});
