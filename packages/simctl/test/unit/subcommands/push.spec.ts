import assert from 'node:assert/strict';
import fs from 'node:fs';
import {describe, it, beforeEach, afterEach} from 'node:test';

import sinon from 'sinon';

import {Simctl} from '../../../lib/simctl.js';

const UDID = '75E34140-18E8-4D1A-9F45-AAC735DF75DF';
const PAYLOAD = {
  'Simulator Target Bundle': 'com.apple.Preferences',
  aps: {
    alert: 'This is a simulated notification!',
    badge: 3,
    sound: 'default',
  },
};

describe('push', function () {
  let simctl: Simctl;
  let execStub: sinon.SinonStub;

  beforeEach(function () {
    simctl = new Simctl({xcrun: {path: 'xcrun'}, udid: UDID});
    execStub = sinon.stub(simctl, 'exec' as any).resolves({stdout: '', stderr: ''});
  });
  afterEach(function () {
    execStub.restore();
  });

  describe('#pushNotification', function () {
    it("should run 'push <udid> <file>' with the payload written to a temporary JSON file", async function () {
      let payloadPath: string | undefined;
      let payloadContent: string | undefined;
      execStub.callsFake(async (_subcommand: string, opts: {args: string[]}) => {
        payloadPath = opts.args[1];
        payloadContent = fs.readFileSync(payloadPath, 'utf8');
        return {stdout: '', stderr: ''};
      });

      await simctl.pushNotification(PAYLOAD);

      assert.strictEqual(execStub.callCount, 1);
      assert.deepStrictEqual(execStub.firstCall.args, ['push', {args: [UDID, payloadPath]}]);
      assert.deepStrictEqual(JSON.parse(payloadContent!), PAYLOAD);
      assert.strictEqual(fs.existsSync(payloadPath!), false);
    });
    it('should remove the temporary file if simctl fails', async function () {
      let payloadPath: string | undefined;
      execStub.callsFake(async (_subcommand: string, opts: {args: string[]}) => {
        payloadPath = opts.args[1];
        throw new Error('Invalid push payload');
      });
      await assert.rejects(simctl.pushNotification(PAYLOAD), /Invalid push payload/);
      assert.ok(payloadPath);
      assert.strictEqual(fs.existsSync(payloadPath), false);
    });
    it('should throw if udid is not set', async function () {
      simctl.udid = null;
      await assert.rejects(simctl.pushNotification(PAYLOAD), /udid is required/);
      assert.ok(execStub.notCalled);
    });
  });
});
