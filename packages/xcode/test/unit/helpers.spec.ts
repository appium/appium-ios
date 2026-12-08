import assert from 'node:assert/strict';
import path from 'node:path';
import {afterEach, beforeEach, describe, it, mock} from 'node:test';

import {fs, plist, tempDir} from '@appium/support';
import * as teenProcess from 'teen_process';

type ExecResult = {stdout: string; stderr: string; code: number};

const exec = mock.fn(async (_cmd: string, _args: string[], _opts?: object): Promise<ExecResult> => ({
  stdout: '',
  stderr: '',
  code: 0,
}));

// Must run before the helpers are imported, so their `exec` import resolves to this mock.
mock.module('teen_process', {namedExports: {...teenProcess, exec}});

const {findAppPaths, readXcodePlist, runXcrunCommand} = await import('../../lib/helpers.js');

describe('helpers', function () {
  let tmpRoot: string;

  beforeEach(async function () {
    tmpRoot = await tempDir.openDir();
    exec.mock.resetCalls();
  });

  afterEach(async function () {
    await fs.rimraf(tmpRoot);
  });

  describe('runXcrunCommand', function () {
    it('should run xcrun with the given arguments and timeout', async function () {
      exec.mock.mockImplementationOnce(async () => ({stdout: '18.2\n', stderr: '', code: 0}));

      const result = await runXcrunCommand(['--sdk', 'iphonesimulator', '--show-sdk-version'], 5000);

      assert.equal(result.stdout, '18.2\n');
      assert.deepEqual(exec.mock.calls[0].arguments, [
        'xcrun',
        ['--sdk', 'iphonesimulator', '--show-sdk-version'],
        {timeout: 5000},
      ]);
    });

    it('should append stderr to the error message', async function () {
      const stderr = 'xcrun: error: SDK "iphonesimulator" cannot be located';
      const err = Object.assign(new Error('Command failed'), {stderr});
      exec.mock.mockImplementationOnce(async () => {
        throw err;
      });

      await assert.rejects(runXcrunCommand(['--sdk', 'iphonesimulator', '--show-sdk-version']), (e: Error) => {
        assert.equal(e, err);
        assert.ok(e.message.includes(stderr));
        return true;
      });
    });

    it('should keep the error message if there is no stderr', async function () {
      exec.mock.mockImplementationOnce(async () => {
        throw new Error('Command failed');
      });

      await assert.rejects(runXcrunCommand(['--show-sdk-version']), {message: 'Command failed'});
    });

    it('should wrap a non-Error rejection', async function () {
      exec.mock.mockImplementationOnce(async () => {
        throw 'killed';
      });

      await assert.rejects(runXcrunCommand(['--show-sdk-version']), (e: Error) => {
        assert.ok(e instanceof Error);
        assert.equal(e.message, 'killed');
        assert.equal(e.cause, 'killed');
        return true;
      });
    });
  });

  describe('findAppPaths', function () {
    it('should return the Spotlight matches that exist on disk', async function () {
      const xcodeApp = path.join(tmpRoot, 'Xcode.app');
      const xcodeBetaApp = path.join(tmpRoot, 'Xcode-beta.app');
      await fs.mkdirp(xcodeApp);
      await fs.mkdirp(xcodeBetaApp);
      exec.mock.mockImplementationOnce(async () => ({
        stdout: `${xcodeApp}\n  ${xcodeBetaApp}  \n\n${path.join(tmpRoot, 'Deleted.app')}\n`,
        stderr: '',
        code: 0,
      }));

      assert.deepEqual(await findAppPaths('com.apple.dt.Xcode'), [xcodeApp, xcodeBetaApp]);
      assert.deepEqual(exec.mock.calls[0].arguments, [
        '/usr/bin/mdfind',
        ['kMDItemCFBundleIdentifier=com.apple.dt.Xcode'],
      ]);
    });

    it('should return an empty list if mdfind fails', async function () {
      exec.mock.mockImplementationOnce(async () => {
        throw new Error('mdfind: not found');
      });

      assert.deepEqual(await findAppPaths('com.apple.dt.Xcode'), []);
    });
  });

  describe('readXcodePlist', function () {
    it('should read Info.plist of the Xcode app', async function () {
      const contentsDir = path.join(tmpRoot, 'Xcode.app', 'Contents');
      await fs.mkdirp(path.join(contentsDir, 'Developer'));
      const info = {CFBundleIdentifier: 'com.apple.dt.Xcode', CFBundleShortVersionString: '16.2'};
      await fs.writeFile(path.join(contentsDir, 'Info.plist'), plist.createPlist(info));

      assert.deepEqual(await readXcodePlist(path.join(contentsDir, 'Developer')), info);
    });

    it('should look up Info.plist next to the Developer folder', async function (t) {
      const exists = t.mock.method(fs, 'exists', async () => false);

      assert.deepEqual(await readXcodePlist(path.join(tmpRoot, 'Xcode.app', 'Contents', 'Developer')), {});
      assert.deepEqual(exists.mock.calls[0].arguments, [path.join(tmpRoot, 'Xcode.app', 'Contents', 'Info.plist')]);
    });
  });
});
