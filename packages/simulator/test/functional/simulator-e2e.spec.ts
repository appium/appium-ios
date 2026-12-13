import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {describe, it, before, after} from 'node:test';

import {retryInterval, waitForCondition} from 'asyncbox';

import {getSimulator} from '../../lib/simulator.js';
import type {Simulator} from '../../lib/types.js';
import {killAllSimulators, MOBILE_SAFARI_BUNDLE_ID} from '../../lib/utils/index.js';
import {getUIKitCatalogPath, UICATALOG_BUNDLE_ID} from '../setup.js';
import {ciScale, LIFECYCLE_SKIP, LONG_TIMEOUT, SHARED_SIMULATOR_UDID} from './helpers.js';
import {createTestDevice, deleteTestDevice} from './native-test-helpers.js';

const OS_VERSION = process.env.MOBILE_OS_VERSION || '26.0';
const DEVICE_NAME = process.env.MOBILE_DEVICE_NAME || 'iPhone 17';

/**
 * Every test in the main describe block below runs against ONE device, created and booted once
 * in `before()` and torn down once in `after()` — mirroring @appium/coresim's own integration
 * suite (test/integration/coresim-integration.spec.ts), which shares a single boot cycle per
 * runtime instead of paying create+boot+delete costs per test/describe block. Tests are ordered
 * roughly by increasing "destructiveness" to shared state, and only genuinely incompatible
 * scenarios (a second device, a custom device set, killing every simulator) get their own
 * dedicated device below.
 *
 * On CI the device is the one booted by the simulator-startup action (SIMULATOR_UDID): it is never
 * created, shut down, erased or killed here, and the tests that would do that are skipped.
 */
