import assert from 'node:assert/strict';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {fs, plist, tempDir} from '@appium/support';

import type * as XcodeModuleType from '../../lib/xcode.js';
import {exec} from './exec-mock.js';

type XcodeModule = typeof XcodeModuleType;

const xcode: XcodeModule = await import('../../lib/xcode.js');

let importCounter = 0;

/**
 * Imports a fresh copy of the module, so memoized results do not leak between tests.
 */
async function importFreshXcode(): Promise<XcodeModule> {
  return (await import(`../../lib/xcode.js?fresh=${++importCounter}`)) as XcodeModule;
}

function mockExecOutput(outputs: Record<string, string>) {
  exec.mock.mockImplementation(async (cmd: string) => {
    if (!(cmd in outputs)) {
      throw new Error(`Unexpected command '${cmd}'`);
    }
    return {stdout: outputs[cmd], stderr: '', code: 0};
  });
}

describe('xcode', function () {
  let tmpRoot: string;
  let developerDir: string | undefined;

  /**
   * Creates `<name>/Contents/Developer` with the given Info.plist next to it
   * and returns the path to the Developer folder.
   */
  async function createXcodeApp(name: string, info: Record<string, string>): Promise<string> {
    const contentsDir = path.join(tmpRoot, name, 'Contents');
    await fs.mkdirp(path.join(contentsDir, 'Developer'));
    await fs.writeFile(path.join(contentsDir, 'Info.plist'), plist.createPlist(info));
    return path.join(contentsDir, 'Developer');
  }

  beforeEach(async function () {
    tmpRoot = await tempDir.openDir();
    developerDir = process.env.DEVELOPER_DIR;
    delete process.env.DEVELOPER_DIR;
    exec.mock.resetCalls();
    exec.mock.mockImplementation(async () => ({stdout: '', stderr: '', code: 0}));
  });

  afterEach(async function () {
    if (developerDir === undefined) {
      delete process.env.DEVELOPER_DIR;
    } else {
      process.env.DEVELOPER_DIR = developerDir;
    }
    await fs.rimraf(tmpRoot);
  });

  describe('getPathFromXcodeSelect', function () {
    it('should return the Developer folder printed by xcode-select', async function () {
      const developerRoot = await createXcodeApp('Xcode.app', {CFBundleIdentifier: 'com.apple.dt.Xcode'});
      mockExecOutput({'xcode-select': `${developerRoot}\n`});

      assert.equal(await xcode.getPathFromXcodeSelect(5000), developerRoot);
      assert.deepEqual(exec.mock.calls[0].arguments, ['xcode-select', ['--print-path'], {timeout: 5000}]);
    });

    it('should propose installed Xcode apps if Command Line Tools are selected', async function () {
      const xcodeApp = path.dirname(path.dirname(await createXcodeApp('Xcode.app', {})));
      const xcodeBetaApp = path.dirname(path.dirname(await createXcodeApp('Xcode-beta.app', {})));
      mockExecOutput({
        'xcode-select': `${path.join(tmpRoot, 'CommandLineTools')}\n`,
        '/usr/bin/mdfind': `${xcodeApp}\n${xcodeBetaApp}\n`,
      });

      await assert.rejects(xcode.getPathFromXcodeSelect(), (err: Error) => {
        assert.match(err.message, /is not a valid Xcode path/);
        assert.match(err.message, /Consider running any of:/);
        assert.ok(err.message.includes(`sudo xcode-select -s "${path.join(xcodeApp, 'Contents', 'Developer')}"`));
        assert.ok(err.message.includes(`sudo xcode-select -s "${path.join(xcodeBetaApp, 'Contents', 'Developer')}"`));
        return true;
      });
    });

    it('should propose the only installed Xcode app if Command Line Tools are selected', async function () {
      const xcodeApp = path.dirname(path.dirname(await createXcodeApp('Xcode.app', {})));
      mockExecOutput({
        'xcode-select': `${path.join(tmpRoot, 'CommandLineTools')}\n`,
        '/usr/bin/mdfind': `${xcodeApp}\n`,
      });

      await assert.rejects(xcode.getPathFromXcodeSelect(), (err: Error) => {
        assert.ok(err.message.includes(`sudo xcode-select -s "${path.join(xcodeApp, 'Contents', 'Developer')}"`));
        assert.doesNotMatch(err.message, /any of/);
        return true;
      });
    });

    it('should suggest installing Xcode if xcode-select prints nothing', async function () {
      mockExecOutput({'xcode-select': '\n', '/usr/bin/mdfind': ''});

      await assert.rejects(xcode.getPathFromXcodeSelect(), (err: Error) => {
        assert.match(err.message, /returned an empty string/);
        assert.match(err.message, /Consider installing Xcode/);
        return true;
      });
    });

    it('should include stderr of a failed xcode-select call', async function () {
      const execError = Object.assign(new Error('Command failed'), {
        stderr: 'xcode-select: error: unable to get active developer directory',
      });
      exec.mock.mockImplementation(async () => {
        throw execError;
      });

      await assert.rejects(xcode.getPathFromXcodeSelect(), (err: Error) => {
        assert.match(err.message, /unable to get active developer directory/);
        assert.equal(err.cause, execError);
        return true;
      });
    });
  });

  describe('getPathFromDeveloperDir', function () {
    it('should return DEVELOPER_DIR if it points to Xcode', async function () {
      process.env.DEVELOPER_DIR = await createXcodeApp('Xcode.app', {CFBundleIdentifier: 'com.apple.dt.Xcode'});

      assert.equal(await xcode.getPathFromDeveloperDir(), process.env.DEVELOPER_DIR);
    });

    it('should reject DEVELOPER_DIR which does not point to Xcode', async function () {
      process.env.DEVELOPER_DIR = path.join(tmpRoot, 'yolo');

      await assert.rejects(
        xcode.getPathFromDeveloperDir(),
        /provided in DEVELOPER_DIR environment variable is not a valid path/,
      );
    });

    it('should reject if DEVELOPER_DIR is not set', async function () {
      await assert.rejects(xcode.getPathFromDeveloperDir(), /DEVELOPER_DIR environment variable is not set/);
    });
  });

  describe('getPath', function () {
    it('should prefer DEVELOPER_DIR over xcode-select', async function () {
      const {getPath} = await importFreshXcode();
      process.env.DEVELOPER_DIR = await createXcodeApp('Xcode-beta.app', {CFBundleIdentifier: 'com.apple.dt.Xcode'});

      assert.equal(await getPath(), process.env.DEVELOPER_DIR);
      assert.equal(exec.mock.callCount(), 0);
    });

    it('should fall back to xcode-select with the given timeout if DEVELOPER_DIR is not set', async function () {
      const {getPath} = await importFreshXcode();
      const developerRoot = await createXcodeApp('Xcode.app', {CFBundleIdentifier: 'com.apple.dt.Xcode'});
      mockExecOutput({'xcode-select': `${developerRoot}\n`});

      assert.equal(await getPath(3000), developerRoot);
      assert.deepEqual(exec.mock.calls[0].arguments, ['xcode-select', ['--print-path'], {timeout: 3000}]);
    });
  });

  describe('getVersion', function () {
    it('should read Xcode only once for repeated calls', async function (t) {
      const {getPath, getVersion} = await importFreshXcode();
      process.env.DEVELOPER_DIR = await createXcodeApp('Xcode.app', {
        CFBundleIdentifier: 'com.apple.dt.Xcode',
        CFBundleShortVersionString: '16.2',
      });
      const exists = t.mock.method(fs, 'exists');

      await getPath();
      await getVersion(false);
      const callsAfterFirstRead = exists.mock.callCount();
      assert.ok(callsAfterFirstRead > 0);

      await getPath();
      await getVersion(false);
      assert.equal(exists.mock.callCount(), callsAfterFirstRead);
    });

    it('should drop a zero patch version', async function () {
      const {getVersion} = await importFreshXcode();
      process.env.DEVELOPER_DIR = await createXcodeApp('Xcode.app', {
        CFBundleIdentifier: 'com.apple.dt.Xcode',
        CFBundleShortVersionString: '16.2',
      });

      assert.equal(await getVersion(false), '16.2');
      const version = await getVersion(true);
      assert.equal(version.versionString, '16.2');
      assert.equal(version.versionFloat, 16.2);
      assert.equal(version.major, 16);
      assert.equal(version.minor, 2);
      assert.equal(version.patch, undefined);
      assert.equal(`${version}`, '16.2');
    });

    it('should keep a non-zero patch version', async function () {
      const {getVersion} = await importFreshXcode();
      process.env.DEVELOPER_DIR = await createXcodeApp('Xcode.app', {
        CFBundleIdentifier: 'com.apple.dt.Xcode',
        CFBundleShortVersionString: '15.0.1',
      });

      const version = await getVersion(true);
      assert.equal(version.versionString, '15.0.1');
      assert.equal(version.patch, 1);
    });
  });

  describe('getClangVersion', function () {
    it('should parse the Apple clang build number', async function (t) {
      t.mock.method(fs, 'which', async () => '/usr/bin/clang');
      mockExecOutput({
        clang:
          'Apple clang version 16.0.0 (clang-1600.0.26.6)\n' +
          'Target: arm64-apple-darwin24.2.0\n' +
          'Thread model: posix\n' +
          'InstalledDir: /Library/Developer/CommandLineTools/usr/bin\n',
      });

      assert.equal(await xcode.getClangVersion(), '1600.0.26.6');
      assert.deepEqual(exec.mock.calls[0].arguments, ['clang', ['--version']]);
    });

    it('should return null for a clang without an Apple build number', async function (t) {
      t.mock.method(fs, 'which', async () => '/opt/homebrew/opt/llvm/bin/clang');
      mockExecOutput({clang: 'Homebrew clang version 19.1.7\nTarget: arm64-apple-darwin24.2.0\n'});

      assert.equal(await xcode.getClangVersion(), null);
    });

    it('should return null without calling clang if it is not installed', async function (t) {
      t.mock.method(fs, 'which', async () => {
        throw new Error('not found: clang');
      });

      assert.equal(await xcode.getClangVersion(), null);
      assert.equal(exec.mock.callCount(), 0);
    });
  });

  describe('SDK versions', function () {
    it('should return the trimmed iOS simulator SDK version', async function () {
      mockExecOutput({xcrun: '18.2\n'});

      assert.equal(await xcode.getMaxIOSSDKWithoutRetry(), '18.2');
      assert.deepEqual(exec.mock.calls[0].arguments, [
        'xcrun',
        ['--sdk', 'iphonesimulator', '--show-sdk-version'],
        {timeout: 15000},
      ]);
    });

    it('should reject a non-numeric iOS SDK version', async function () {
      mockExecOutput({xcrun: 'unknown\n'});

      await assert.rejects(xcode.getMaxIOSSDKWithoutRetry(), /non-numeric iOS SDK version/);
    });

    it('should return the trimmed tvOS simulator SDK version', async function () {
      mockExecOutput({xcrun: '18.2\n'});

      assert.equal(await xcode.getMaxTVOSSDKWithoutRetry(3000), '18.2');
      assert.deepEqual(exec.mock.calls[0].arguments, [
        'xcrun',
        ['--sdk', 'appletvsimulator', '--show-sdk-version'],
        {timeout: 3000},
      ]);
    });

    it('should reject a non-numeric tvOS SDK version', async function () {
      mockExecOutput({xcrun: 'unknown\n'});

      await assert.rejects(xcode.getMaxTVOSSDKWithoutRetry(), /non-numeric tvOS SDK version/);
    });

    it('should retry a failed iOS xcrun call', async function () {
      const {getMaxIOSSDK} = await importFreshXcode();
      exec.mock.mockImplementationOnce(async () => {
        throw new Error('xcrun timed out');
      }, 0);
      exec.mock.mockImplementationOnce(async () => ({stdout: '18.2\n', stderr: '', code: 0}), 1);

      assert.equal(await getMaxIOSSDK(), '18.2');
      assert.equal(exec.mock.callCount(), 2);
    });

    it('should retry a failed tvOS xcrun call', async function () {
      const {getMaxTVOSSDK} = await importFreshXcode();
      exec.mock.mockImplementationOnce(async () => {
        throw new Error('xcrun timed out');
      }, 0);
      exec.mock.mockImplementationOnce(async () => ({stdout: '18.2\n', stderr: '', code: 0}), 1);

      assert.equal(await getMaxTVOSSDK(), '18.2');
      assert.equal(exec.mock.callCount(), 2);
      const tvosArgs = ['--sdk', 'appletvsimulator', '--show-sdk-version'];
      assert.deepEqual(exec.mock.calls[0].arguments[1], tvosArgs);
      assert.deepEqual(exec.mock.calls[1].arguments[1], tvosArgs);
    });
  });
});
