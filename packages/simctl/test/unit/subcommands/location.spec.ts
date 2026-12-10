import assert from 'node:assert/strict';
import {describe, it, beforeEach, afterEach} from 'node:test';

import sinon from 'sinon';

import {Simctl} from '../../../lib/simctl.js';

const UDID = '75E34140-18E8-4D1A-9F45-AAC735DF75DF';

describe('location', function () {
  let simctl: Simctl;
  let execStub: sinon.SinonStub;

  beforeEach(function () {
    simctl = new Simctl({xcrun: {path: 'xcrun'}, udid: UDID});
    execStub = sinon.stub(simctl, 'exec' as any).resolves({stdout: '', stderr: ''});
  });
  afterEach(function () {
    execStub.restore();
  });

  describe('#setLocation', function () {
    it("should run 'location <udid> set <lat>,<lon>' with seven decimal places", async function () {
      await simctl.setLocation(37.5665, 126.978);
      assert.strictEqual(execStub.callCount, 1);
      assert.deepStrictEqual(execStub.firstCall.args, ['location', {args: [UDID, 'set', '37.5665000,126.9780000']}]);
    });
    it('should accept numeric strings and round extra precision', async function () {
      await simctl.setLocation('-33.868819923', '151.2092955');
      assert.deepStrictEqual(execStub.firstCall.args[1].args, [UDID, 'set', '-33.8688199,151.2092955']);
    });
    it('should name the invalid argument in the error', async function () {
      await assert.rejects(simctl.setLocation('north', 10), /latitude/);
      await assert.rejects(simctl.setLocation(10, ''), /longitude/);
      assert.ok(execStub.notCalled);
    });
    it('should reject non-finite coordinates', async function () {
      await assert.rejects(() => simctl.setLocation(Infinity, 0), TypeError);
      await assert.rejects(() => simctl.setLocation(0, 'Infinity'), TypeError);
    });
    it('should throw if udid is not set', async function () {
      simctl.udid = null;
      await assert.rejects(simctl.setLocation(37.5665, 126.978), /udid is required/);
      assert.ok(execStub.notCalled);
    });
  });

  describe('#clearLocation', function () {
    it("should run 'location <udid> clear'", async function () {
      await simctl.clearLocation();
      assert.strictEqual(execStub.callCount, 1);
      assert.deepStrictEqual(execStub.firstCall.args, ['location', {args: [UDID, 'clear']}]);
    });
    it('should throw if udid is not set', async function () {
      simctl.udid = null;
      await assert.rejects(simctl.clearLocation(), /udid is required/);
      assert.ok(execStub.notCalled);
    });
  });
});