describe(`Simulator ${DEVICE_NAME} / iOS ${OS_VERSION} (shared instance)`, function () {
  let udid: string;
  let sim: Simulator;
  let customApp: string;

  before(async function () {
    customApp = await getUIKitCatalogPath();
    if (SHARED_SIMULATOR_UDID) {
      udid = SHARED_SIMULATOR_UDID;
    } else {
      await killAllSimulators();
      udid = await createTestDevice('appium-ios-simulator-test', DEVICE_NAME, OS_VERSION);
    }
    sim = await getSimulator(udid);
  });

  after(async function () {
    if (!SHARED_SIMULATOR_UDID) {
      await killAllSimulators();
      await deleteTestDevice(udid);
    }
  });

  it('is fresh and shut down before ever being run', {skip: LIFECYCLE_SKIP}, async function () {
    assert.strictEqual(await sim.isFresh(), true);
    assert.strictEqual(await sim.isShutdown(), true);
    assert.strictEqual(await sim.isRunning(), false);
  });

  it('boots with the UI client and reports as running and no longer fresh', async function () {
    if (!SHARED_SIMULATOR_UDID) {
      await sim.run({startupTimeout: LONG_TIMEOUT});
    }
    assert.strictEqual(await sim.isRunning(), true);
    assert.strictEqual(await sim.isFresh(), false);
    assert.strictEqual((await sim.stat()).state, 'Booted');
    assert.ok((await sim.getPlatformVersion()).length > 0);
  });

  it('re-wraps the same udid via getSimulator and reflects the already-booted state', async function () {
    const rewrapped = await getSimulator(udid);
    assert.strictEqual((await rewrapped.stat()).state, 'Booted');
    assert.strictEqual(await rewrapped.isRunning(), true);
  });

  describe('UI client', function () {
    it('reports the UI client as running with a real PID', async function () {
      assert.strictEqual(await sim.isUIClientRunning(), true);
      const pid = await sim.getUIClientPid();
      assert.strictEqual(typeof pid, 'string');
      assert.notStrictEqual(pid, '');
    });
  });

  describe('apps', function () {
    it('installs, inspects, and finds the app by bundle name', async function () {
      await sim.installApp(customApp);
      assert.strictEqual(await sim.isAppInstalled(UICATALOG_BUNDLE_ID), true);

      const info = await sim.appInfo(UICATALOG_BUNDLE_ID);
      assert.strictEqual(info.CFBundleIdentifier, UICATALOG_BUNDLE_ID);

      const appContainer = await sim.getAppContainer(UICATALOG_BUNDLE_ID);
      assert.strictEqual(appContainer, info.Path);

      assert.deepStrictEqual(await sim.getUserInstalledBundleIdsByBundleName('UIKitCatalog'), [UICATALOG_BUNDLE_ID]);
    });

    it('launches, lists, and scrubs the app, which stops it', async function () {
      await retryInterval(5, 1000, async () => {
        await sim.launchApp(UICATALOG_BUNDLE_ID, {wait: true});
      });
      assert.strictEqual(await sim.isAppRunning(UICATALOG_BUNDLE_ID), true);
      assert.ok((await sim.ps()).some(({name}) => name === UICATALOG_BUNDLE_ID));

      await sim.scrubApp(UICATALOG_BUNDLE_ID);
      await waitForCondition(async () => !(await sim.isAppRunning(UICATALOG_BUNDLE_ID)), {
        waitMs: ciScale(10000),
        intervalMs: 300,
      });
    });

    it('removes the app, which is then no longer installed or launchable', async function () {
      await sim.removeApp(UICATALOG_BUNDLE_ID);
      assert.strictEqual(await sim.isAppInstalled(UICATALOG_BUNDLE_ID), false);
      await assert.rejects(sim.launchApp(UICATALOG_BUNDLE_ID, {wait: true}));
    });
  });

  // Everything @appium/coresim implements itself (permissions, biometrics, screenshots, video and
  // JPEG streams, orientation, push, spawn, ...) is covered by its integration suite. Only what
  // this package adds on top of it is checked on a real device here.
  describe('permissions', function () {
    it('grants, revokes, and resets location via the xcrun simctl privacy carve-out', async function () {
      // location has no state-reading equivalent (see permissions.ts), so this only exercises
      // that each action completes without throwing.
      const bundleId = 'com.appium.ios-simulator.doesnotexist';
      await assert.doesNotReject(sim.setPermission(bundleId, 'location', 'yes'));
      await assert.doesNotReject(sim.setPermission(bundleId, 'location', 'no'));
      await assert.doesNotReject(sim.setPermission(bundleId, 'location', 'unset'));
    });
  });

  describe('keychain', function () {
    it('backs up, restores, and clears the keychain', async function () {
      const backedUp = await sim.backupKeychains();
      assert.strictEqual(typeof backedUp, 'boolean');
      if (backedUp) {
        assert.strictEqual(await sim.restoreKeychains(['*.db*']), true);
      }
      await assert.doesNotReject(sim.clearKeychains());
    });
  });

  describe('Safari', function () {
    it('opens a URL and reports Safari as running', async function () {
      await sim.openUrl('https://apple.com');
      assert.strictEqual(await sim.isAppRunning(MOBILE_SAFARI_BUNDLE_ID), true);
    });

    it('sets arbitrary Safari preferences and scrubs Safari', async function () {
      assert.strictEqual(await sim.updateSafariSettings({ShowTabBar: 1, DidImportBuiltinBookmarks: 1}), true);

      await sim.scrubSafari();
      assert.strictEqual(await sim.isAppRunning(MOBILE_SAFARI_BUNDLE_ID), false);
    });
  });

  describe('settings', function () {
    it('updates preferences domains and the reduce motion, reduce transparency and AutoFill switches', async function () {
      assert.strictEqual(await sim.updateSettings('com.apple.Accessibility', {ReduceMotionEnabled: 0}), true);
      assert.strictEqual(await sim.setReduceMotion(true), true);
      assert.strictEqual(await sim.setReduceMotion(false), true);
      assert.strictEqual(await sim.setReduceTransparency(true), true);
      assert.strictEqual(await sim.setReduceTransparency(false), true);
      assert.strictEqual(await sim.setAutoFillPasswords(true), true);
      assert.strictEqual(await sim.setAutoFillPasswords(false), true);
    });

    it('disables the keyboard introduction and configures locale, keyboard, and language', async function () {
      assert.strictEqual(await sim.disableKeyboardIntroduction(), true);
      assert.strictEqual(
        await sim.configureLocalization({
          locale: {name: 'en_US', calendar: 'gregorian'},
          keyboard: {name: 'en_US', layout: 'QWERTY'},
        }),
        true,
      );
      assert.strictEqual(
        await sim.configureLocalization({
          language: {name: 'en', skipSyncUiDialogTranslation: true},
        }),
        true,
      );
    });
  });

  describe('UI client (terminal)', {skip: LIFECYCLE_SKIP}, function () {
    it('kills the UI client', async function () {
      assert.strictEqual(await sim.killUIClient(), true);
      // Confirms the kill signal was sent, not that the GUI app has fully torn down yet.
      await waitForCondition(async () => !(await sim.isUIClientRunning()), {
        waitMs: ciScale(30000),
        intervalMs: 500,
        error: 'expected the UI client to eventually stop running',
      });
    });
  });

  describe('lifecycle (terminal)', {skip: LIFECYCLE_SKIP}, function () {
    it('shuts down, erases, and becomes fresh again', async function () {
      await sim.shutdown({timeout: LONG_TIMEOUT});
      assert.strictEqual(await sim.isShutdown(), true);

      await sim.clean();
      assert.strictEqual(await sim.isFresh(), true);
    });
  });
});

