import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, symlink} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {describe, it, mock} from 'node:test';
import {pathToFileURL} from 'node:url';

import {
  appInfo,
  getAppContainer,
  installApp,
  installedApps,
  isAppInstalled,
  launchApp,
  removeApp,
  terminateApp,
} from '../../src/commands/app.js';
import type {AppLaunchOptions, NativeSimctl} from '../../src/index.js';

describe('coresim app commands', () => {
  const udid = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';

  it('delegates install, remove, launch, terminate, isAppInstalled, appInfo, and installedApps', async () => {
    const device = {
      installApp: mock.fn(async () => {}),
      uninstallApp: mock.fn(async () => {}),
      launchApp: mock.fn(async () => 4321),
      terminateApp: mock.fn(async () => {}),
      installedApps: mock.fn(async () => ({'com.example.app': {CFBundleIdentifier: 'com.example.app'}})),
      propertiesOfApplication: mock.fn(async () => ({Path: '/Apps/Demo.app'})),
    };
    const sim = {_findDevice: mock.fn(async () => device)} as any;

    await installApp.call(sim, udid, '/tmp/Demo.app');
    await installApp.call(sim, udid, '/tmp/Demo.app', {CFBundleIdentifier: 'com.example.app'});
    await removeApp.call(sim, udid, 'com.example.app');
    assert.equal(await launchApp.call(sim, udid, 'com.example.app', {arguments: ['--test']}), 4321);
    await terminateApp.call(sim, udid, 'com.example.app');
    assert.equal(await isAppInstalled.call(sim, udid, 'com.example.app'), true);
    assert.equal(await isAppInstalled.call(sim, udid, 'com.example.absent'), false);
    assert.deepEqual(await appInfo.call(sim, udid, 'com.example.app'), {Path: '/Apps/Demo.app'});
    assert.deepEqual(await installedApps.call(sim, udid), {
      'com.example.app': {CFBundleIdentifier: 'com.example.app'},
    });

    assert.deepEqual(device.installApp.mock.calls[0].arguments, ['/tmp/Demo.app', {}]);
    assert.deepEqual(device.installApp.mock.calls[1].arguments, [
      '/tmp/Demo.app',
      {CFBundleIdentifier: 'com.example.app'},
    ]);
    assert.deepEqual(device.uninstallApp.mock.calls[0].arguments, ['com.example.app', {}]);
    assert.deepEqual(device.launchApp.mock.calls[0].arguments, ['com.example.app', {arguments: ['--test']}]);
    assert.deepEqual(device.terminateApp.mock.calls[0].arguments, ['com.example.app']);
  });

  it('denies launch output paths that write to the host', async () => {
    const dataPath = await mkdtemp(path.join(os.tmpdir(), 'coresim-data-'));
    try {
      await mkdir(path.join(dataPath, 'tmp'));
      await symlink(os.tmpdir(), path.join(dataPath, 'tmp', 'link'));
      await symlink(path.join(os.tmpdir(), 'absent'), path.join(dataPath, 'tmp', 'dangling'));
      const device = {dataPath: () => dataPath, launchApp: mock.fn(async () => 1)};
      const sim = {_findDevice: async () => device} as any;
      const launch = (options: AppLaunchOptions) => launchApp.call(sim, udid, 'com.example.app', options);

      const denied = [
        'tmp/app.log',
        '/tmp/../../app.log',
        '/tmp/link/app.log',
        '/tmp/dangling',
        `${dataPath}/tmp/link/app.log`,
        `${dataPath}-sibling`,
      ];
      for (const output of denied) {
        await assert.rejects(launch({stdout: output}), /'stdout' /, output);
        await assert.rejects(launch({stderr: output}), /'stderr' /, output);
      }
      await assert.rejects(launch({stdout: 1 as any}), /must be an absolute path/);
      assert.equal(device.launchApp.mock.callCount(), 0);

      await launch({stdout: '/tmp/app.log', stderr: `${dataPath}/tmp/err.log`});
      assert.deepEqual(
        device.launchApp.mock.calls.map((call) => (call.arguments as unknown[])[1]),
        [{stdout: '/tmp/app.log', stderr: `${dataPath}/tmp/err.log`}],
      );
    } finally {
      await rm(dataPath, {recursive: true, force: true});
    }
  });

  it('forwards the launch output paths it has validated', async () => {
    let reads = 0;
    const options: AppLaunchOptions = {
      get stdout() {
        return ++reads === 1 ? '/tmp/app.log' : 'tmp/app.log';
      },
      stderr: '/tmp/err.log',
    };
    const dataPath = path.join(os.tmpdir(), 'coresim-absent-data');
    const device = {dataPath: () => dataPath, launchApp: mock.fn(async () => 1)};
    const sim = {
      _findDevice: async () => {
        options.stderr = 'tmp/err.log';
        return device;
      },
    } as any;

    await launchApp.call(sim, udid, 'com.example.app', options);

    assert.equal(reads, 1);
    assert.deepEqual((device.launchApp.mock.calls[0].arguments as unknown[])[1], {
      stdout: '/tmp/app.log',
      stderr: '/tmp/err.log',
    });
  });

  it('type-checks launchApp options', () => {
    // Never called: `tsc` is the assertion.
    const _typeCheck = async (sim: NativeSimctl, untyped: Record<string, unknown>) => {
      const opts: AppLaunchOptions = {arguments: ['--test']};
      await sim.launchApp(udid, 'com.example.app', opts);
      await sim.launchApp(udid, 'com.example.app', {arguments: ['--test'] as const, environment: process.env});
      await sim.launchApp(udid, 'com.example.app', untyped);
      const unrelated = {foo: 1};
      await sim.launchApp(udid, 'com.example.app', unrelated);
      // @ts-expect-error wait_for_debugger must be a boolean
      await sim.launchApp(udid, 'com.example.app', {wait_for_debugger: 'yes'});
    };
  });

  describe('getAppContainer', () => {
    const makeContainerPath = (name: string) => path.join(os.tmpdir(), name);
    const makeFileUrl = (fsPath: string, trailingSlash = false) => {
      const href = pathToFileURL(fsPath).href;
      return trailingSlash && !href.endsWith('/') ? `${href}/` : href;
    };

    it('resolves app bundle path by default and rejects when Path is missing', async () => {
      const sim = {
        appInfo: mock.fn(async () => ({Path: '/Sim/Applications/Demo.app'})),
      } as any;
      assert.equal(await getAppContainer.call(sim, udid, 'com.example.app'), '/Sim/Applications/Demo.app');

      sim.appInfo = mock.fn(async () => ({}));
      await assert.rejects(
        getAppContainer.call(sim, udid, 'com.example.app', 'app'),
        /No app bundle path was reported for 'com\.example\.app'/,
      );
    });

    it('resolves data container from file:// URL and errors when absent', async () => {
      const dataDir = makeContainerPath('coresim-data-container');
      const sim = {
        appInfo: mock.fn(async () => ({DataContainer: makeFileUrl(dataDir, false)})),
      } as any;
      assert.equal(await getAppContainer.call(sim, udid, 'com.example.app', 'data'), dataDir);

      if (process.platform !== 'win32') {
        sim.appInfo = mock.fn(async () => ({DataContainer: makeFileUrl(dataDir, true)}));
        assert.equal(await getAppContainer.call(sim, udid, 'com.example.app', 'data'), dataDir);
      }

      sim.appInfo = mock.fn(async () => ({DataContainer: undefined}));
      await assert.rejects(
        getAppContainer.call(sim, udid, 'com.example.app', 'data'),
        /No data container was found for 'com\.example\.app'/,
      );
    });

    it('resolves sole App Group for "groups" and rejects empty, ambiguous, or missing-path groups', async () => {
      const groupDir = makeContainerPath('coresim-group-sole');
      const sim = {
        appInfo: mock.fn(async () => ({
          GroupContainers: {'group.com.example.one': makeFileUrl(groupDir, false)},
        })),
      } as any;
      assert.equal(await getAppContainer.call(sim, udid, 'com.example.app', 'groups'), groupDir);

      sim.appInfo = mock.fn(async () => ({GroupContainers: {}}));
      await assert.rejects(
        getAppContainer.call(sim, udid, 'com.example.app', 'groups'),
        /'com\.example\.app' has no App Group containers/,
      );

      sim.appInfo = mock.fn(async () => ({
        GroupContainers: {
          'group.com.example.a': makeFileUrl(makeContainerPath('g-a')),
          'group.com.example.b': makeFileUrl(makeContainerPath('g-b')),
        },
      }));
      await assert.rejects(
        getAppContainer.call(sim, udid, 'com.example.app', 'groups'),
        /multiple App Group containers \(group\.com\.example\.a, group\.com\.example\.b\)/,
      );

      sim.appInfo = mock.fn(async () => ({
        GroupContainers: {'group.com.example.broken': null},
      }));
      await assert.rejects(
        getAppContainer.call(sim, udid, 'com.example.app', 'groups'),
        /'com\.example\.app''s App Group container has no reported path/,
      );
    });

    it('resolves a named App Group identifier and reports available identifiers when missing', async () => {
      const groupB = makeContainerPath('coresim-group-b');
      const sim = {
        appInfo: mock.fn(async () => ({
          GroupContainers: {
            'group.com.example.a': makeFileUrl(makeContainerPath('coresim-group-a')),
            'group.com.example.b': makeFileUrl(groupB),
          },
        })),
      } as any;
      assert.equal(await getAppContainer.call(sim, udid, 'com.example.app', 'group.com.example.b'), groupB);

      await assert.rejects(
        getAppContainer.call(sim, udid, 'com.example.app', 'group.com.example.unknown'),
        /no App Group container with identifier 'group\.com\.example\.unknown' — available: group\.com\.example\.a, group\.com\.example\.b/,
      );

      sim.appInfo = mock.fn(async () => ({}));
      await assert.rejects(
        getAppContainer.call(sim, udid, 'com.example.app', 'group.com.example.unknown'),
        /it has no App Group containers at all/,
      );
    });
  });
});
