import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {describe, it, beforeEach, afterEach} from 'node:test';

import sinon from 'sinon';

import {Simctl} from '../../../lib/simctl.js';

const UDID = '75E34140-18E8-4D1A-9F45-AAC735DF75DF';

class FakeMonitor extends EventEmitter {
  isRunning = true;
  start = sinon.stub().resolves();
  stop = sinon.stub().callsFake(async () => {
    this.isRunning = false;
  });
}

describe('bootstatus', function () {
  let simctl: Simctl;
  let execStub: sinon.SinonStub;
  let monitor: FakeMonitor;

  beforeEach(function () {
    monitor = new FakeMonitor();
    simctl = new Simctl({xcrun: {path: 'xcrun'}, udid: UDID});
    execStub = sinon.stub(simctl, 'exec' as any).resolves(monitor);
  });
  afterEach(function () {
    execStub.restore();
  });

  it('should throw if udid is not set', async function () {
    simctl.udid = null;
    await assert.rejects(simctl.startBootMonitor(), /udid is required/);
  });

  it('should start an asynchronous bootstatus process', async function () {
    const promise = simctl.startBootMonitor({timeout: 2000});
    await new Promise((r) => setImmediate(r));
    monitor.emit('exit', 0, null);
    assert.strictEqual(await promise, monitor);
    assert.deepStrictEqual(execStub.firstCall.args, ['bootstatus', {args: [UDID], asynchronous: true}]);
    assert.ok(monitor.start.calledOnceWithExactly(0));
  });

  it('should pass -b if shouldPreboot is set', async function () {
    const promise = simctl.startBootMonitor({timeout: 2000, shouldPreboot: true});
    await new Promise((r) => setImmediate(r));
    monitor.emit('exit', 0, null);
    await promise;
    assert.deepStrictEqual(execStub.firstCall.args[1].args, [UDID, '-b']);
  });

  it('should report the progress phases to the callbacks', async function () {
    const onWaitingDataMigration = sinon.stub();
    const onWaitingSystemApp = sinon.stub();
    const onFinished = sinon.stub();
    await simctl.startBootMonitor({onWaitingDataMigration, onWaitingSystemApp, onFinished, timeout: 5000});
    monitor.emit('line-stdout', 'Waiting on Data Migration');
    monitor.emit('line-stderr', 'Waiting on System App');
    monitor.emit('exit', 0, null);
    assert.ok(onWaitingDataMigration.calledOnce);
    assert.ok(onWaitingSystemApp.calledOnce);
    assert.ok(onFinished.calledOnce);
  });

  it('should report the collected output to onError if booting fails', async function () {
    const onError = sinon.stub();
    await simctl.startBootMonitor({onError, onFinished: sinon.stub(), timeout: 5000});
    monitor.emit('line-stdout', 'line 1');
    monitor.emit('line-stderr', 'line 2');
    monitor.emit('exit', 1, null);
    assert.strictEqual(onError.firstCall.args[0].message, 'line 1\nline 2');
  });

  it('should describe the exit if there was no output', async function () {
    const onError = sinon.stub();
    await simctl.startBootMonitor({onError, onFinished: sinon.stub(), timeout: 5000});
    monitor.emit('exit', null, 'SIGKILL');
    assert.match(onError.firstCall.args[0].message, /exited with code null by signal SIGKILL/);
  });

  it('should reject and stop the monitor if booting fails', async function () {
    const promise = simctl.startBootMonitor({timeout: 5000});
    await new Promise((r) => setImmediate(r));
    monitor.emit('line-stdout', 'boom');
    monitor.emit('exit', 1, null);
    await assert.rejects(promise, /failed to finish booting.*Original status: boom/s);
    assert.ok(monitor.stop.calledOnce);
  });

  it('should reject and stop the monitor on timeout', async function () {
    await assert.rejects(simctl.startBootMonitor({timeout: 100}), new RegExp(`${UDID}.*failed to finish booting`));
    assert.ok(monitor.stop.calledOnce);
  });

  it('should stop the monitor after the timeout if onFinished is set', async function (t) {
    t.mock.timers.enable({apis: ['setTimeout']});
    await simctl.startBootMonitor({onFinished: sinon.stub(), timeout: 1000});
    t.mock.timers.tick(1000);
    await new Promise((r) => setImmediate(r));
    assert.ok(monitor.stop.calledOnce);
  });
});