/**
 * Own device, booted headless: the device pasteboard never reflects a write while a UI client is
 * attached (confirmed with the plain `xcrun simctl pbcopy`/`pbpaste` CLI too — a platform limit).
 */
describe('pasteboard', {skip: LIFECYCLE_SKIP}, function () {
  let udid: string;
  let sim: Simulator;

  before(async function () {
    udid = await createTestDevice('appium-ios-simulator-pasteboard-test', DEVICE_NAME, OS_VERSION);
    sim = await getSimulator(udid);
    await sim.boot();
    await sim.waitForBoot(LONG_TIMEOUT);
  });

  after(async function () {
    await sim.shutdown({timeout: LONG_TIMEOUT});
    await deleteTestDevice(udid);
  });

  it('sets and gets the device pasteboard', async function () {
    const expected = `appium-ios-simulator-test-${Date.now()}`;
    await sim.setPasteboard(expected);
    let actual = '';
    await waitForCondition(
      async () => {
        actual = await sim.getPasteboard();
        return actual === expected;
      },
      {waitMs: ciScale(10000), intervalMs: 500, error: `expected the pasteboard to eventually read '${expected}'`},
    );
    assert.strictEqual(actual, expected);
  });
});

/**
 * `devicesSetPath` needs its own device set entirely, so it can't share the suite above's device.
 */
describe('devicesSetPath', function () {
  let customSetPath: string;
  let udid: string;

  before(async function () {
    customSetPath = await fs.mkdtemp(path.join(os.tmpdir(), 'appium-ios-simulator-test-deviceset-'));
    udid = await createTestDevice('appium-ios-simulator-deviceset-test', DEVICE_NAME, OS_VERSION, customSetPath);
  });

  after(async function () {
    await deleteTestDevice(udid, customSetPath);
    await fs.rm(customSetPath, {recursive: true, force: true});
  });

  it('is invisible to the default device set', async function () {
    await assert.rejects(getSimulator(udid), /No sim found/);
  });

  it('is found once devicesSetPath points at its device set, and stat() confirms the same device', async function () {
    const sim = await getSimulator(udid, {devicesSetPath: customSetPath});
    assert.strictEqual(sim.devicesSetPath, customSetPath);
    assert.strictEqual((await sim.stat()).udid, udid);
  });
});

/**
 * Genuinely needs two devices booted simultaneously — can't share the main suite's single device.
 */
describe('multiple simulator instances', {skip: LIFECYCLE_SKIP}, function () {
  const DEVICES_COUNT = 2;
  let udids: string[] = [];
  let sims: Simulator[] = [];

  before(async function () {
    await killAllSimulators();
    for (let i = 0; i < DEVICES_COUNT; i++) {
      const udid = await createTestDevice(`appium-ios-simulator-multi-test-${i}`, DEVICE_NAME, OS_VERSION);
      udids.push(udid);
      sims.push(await getSimulator(udid));
    }
  });

  after(async function () {
    await killAllSimulators();
    await Promise.all(udids.map((udid) => deleteTestDevice(udid)));
    udids = [];
    sims = [];
  });

  it('boots and shuts down multiple simulators independently', async function () {
    await Promise.all(sims.map((sim) => sim.run({startupTimeout: LONG_TIMEOUT})));
    await retryInterval(30, 1000, async function () {
      for (const sim of sims) {
        assert.strictEqual(await sim.isRunning(), true);
      }
    });

    await Promise.all(sims.map((sim) => sim.shutdown({timeout: LONG_TIMEOUT})));
    for (const sim of sims) {
      assert.strictEqual(await sim.isRunning(), false);
    }
  });
});
