import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {fs} from '@appium/support';
import sinon from 'sinon';

import {openUrl, scrubSafari, updateSafariSettings} from '../../lib/extensions/safari.js';
import {MOBILE_SAFARI_BUNDLE_ID, SAFARI_STARTUP_TIMEOUT_MS} from '../../lib/utils/index.js';

const UDID = 'SIM-SAFARI-UDID';

async function advanceUntilSettled(
  t: any,
  promise: Promise<unknown>,
  getNow: () => number,
  setNow: (v: number) => void,
  stepMs: number,
  maxSteps: number,
): Promise<void> {
  let settled = false;
  const tracked = promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  for (let i = 0; i < maxSteps && !settled; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (settled) {
      break;
    }
    setNow(getNow() + stepMs);
    t.mock.timers.tick(stepMs);
  }
  await tracked;
}

describe('safari extension', function () {
  let sandbox: sinon.SinonSandbox;
  let sim: any;

  beforeEach(function () {
    sandbox = sinon.createSandbox();
    sim = {
      udid: UDID,
      log: {
        debug: sandbox.stub(),
        warn: sandbox.stub(),
        info: sandbox.stub(),
      },
      isRunning: sandbox.stub().resolves(true),
      ps: sandbox.stub().resolves([]),
      terminateApp: sandbox.stub().resolves(),
      getAppContainer: sandbox.stub().resolves('/tmp/safari-container'),
      updateSettings: sandbox.stub().resolves(true),
      _native: {
        openUrl: sandbox.stub().resolves(),
      },
    };
  });

  afterEach(function () {
    sandbox.restore();
  });

  describe('openUrl', function () {
    it('throws when Simulator is not booted', async function () {
      sim.isRunning.resolves(false);

      await assert.rejects(
        openUrl.call(sim, 'https://appium.io'),
        /Tried to open 'https:\/\/appium\.io', but Simulator is not in Booted state/,
      );
      sinon.assert.notCalled(sim._native.openUrl);
    });

    it('opens the URL and resolves once MobileSafari appears in ps()', async function (t) {
      let virtualNow = 1_000;
      t.mock.timers.enable({apis: ['setTimeout']});
      t.mock.method(performance, 'now', () => virtualNow);

      sim.ps.onFirstCall().resolves([{name: 'com.apple.SpringBoard', pid: 10}]);
      sim.ps.onSecondCall().resolves([{name: MOBILE_SAFARI_BUNDLE_ID, pid: 42}]);

      const pending = openUrl.call(sim, 'https://appium.io');
      await advanceUntilSettled(
        t,
        pending,
        () => virtualNow,
        (v) => {
          virtualNow = v;
        },
        500,
        10,
      );
      await pending;

      sinon.assert.calledOnceWithExactly(sim._native.openUrl, UDID, 'https://appium.io');
      sinon.assert.callOrder(sim._native.openUrl, sim.ps);
      assert.strictEqual(sim.ps.callCount, 2);
      sinon.assert.notCalled(sim.log.warn);
    });

    it('dispatches a deep link without checking for Safari when waitForSafari is false', async function () {
      const url = 'myapp://items/42?sort=name#details';
      await openUrl.call(sim, url, {waitForSafari: false});

      sinon.assert.calledOnceWithExactly(sim._native.openUrl, UDID, url);
      sinon.assert.notCalled(sim.ps);
      sinon.assert.calledOnceWithMatch(sim.log.debug, `CoreSimulator accepted '${url}'`);
    });

    it('logs warnings and continues when ps() keeps failing until timeout', async function (t) {
      let virtualNow = 1_000;
      t.mock.timers.enable({apis: ['setTimeout']});
      t.mock.method(performance, 'now', () => virtualNow);

      sim.ps.rejects(new Error('ps unavailable'));

      const pending = openUrl.call(sim, 'https://appium.io');
      await advanceUntilSettled(
        t,
        pending,
        () => virtualNow,
        (v) => {
          virtualNow = v;
        },
        1_000,
        Math.ceil(SAFARI_STARTUP_TIMEOUT_MS / 1_000) + 5,
      );
      await pending;

      sinon.assert.calledTwice(sim.log.warn);
      assert.match(sim.log.warn.firstCall.args[0], /Original error: ps unavailable/);
      assert.strictEqual(sim.log.warn.secondCall.args[0], 'Continuing anyway');
    });

    it('throws when ps() succeeds but MobileSafari never starts before timeout', async function (t) {
      let virtualNow = 1_000;
      t.mock.timers.enable({apis: ['setTimeout']});
      t.mock.method(performance, 'now', () => virtualNow);

      sim.ps.resolves([{name: 'com.apple.SpringBoard', pid: 10}]);

      const pending = openUrl.call(sim, 'https://appium.io');
      await advanceUntilSettled(
        t,
        pending,
        () => virtualNow,
        (v) => {
          virtualNow = v;
        },
        1_000,
        Math.ceil(SAFARI_STARTUP_TIMEOUT_MS / 1_000) + 5,
      );

      await assert.rejects(
        pending,
        new RegExp(`Mobile Safari cannot open 'https://appium\\.io'.*${MOBILE_SAFARI_BUNDLE_ID}`),
      );
    });
  });

  describe('scrubSafari', function () {
    it('terminates Safari (ignoring terminate errors), removes data paths, and keeps preferences by default', async function () {
      const container = path.join(os.tmpdir(), 'appium-sim-safari');
      const libraryDir = path.resolve(container, 'Library');
      const rimrafStub = sandbox.stub(fs, 'rimraf').resolves();
      sim.terminateApp.rejects(new Error('not running'));
      sim.getAppContainer.resolves(container);

      await scrubSafari.call(sim);

      sinon.assert.calledOnceWithExactly(sim.terminateApp, MOBILE_SAFARI_BUNDLE_ID);
      sinon.assert.calledOnceWithExactly(sim.getAppContainer, MOBILE_SAFARI_BUNDLE_ID, 'data');
      assert.deepStrictEqual(
        rimrafStub.getCalls().map((c: sinon.SinonSpyCall) => c.args[0]),
        [
          path.join(libraryDir, 'Caches', '*'),
          path.join(libraryDir, 'Image Cache', '*'),
          path.join(libraryDir, 'WebKit', MOBILE_SAFARI_BUNDLE_ID, '*'),
          path.join(libraryDir, 'WebKit', 'GeolocationSites.plist'),
          path.join(libraryDir, 'WebKit', 'LocalStorage', '*.*'),
          path.join(libraryDir, 'Safari', '*'),
          path.join(libraryDir, 'Cookies', '*.binarycookies'),
          path.join(libraryDir, '..', 'tmp', MOBILE_SAFARI_BUNDLE_ID, '*'),
        ],
      );
    });

    it('also removes preference plists when keepPrefs is false', async function () {
      const container = path.join(os.tmpdir(), 'appium-sim-safari');
      const libraryDir = path.resolve(container, 'Library');
      const rimrafStub = sandbox.stub(fs, 'rimraf').resolves();
      sim.getAppContainer.resolves(container);

      await scrubSafari.call(sim, false);

      const deletedPaths = rimrafStub.getCalls().map((c: sinon.SinonSpyCall) => c.args[0]);
      assert.strictEqual(deletedPaths.length, 9);
      assert.ok(deletedPaths.includes(path.join(libraryDir, 'Preferences', '*.plist')));
    });
  });

  describe('updateSafariSettings', function () {
    it('returns false immediately when updates object is empty', async function () {
      const updated = await updateSafariSettings.call(sim, {});

      assert.strictEqual(updated, false);
      sinon.assert.notCalled(sim.getAppContainer);
      sinon.assert.notCalled(sim.updateSettings);
    });

    it('resolves the Mobile Safari plist path and forwards updates to updateSettings', async function () {
      const containerRoot = path.join(os.tmpdir(), 'safari-data');
      sim.getAppContainer.resolves(containerRoot);
      sim.updateSettings.resolves(true);

      const updates = {WarnAboutFraudulentWebsites: false};
      const updated = await updateSafariSettings.call(sim, updates);

      assert.strictEqual(updated, true);
      sinon.assert.calledOnceWithExactly(sim.getAppContainer, MOBILE_SAFARI_BUNDLE_ID, 'data');
      sinon.assert.calledOnceWithExactly(
        sim.updateSettings,
        path.join(containerRoot, 'Library', 'Preferences', 'com.apple.mobilesafari.plist'),
        updates,
      );
    });
  });
});
