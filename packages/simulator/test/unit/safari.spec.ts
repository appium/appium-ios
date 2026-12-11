import {describe, it} from 'node:test';

import sinon from 'sinon';

import {openUrl} from '../../lib/extensions/safari.js';
import {MOBILE_SAFARI_BUNDLE_ID} from '../../lib/utils/index.js';

describe('openUrl', function () {
  const makeSimulator = () => ({
    udid: 'sim-1',
    isRunning: sinon.stub().resolves(true),
    _native: {openUrl: sinon.stub().resolves()},
    ps: sinon.stub().resolves([{name: MOBILE_SAFARI_BUNDLE_ID}]),
    log: {debug: sinon.stub()},
  });

  it('checks for Safari by default', async function () {
    const sim = makeSimulator();
    await openUrl.call(sim as any, 'https://example.com');
    sinon.assert.callOrder(sim._native.openUrl, sim.ps);
  });

  it('dispatches a deep link without checking for Safari when requested', async function () {
    const sim = makeSimulator();
    const url = 'myapp://items/42?sort=name#details';
    await openUrl.call(sim as any, url, {waitForSafari: false});
    sinon.assert.calledOnceWithExactly(sim._native.openUrl, sim.udid, url);
    sinon.assert.notCalled(sim.ps);
    sinon.assert.calledOnceWithMatch(sim.log.debug, `CoreSimulator accepted '${url}'`);
  });
});
