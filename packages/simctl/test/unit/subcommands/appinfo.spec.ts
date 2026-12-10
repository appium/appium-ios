import assert from 'node:assert/strict';
import {describe, it, beforeEach, afterEach} from 'node:test';

import sinon from 'sinon';

import {Simctl} from '../../../lib/simctl.js';

const UDID = '75E34140-18E8-4D1A-9F45-AAC735DF75DF';
const BUNDLE_ID = 'com.example.InfoApp';
const CONTAINERS = `/Users/tester/Library/Developer/CoreSimulator/Devices/${UDID}/data/Containers`;
const APP_PATH = `${CONTAINERS}/Bundle/Application/0C8B5E3F-6B1D-4C2A-9E7F-1A2B3C4D5E6F/InfoApp.app`;

describe('appinfo', function () {
  let simctl: Simctl;
  let execStub: sinon.SinonStub;

  beforeEach(function () {
    simctl = new Simctl({xcrun: {path: 'xcrun'}, udid: UDID});
    execStub = sinon.stub(simctl, 'exec' as any).resolves({stdout: '', stderr: ''});
  });
  afterEach(function () {
    execStub.restore();
  });

  describe('#appInfo', function () {
    it("should run 'appinfo <udid> <bundleId>' and parse JSON output when simctl returns JSON", async function () {
      const info = {
        ApplicationType: 'User',
        Bundle: `file://${APP_PATH}/`,
        CFBundleDisplayName: 'Info App',
        CFBundleExecutable: 'InfoApp',
        CFBundleIdentifier: BUNDLE_ID,
        CFBundleName: 'InfoApp',
        CFBundleVersion: '42',
        DataContainer: `file://${CONTAINERS}/Data/Application/7D2E9A41-3F5B-4E8C-B1A6-2C9D0E4F7A83/`,
        GroupContainers: {
          'group.com.example.shared': `file://${CONTAINERS}/Shared/AppGroup/E5F1C3B7-8A2D-4F6E-9B0C-5D7A1E3F2B94/`,
        },
        Path: APP_PATH,
      };
      execStub.resolves({stdout: JSON.stringify(info, null, 2), stderr: ''});
      assert.deepStrictEqual(await simctl.appInfo(BUNDLE_ID), info);
      assert.strictEqual(execStub.callCount, 1);
      assert.deepStrictEqual(execStub.firstCall.args, ['appinfo', {args: [UDID, BUNDLE_ID]}]);
    });
    for (const [title, stdout] of [
      ['an object without ApplicationType', JSON.stringify({CFBundleIdentifier: BUNDLE_ID})],
      ['null', 'null'],
    ] as const) {
      it(`should report a missing app if the output is ${title}`, async function () {
        execStub.resolves({stdout, stderr: ''});
        await assert.rejects(simctl.appInfo(BUNDLE_ID), /not found/);
      });
    }
    it('should throw if udid is not set', async function () {
      simctl.udid = null;
      await assert.rejects(simctl.appInfo(BUNDLE_ID), /udid is required/);
      assert.ok(execStub.notCalled);
    });
  });
});
