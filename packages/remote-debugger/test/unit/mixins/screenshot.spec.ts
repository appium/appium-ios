import assert from 'node:assert/strict';
import {describe, it, beforeEach} from 'node:test';

import sinon from 'sinon';

import {RemoteDebugger} from '../../../lib/remote-debugger.js';

describe('screenshot', function () {
  let rd: RemoteDebugger;
  let send: sinon.SinonStub;

  beforeEach(function () {
    rd = new RemoteDebugger({bundleId: 'com.apple.mobilesafari'});
    send = sinon.stub().resolves({dataURL: 'data:image/png;base64,iVBOR'});
    sinon.stub(rd, 'requireRpcClient').returns({send} as any);
  });

  it('should pass the rect through with the Viewport coordinate system by default', async function () {
    const rect = {x: 1, y: 2, width: 3, height: 4};
    assert.strictEqual(await rd.captureScreenshot({rect}), 'iVBOR');
    const [command, opts] = send.firstCall.args;
    assert.strictEqual(command, 'Page.snapshotRect');
    assert.deepStrictEqual(
      {...rect, coordinateSystem: 'Viewport'},
      {x: opts.x, y: opts.y, width: opts.width, height: opts.height, coordinateSystem: opts.coordinateSystem},
    );
  });

  it('should convert a viewport rect to page coordinates with captureBeyondViewport', async function () {
    sinon.stub(rd, 'executeAtom').resolves({x: 10, y: 500});
    await rd.captureScreenshot({rect: {x: 5, y: -500, width: 402, height: 2000}, captureBeyondViewport: true});
    const opts = send.firstCall.args[1];
    assert.strictEqual(opts.coordinateSystem, 'Page');
    assert.strictEqual(opts.x, 15);
    assert.strictEqual(opts.y, 0);
    assert.strictEqual(opts.width, 402);
    assert.strictEqual(opts.height, 2000);
  });

  it('should capture the whole document with fullPage and restore the scroll position', async function () {
    const executeAtom = sinon
      .stub(rd, 'executeAtom')
      .resolves({x: 0, y: 0, width: 402, height: 5000, scrollX: 0, scrollY: 700, documentId: 42});
    assert.strictEqual(await rd.captureScreenshot({fullPage: true, rect: {x: 1, y: 2, width: 3, height: 4}}), 'iVBOR');
    const opts = send.firstCall.args[1];
    assert.strictEqual(opts.coordinateSystem, 'Page');
    assert.deepStrictEqual(
      {x: opts.x, y: opts.y, width: opts.width, height: opts.height},
      {x: 0, y: 0, width: 402, height: 5000},
    );
    // measure, scroll to the initial position, measure again, scroll back
    assert.deepStrictEqual(
      executeAtom.getCalls().map((call) => (call.args[1] as any)[1]),
      [[], [0, 0, 42], [], [0, 700, 42]],
    );
  });

  it('should still capture a fullPage if the page does not stay at the requested position', async function () {
    sinon
      .stub(rd, 'executeAtom')
      .resolves(false)
      .onFirstCall()
      .resolves({x: 0, y: 0, width: 402, height: 5000, scrollX: 0, scrollY: 700});
    const warn = sinon.spy(rd.log, 'warn');
    assert.strictEqual(await rd.captureScreenshot({fullPage: true}), 'iVBOR');
    assert.ok(warn.calledWithMatch(/did not stay/));
  });

  it('should use the size measured at the initial scroll position for fullPage', async function () {
    const size = {x: 0, y: 0, width: 402, scrollX: 0};
    sinon
      .stub(rd, 'executeAtom')
      .resolves(null)
      .onFirstCall()
      .resolves({...size, height: 5000, scrollY: 700})
      .onThirdCall()
      .resolves({...size, height: 5060, scrollY: 0});
    await rd.captureScreenshot({fullPage: true});
    assert.strictEqual(send.firstCall.args[1].height, 5060);
  });

  it('should restore the scroll position if a fullPage capture fails', async function () {
    const executeAtom = sinon
      .stub(rd, 'executeAtom')
      .resolves({x: 0, y: 0, width: 402, height: 5000, scrollX: 0, scrollY: 700});
    send.resolves({error: 'boom'});
    await assert.rejects(rd.captureScreenshot({fullPage: true}), /boom/);
    assert.deepStrictEqual((executeAtom.lastCall.args[1] as any)[1], [0, 700, undefined]);
  });

  it('should not scroll for a fullPage capture of a page at its origin', async function () {
    const executeAtom = sinon
      .stub(rd, 'executeAtom')
      .resolves({x: 0, y: 0, width: 402, height: 5000, scrollX: 0, scrollY: 0});
    await rd.captureScreenshot({fullPage: true});
    assert.strictEqual(executeAtom.callCount, 1);
  });
});
