import assert from 'node:assert/strict';
import {describe, it, beforeEach, afterEach} from 'node:test';

import sinon from 'sinon';

import {Simctl} from '../../../lib/simctl.js';

const UDID = '75E34140-18E8-4D1A-9F45-AAC735DF75DF';
const BUNDLE_ID = 'com.example.PrivacyApp';

describe('privacy', function () {
  let simctl: Simctl;
  let execStub: sinon.SinonStub;

  beforeEach(function () {
    simctl = new Simctl({xcrun: {path: 'xcrun'}, udid: UDID});
    execStub = sinon.stub(simctl, 'exec' as any).resolves({stdout: '', stderr: ''});
  });
  afterEach(function () {
    execStub.restore();
  });

  const methods = [
    ['grantPermission', 'grant', 'photos'],
    ['revokePermission', 'revoke', 'location-always'],
    ['resetPermission', 'reset', 'contacts-limited'],
  ] as const;
  for (const [method, action, perm] of methods) {
    describe(`#${method}`, function () {
      it(`should run 'privacy <udid> ${action} <service> <bundleId>'`, async function () {
        await simctl[method](BUNDLE_ID, perm);
        assert.strictEqual(execStub.callCount, 1);
        assert.deepStrictEqual(execStub.firstCall.args, ['privacy', {args: [UDID, action, perm, BUNDLE_ID]}]);
      });
      it('should throw if udid is not set', async function () {
        simctl.udid = null;
        await assert.rejects(simctl[method](BUNDLE_ID, perm), new RegExp(`udid is required.*'privacy ${action}'`));
        assert.ok(execStub.notCalled);
      });
    });
  }
});
