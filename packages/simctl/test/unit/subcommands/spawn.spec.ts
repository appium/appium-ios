import assert from 'node:assert/strict';
import {describe, it, beforeEach, afterEach} from 'node:test';

import sinon from 'sinon';

import {Simctl} from '../../../lib/simctl.js';

const UDID = '75E34140-18E8-4D1A-9F45-AAC735DF75DF';

describe('spawn', function () {
  let simctl: Simctl;
  let execStub: sinon.SinonStub;

  beforeEach(function () {
    simctl = new Simctl({xcrun: {path: 'xcrun'}, udid: UDID});
    execStub = sinon.stub(simctl, 'exec' as any).resolves({stdout: '', stderr: ''});
  });
  afterEach(function () {
    execStub.restore();
  });

  describe('#spawnProcess', function () {
    it('should run a single string command and return the exec result', async function () {
      const result = {stdout: 'Darwin\n', stderr: '', code: 0};
      execStub.resolves(result);
      assert.strictEqual(await simctl.spawnProcess('uname'), result);
      assert.strictEqual(execStub.callCount, 1);
      assert.deepStrictEqual(execStub.firstCall.args, ['spawn', {args: [UDID, 'uname'], env: {}}]);
    });
    it('should pass array arguments and env through', async function () {
      await simctl.spawnProcess(['launchctl', 'print', 'system'], {LANG: 'de_DE.UTF-8'});
      assert.deepStrictEqual(execStub.firstCall.args, [
        'spawn',
        {args: [UDID, 'launchctl', 'print', 'system'], env: {LANG: 'de_DE.UTF-8'}},
      ]);
    });
    for (const [title, args] of [
      ['empty string', ''],
      ['empty array', []],
    ] as const) {
      it(`should reject ${title} arguments`, async function () {
        await assert.rejects(simctl.spawnProcess(args as string | string[]), /arguments are required/);
        assert.ok(execStub.notCalled);
      });
    }
    it('should throw if udid is not set', async function () {
      simctl.udid = null;
      await assert.rejects(simctl.spawnProcess('uname'), /udid is required/);
      assert.ok(execStub.notCalled);
    });
  });

  describe('#spawnSubProcess', function () {
    it('should prepare an asynchronous process and return it', async function () {
      const subProcess = {isRunning: false};
      execStub.resolves(subProcess);
      assert.strictEqual(await simctl.spawnSubProcess('log'), subProcess as any);
      assert.strictEqual(execStub.callCount, 1);
      assert.deepStrictEqual(execStub.firstCall.args, ['spawn', {args: [UDID, 'log'], env: {}, asynchronous: true}]);
    });
    it('should pass array arguments and env through', async function () {
      await simctl.spawnSubProcess(['log', 'stream', '--style', 'compact'], {TZ: 'Asia/Seoul'});
      assert.deepStrictEqual(execStub.firstCall.args, [
        'spawn',
        {args: [UDID, 'log', 'stream', '--style', 'compact'], env: {TZ: 'Asia/Seoul'}, asynchronous: true},
      ]);
    });
    for (const [title, args] of [
      ['empty string', ''],
      ['empty array', []],
    ] as const) {
      it(`should reject ${title} arguments`, async function () {
        await assert.rejects(simctl.spawnSubProcess(args as string | string[]), /arguments are required/);
        assert.ok(execStub.notCalled);
      });
    }
    it('should throw if udid is not set', async function () {
      simctl.udid = null;
      await assert.rejects(simctl.spawnSubProcess('log'), /udid is required/);
      assert.ok(execStub.notCalled);
    });
  });
});
