import assert from 'node:assert/strict';
import {describe, it, beforeEach, afterEach} from 'node:test';

import sinon from 'sinon';

import {Simctl} from '../../../lib/simctl.js';

const UDID = '75E34140-18E8-4D1A-9F45-AAC735DF75DF';

describe('device subcommands', function () {
  let simctl: Simctl;
  let execStub: sinon.SinonStub;

  beforeEach(function () {
    simctl = new Simctl({xcrun: {path: 'xcrun'}, udid: UDID});
    execStub = sinon.stub(simctl, 'exec' as any).resolves({stdout: '', stderr: ''});
  });
  afterEach(function () {
    execStub.restore();
  });

  // [method, call, expected subcommand, expected args]
  const simple: [string, (s: Simctl) => Promise<unknown>, string, string[]][] = [
    ['addMedia', (s) => s.addMedia('/tmp/a.png'), 'addmedia', [UDID, '/tmp/a.png']],
    ['deleteDevice', (s) => s.deleteDevice(), 'delete', [UDID]],
    ['installApp', (s) => s.installApp('/tmp/a.app'), 'install', [UDID, '/tmp/a.app']],
    ['removeApp', (s) => s.removeApp('com.example'), 'uninstall', [UDID, 'com.example']],
    ['terminateApp', (s) => s.terminateApp('com.example'), 'terminate', [UDID, 'com.example']],
    ['openUrl', (s) => s.openUrl('https://appium.io'), 'openurl', [UDID, 'https://appium.io']],
  ];
  for (const [method, call, subcommand, args] of simple) {
    describe(`#${method}`, function () {
      it(`should run '${subcommand}' with the udid`, async function () {
        await call(simctl);
        assert.deepStrictEqual(execStub.firstCall.args, [subcommand, {args}]);
      });
      it('should throw if udid is not set', async function () {
        simctl.udid = null;
        await assert.rejects(call(simctl), new RegExp(`udid is required.*'${subcommand}'`));
        assert.strictEqual(execStub.callCount, 0);
      });
      it('should propagate simctl failures', async function () {
        execStub.rejects(new Error('simctl failed'));
        await assert.rejects(call(simctl), /simctl failed/);
      });
    });
  }

  describe('#shutdownDevice', function () {
    it("should run 'shutdown'", async function () {
      await simctl.shutdownDevice();
      assert.deepStrictEqual(execStub.firstCall.args, ['shutdown', {args: [UDID]}]);
    });
    it('should not throw if the device is already shut down', async function () {
      execStub.rejects(new Error('Unable to shutdown device in current state: Shutdown'));
      await assert.doesNotReject(simctl.shutdownDevice());
    });
    it('should rethrow other shutdown errors', async function () {
      execStub.rejects(new Error('Invalid device'));
      await assert.rejects(simctl.shutdownDevice(), /Invalid device/);
    });
    it('should throw if udid is not set', async function () {
      simctl.udid = null;
      await assert.rejects(simctl.shutdownDevice(), /udid is required/);
    });
  });

  describe('#eraseDevice', function () {
    it("should run 'erase' once if it succeeds", async function () {
      await simctl.eraseDevice();
      assert.strictEqual(execStub.callCount, 1);
      assert.deepStrictEqual(execStub.firstCall.args, ['erase', {args: [UDID]}]);
    });
    it('should retry a flaky erase', async function () {
      execStub.onFirstCall().rejects(new Error('flaky'));
      await simctl.eraseDevice(1000);
      assert.strictEqual(execStub.callCount, 2);
    });
    it('should give up after timeout / 200 attempts', async function () {
      execStub.rejects(new Error('still failing'));
      await assert.rejects(simctl.eraseDevice(400), /still failing/);
      assert.strictEqual(execStub.callCount, 2);
    });
    it('should throw if udid is not set', async function () {
      simctl.udid = null;
      await assert.rejects(simctl.eraseDevice(), /udid is required/);
    });
  });

  describe('#launchApp', function () {
    it('should return the trimmed output', async function () {
      execStub.resolves({stdout: 'com.example: 1234\n', stderr: ''});
      assert.strictEqual(await simctl.launchApp('com.example'), 'com.example: 1234');
      assert.deepStrictEqual(execStub.firstCall.args, ['launch', {args: [UDID, 'com.example']}]);
    });
    it('should retry failed launches', async function () {
      execStub.onFirstCall().rejects(new Error('not ready'));
      execStub.onSecondCall().resolves({stdout: 'ok\n', stderr: ''});
      assert.strictEqual(await simctl.launchApp('com.example', 2), 'ok');
      assert.strictEqual(execStub.callCount, 2);
    });
    it('should throw once the retries are exhausted', async function () {
      execStub.rejects(new Error('not ready'));
      await assert.rejects(simctl.launchApp('com.example', 1), /not ready/);
      assert.strictEqual(execStub.callCount, 1);
    });
  });

  describe('#getAppContainer', function () {
    it('should return the trimmed path', async function () {
      execStub.resolves({stdout: '/path/to/app\n', stderr: ''});
      assert.strictEqual(await simctl.getAppContainer('com.example'), '/path/to/app');
      assert.deepStrictEqual(execStub.firstCall.args, ['get_app_container', {args: [UDID, 'com.example']}]);
    });
    it('should pass the container type', async function () {
      await simctl.getAppContainer('com.example', 'data');
      assert.deepStrictEqual(execStub.firstCall.args[1], {args: [UDID, 'com.example', 'data']});
    });
  });

  describe('#getEnv', function () {
    it('should return the variable value without logging errors', async function () {
      execStub.resolves({stdout: 'value\n', stderr: ''});
      assert.strictEqual(await simctl.getEnv('FOO'), 'value\n');
      assert.deepStrictEqual(execStub.firstCall.args, ['getenv', {args: [UDID, 'FOO'], logErrors: false}]);
    });
    it('should return null if the variable is not set', async function () {
      execStub.resolves({stdout: '', stderr: 'not found'});
      assert.strictEqual(await simctl.getEnv('FOO'), null);
    });
  });

  describe('#getPasteboard', function () {
    it('should return the content in the requested encoding', async function () {
      execStub.resolves({stdout: 'text', stderr: ''});
      assert.strictEqual(await simctl.getPasteboard('ascii'), 'text');
      assert.deepStrictEqual(execStub.firstCall.args, ['pbpaste', {args: [UDID], encoding: 'ascii'}]);
    });
    it('should default to utf8', async function () {
      await simctl.getPasteboard();
      assert.strictEqual(execStub.firstCall.args[1].encoding, 'utf8');
    });
  });

  describe('#setPasteboard', function () {
    function fakeSubprocess() {
      const stdin = {setDefaultEncoding: sinon.stub(), write: sinon.stub(), end: sinon.stub()};
      return {
        stdin,
        start: sinon.stub().resolves(),
        join: sinon.stub().resolves(),
        proc: {stdin},
      };
    }
    it('should write the content to stdin of an asynchronous pbcopy', async function () {
      const proc = fakeSubprocess();
      execStub.resolves(proc);
      await simctl.setPasteboard('hello', 'ascii');
      assert.deepStrictEqual(execStub.firstCall.args, ['pbcopy', {args: [UDID], asynchronous: true}]);
      assert.ok(proc.start.calledOnceWithExactly(0));
      assert.ok(proc.stdin.setDefaultEncoding.calledOnceWithExactly('ascii'));
      assert.ok(proc.stdin.write.calledOnceWithExactly('hello'));
      assert.ok(proc.stdin.end.calledOnce);
      assert.ok(proc.join.calledOnce);
    });
    it('should reject if pbcopy exits with an error', async function () {
      const proc = fakeSubprocess();
      proc.join.rejects(new Error('exit code 1'));
      execStub.resolves(proc);
      await assert.rejects(simctl.setPasteboard('hello'), /exit code 1/);
    });
  });
});
