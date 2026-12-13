import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {describe, it, beforeEach, afterEach, after, before} from 'node:test';

import {retryInterval} from 'asyncbox';

import {Simctl} from '../../lib/simctl.js';

const BOOT_TIMEOUT_MS = 200000;
// On CI one simulator is booted by the simulator-startup action and shared by all the tests
const SHARED_SIMULATOR_UDID = process.env.SIMULATOR_UDID || undefined;

describe('simctl', function () {
  const DEVICE_NAME = process.env.MOBILE_DEVICE_NAME || 'iPhone 17';
  let randName: string;
  let validSdks: string[] = [];
  let sdk: string;
  let simctl: Simctl;

  async function logSharedState(label: string) {
    if (!SHARED_SIMULATOR_UDID) {
      return;
    }
    const all = Object.values(await new Simctl().getDevices()).flat();
    const state = all.find((d) => d.udid === SHARED_SIMULATOR_UDID)?.state;
    console.log(`[shared simulator] ${label}: ${state}`); // eslint-disable-line no-console
  }

  before(async function () {
    simctl = new Simctl();
    await logSharedState('at start');
    const devices = await simctl.getDevices();
    console.log(`Found devices: ${JSON.stringify(devices, null, 2)}`); // eslint-disable-line no-console
    validSdks = Object.keys(devices)
      .filter((key) => devices[key].length > 0)
      .sort((a, b) => a.localeCompare(b));
    if (!validSdks.length) {
      throw new Error('No valid SDKs');
    }
    console.log(`Found valid SDKs: ${validSdks.join(', ')}`); // eslint-disable-line no-console
    sdk = `${process.env.MOBILE_OS_VERSION || validSdks.at(-1)}`;

    // need to find a random name that does not already exist
    // give it 5 tries
    for (let i = 0; i < 5; i++) {
      const randNum = parseInt((Math.random() * 100).toString(), 10);
      randName = `device${randNum}`;

      let nameFound = false;
      for (const list of Object.values(devices)) {
        if (list.map((item) => item.name).includes(randName)) {
          // need to find another random name
          nameFound = true;
          break;
        }
      }
      if (!nameFound) break; // eslint-disable-line curly
    }
  });

  after(async function () {
    await logSharedState('at end');
  });

  it('should retrieve a device with compatible properties', async function () {
    const devices = await simctl.getDevices();
    const sdkDevices = devices[sdk];
    const firstDevice = sdkDevices[0];
    const expectedList = ['name', 'sdk', 'state', 'udid'];
    assert.ok(expectedList.some((key) => key in firstDevice));
  });

  describe('on running Simulator', {timeout: 600000}, function () {
    afterEach(async function (t) {
      await logSharedState(`after '${t.name}'`);
    });
    before(async function () {
      if (SHARED_SIMULATOR_UDID) {
        simctl.udid = SHARED_SIMULATOR_UDID;
        return;
      }
      simctl.udid = await simctl.createDevice('runningSimTest', DEVICE_NAME, sdk);

      await simctl.bootDevice();
      await simctl.startBootMonitor({timeout: BOOT_TIMEOUT_MS});
    });
    after(async function () {
      // the shared simulator must stay booted for the other tests
      if (simctl.udid && !SHARED_SIMULATOR_UDID) {
        try {
          await simctl.shutdownDevice();
        } catch {}
        await simctl.deleteDevice();
      }
      simctl.udid = null;
    });

    describe('startBootMonitor', function () {
      it('should be fulfilled if the simulator is already booted', async function () {
        await assert.doesNotReject(simctl.startBootMonitor());
      });
      it('should fail to monitor booting of non-existing simulator', async function () {
        const udid = simctl.udid;
        try {
          simctl.udid = 'blabla';
          await assert.rejects(simctl.startBootMonitor({timeout: 1000}));
        } finally {
          simctl.udid = udid;
        }
      });
    });

    describe('pasteboard', function () {
      it('should set and get the content of the pasteboard', async function () {
        const pbContent = 'blablabla';
        const encoding = 'ascii';

        await retryInterval(10, 1000, async () => {
          await simctl.setPasteboard(pbContent, encoding);
          assert.strictEqual(await simctl.getPasteboard(encoding), pbContent);
        });
      });
    });

    describe('add media', function () {
      const BASE64_PNG =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      let picturePath: string | undefined;
      before(async function () {
        picturePath = path.join(os.tmpdir(), `${randomUUID()}.png`);
        await fs.writeFile(picturePath, Buffer.from(BASE64_PNG, 'base64').toString('binary'), 'binary');
      });
      after(async function () {
        if (picturePath) {
          await fs.rm(picturePath, {recursive: true, force: true});
        }
      });
      // takes minutes on the slimmed simulator shared on CI
      const skip = SHARED_SIMULATOR_UDID ? 'too slow on the simulator shared on CI' : false;
      it('should add media files', {skip}, async function () {
        assert.strictEqual((await simctl.addMedia(picturePath!)).code, 0);
      });
    });

    describe('appInfo', function () {
      it('should extract applications information', async function () {
        const appInfo = await simctl.appInfo('com.apple.springboard');
        // SpringBoard is reported as 'Hidden' on older runtimes and 'System' on newer ones
        assert.ok(['Hidden', 'System'].includes(appInfo.ApplicationType));
      });
      it('should throw an error if the app is not installed', async function () {
        await assert.rejects(simctl.appInfo('com.apple.notinstalled'));
      });
    });

    describe('getEnv', function () {
      it('should get env variable value', async function () {
        const udid = await simctl.getEnv('SIMULATOR_UDID');
        assert.ok(udid!.length > 0);
      });
      it('should return null if no var is found', async function () {
        const udid = await simctl.getEnv('SIMULATOR_UDD');
        assert.strictEqual(udid, null);
      });
    });

    describe('getDeviceTypes', function () {
      it('should get device types', async function () {
        const deviceTypes = await simctl.getDeviceTypes();
        assert.ok(deviceTypes.length);
        assert.ok(deviceTypes.length > 0);
        // at least one type, no matter the version of Xcode, should be an iPhone
        assert.ok(deviceTypes.filter((el) => el.includes('iPhone')).length > 1);
      });
    });

    describe('list', function () {
      it('should get everything from xcrun simctl list', async function () {
        const fullList = await simctl.list();
        assert.ok('devicetypes' in fullList);
        assert.ok('runtimes' in fullList);
        assert.ok('devices' in fullList);
        assert.ok('pairs' in fullList);
        assert.ok(fullList.devicetypes.length > 1);
        // at least one type, no matter the version of Xcode, should be an iPhone
        assert.ok(
          fullList.devicetypes.filter((el: {identifier: string}) => el.identifier.includes('iPhone')).length > 0,
        );
        // at least one runtime should be iOS
        assert.ok(fullList.runtimes.filter((el: {identifier: string}) => el.identifier.includes('iOS')).length > 0);
      });
    });

    describe('getScreenshot', function () {
      it('should get a base64 string', async function () {
        const image = await simctl.getScreenshot();

        assert.strictEqual(Buffer.from(image, 'base64').toString('base64'), image);
      });
    });

    describe('pushNotification', function () {
      it('should not throw an error when sending a push notification', async function () {
        const payload = {
          'Simulator Target Bundle': 'com.apple.Preferences',
          aps: {
            alert: 'This is a simulated notification!',
            badge: 3,
            sound: 'default',
          },
        };

        await assert.doesNotReject(simctl.pushNotification(payload));
      });
    });

    describe('ui', function () {
      it('should set and get the appearance', async function () {
        const initial = await simctl.getAppearance();
        try {
          await simctl.setAppearance('dark');
          assert.strictEqual(await simctl.getAppearance(), 'dark');
          await simctl.setAppearance('light');
          assert.strictEqual(await simctl.getAppearance(), 'light');
        } finally {
          await simctl.setAppearance(initial);
        }
      });
      it('should set and get increase contrast', async function () {
        const initial = await simctl.getIncreaseContrast();
        try {
          await simctl.setIncreaseContrast('enabled');
          assert.strictEqual(await simctl.getIncreaseContrast(), 'enabled');
          await simctl.setIncreaseContrast('disabled');
          assert.strictEqual(await simctl.getIncreaseContrast(), 'disabled');
        } finally {
          await simctl.setIncreaseContrast(initial);
        }
      });
      it('should set and get the content size', async function () {
        const initial = await simctl.getContentSize();
        try {
          await simctl.setContentSize('extra-large');
          assert.strictEqual(await simctl.getContentSize(), 'extra-large');
          await simctl.setContentSize('large');
          assert.strictEqual(await simctl.getContentSize(), 'large');
        } finally {
          await simctl.setContentSize(initial);
        }
      });
    });

    describe('privacy', function () {
      const BUNDLE_ID = 'com.apple.mobilesafari';
      it('should grant, revoke and reset a permission', async function () {
        await assert.doesNotReject(simctl.grantPermission(BUNDLE_ID, 'photos'));
        await assert.doesNotReject(simctl.revokePermission(BUNDLE_ID, 'photos'));
        await assert.doesNotReject(simctl.resetPermission(BUNDLE_ID, 'photos'));
      });
      it('should reject an unknown permission', async function () {
        await assert.rejects(simctl.grantPermission(BUNDLE_ID, 'not-a-service'));
      });
    });

    describe('location', function () {
      it('should set and clear the location', async function () {
        await assert.doesNotReject(simctl.setLocation(48.1351, 11.582));
        await assert.doesNotReject(simctl.clearLocation());
      });
    });

    describe('keychain', function () {
      let certPem: string;
      before(async function () {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'simctl-cert-'));
        try {
          const certPath = path.join(dir, 'cert.pem');
          execFileSync(
            'openssl',
            [
              'req',
              '-x509',
              '-newkey',
              'rsa:2048',
              '-nodes',
              '-keyout',
              path.join(dir, 'key.pem'),
              '-out',
              certPath,
            ].concat(['-subj', '/CN=simctl-e2e', '-days', '1']),
            {stdio: 'ignore'},
          );
          certPem = await fs.readFile(certPath, 'utf8');
        } finally {
          await fs.rm(dir, {recursive: true, force: true});
        }
      });
      after(async function () {
        await simctl.resetKeychain();
      });

      it('should add a root certificate', async function () {
        await assert.doesNotReject(simctl.addRootCertificate(certPem, {raw: true}));
      });
      it('should add a certificate', async function () {
        await assert.doesNotReject(simctl.addCertificate(certPem, {raw: true}));
      });
      it('should reset the keychain', async function () {
        await assert.doesNotReject(simctl.resetKeychain());
      });
    });

    describe('spawn', function () {
      // paths without a leading slash are resolved against the simulator runtime root
      it('should run a process inside the simulator', async function () {
        const {stdout} = await simctl.spawnProcess(['bin/df', '-k']);
        assert.match(stdout, /^Filesystem/);
      });
      it('should start a process and wait for it', async function () {
        const proc = await simctl.spawnSubProcess(['bin/df', '-k']);
        await proc.start(0);
        await proc.join();
        assert.ok(!proc.isRunning);
      });
    });

    describe('getAppContainer', function () {
      it('should return the container of a system app', async function () {
        const container = await simctl.getAppContainer('com.apple.mobilesafari');
        assert.ok(container.endsWith('.app'), container);
      });
    });
  });

  // Run last: creating/erasing/deleting devices while the shared simulator is booted may take it down on iOS 27 CI
  describe('createDevice', function () {
    after(async function () {
      if (simctl.udid) {
        await simctl.deleteDevice();
        simctl.udid = null;
      }
    });

    it('should create a device', async function () {
      simctl.udid = await simctl.createDevice(randName, DEVICE_NAME, sdk);
      assert.strictEqual(typeof simctl.udid, 'string');
      assert.strictEqual(simctl.udid.length, 36);
    });

    it('should create a device and be able to see it in devices list right away', async function () {
      const devicesBefore = await simctl.getDevices();
      const numSimsBefore = devicesBefore[sdk].length;
      simctl.udid = await simctl.createDevice('node-simctl test', DEVICE_NAME, sdk);
      const devicesAfter = await simctl.getDevices();
      const numSimsAfter = devicesAfter[sdk].length;
      assert.strictEqual(numSimsAfter, numSimsBefore + 1);
    });
  });

  describe('device manipulation', function () {
    let simctl: Simctl;
    const name = 'node-simctl test';
    beforeEach(async function () {
      simctl = new Simctl();
      simctl.udid = await simctl.createDevice('node-simctl test', DEVICE_NAME, sdk);
    });
    afterEach(async function () {
      if (simctl.udid) {
        await simctl.deleteDevice();
        simctl.udid = null;
      }
    });
    it('should get devices', async function () {
      const sdkDevices = await simctl.getDevices(sdk);
      assert.ok(sdkDevices.map((item) => item.name).includes(name));
    });

    it('should erase devices', async function () {
      await simctl.eraseDevice(16000);
    });

    it('should delete devices', async function () {
      await simctl.deleteDevice();
      const sdkDevices = await simctl.getDevices(sdk);
      assert.ok(!sdkDevices.map((item) => item.udid).includes(simctl.udid!));

      // so we do not delete again
      simctl.udid = null;
    });

    it('should not fail to shutdown a shutdown simulator', async function () {
      await assert.doesNotReject(simctl.shutdownDevice());
    });
  });

  it('should return a nice error for invalid usage', async function () {
    let err: Error | null = null;
    try {
      await simctl.createDevice('foo', 'bar', 'baz');
    } catch (e) {
      err = e as Error;
    }
    assert.ok(err);
    assert.ok(err.message.includes(`Unable to parse version 'baz'`));
  });
});
