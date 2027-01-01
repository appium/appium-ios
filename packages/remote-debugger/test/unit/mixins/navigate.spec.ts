import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {describe, it} from 'node:test';

import sinon from 'sinon';

import {RemoteDebugger} from '../../../lib/remote-debugger.js';
import {RpcClientSimulator} from '../../../lib/rpc/rpc-client-simulator.js';

describe('navigate', function () {
  describe('isPageLoadingCompleted', function () {
    const BUNDLE_ID = 'com.apple.mobilesafari';

    describe('default pageLoadStrategy', function () {
      it('with complete readyState', function () {
        const remoteDebugger = new RemoteDebugger({bundleId: BUNDLE_ID});
        assert.strictEqual(remoteDebugger.isPageLoadingCompleted('complete'), true);
      });
      it('with interactive readyState', function () {
        const remoteDebugger = new RemoteDebugger({bundleId: BUNDLE_ID});
        assert.strictEqual(remoteDebugger.isPageLoadingCompleted('interactive'), false);
      });
      it('with loading readyState', function () {
        const remoteDebugger = new RemoteDebugger({bundleId: BUNDLE_ID});
        assert.strictEqual(remoteDebugger.isPageLoadingCompleted('loading'), false);
      });
    });

    describe('eager pageLoadStrategy', function () {
      it('with complete readyState', function () {
        const remoteDebugger = new RemoteDebugger({bundleId: BUNDLE_ID, pageLoadStrategy: 'eager'});
        assert.strictEqual(remoteDebugger.isPageLoadingCompleted('complete'), true);
      });
      it('with interactive readyState', function () {
        const remoteDebugger = new RemoteDebugger({bundleId: BUNDLE_ID, pageLoadStrategy: 'Eager'});
        assert.strictEqual(remoteDebugger.isPageLoadingCompleted('interactive'), true);
      });
      it('with loading readyState', function () {
        const remoteDebugger = new RemoteDebugger({bundleId: BUNDLE_ID, pageLoadStrategy: 'eager'});
        assert.strictEqual(remoteDebugger.isPageLoadingCompleted('loading'), false);
      });
    });

    describe('normal pageLoadStrategy', function () {
      it('with complete readyState', function () {
        const remoteDebugger = new RemoteDebugger({
          bundleId: BUNDLE_ID,
          pageLoadStrategy: 'NorMal',
        });
        assert.strictEqual(remoteDebugger.isPageLoadingCompleted('complete'), true);
      });
      it('with interactive readyState', function () {
        const remoteDebugger = new RemoteDebugger({
          bundleId: BUNDLE_ID,
          pageLoadStrategy: 'normaL',
        });
        assert.strictEqual(remoteDebugger.isPageLoadingCompleted('interactive'), false);
      });
      it('with loading readyState', function () {
        const remoteDebugger = new RemoteDebugger({
          bundleId: BUNDLE_ID,
          pageLoadStrategy: 'normal',
        });
        assert.strictEqual(remoteDebugger.isPageLoadingCompleted('loading'), false);
      });
    });

    describe('none pageLoadStrategy', function () {
      it('with complete readyState', function () {
        const remoteDebugger = new RemoteDebugger({bundleId: BUNDLE_ID, pageLoadStrategy: 'none'});
        assert.strictEqual(remoteDebugger.isPageLoadingCompleted('complete'), true);
      });
      it('with interactive readyState', function () {
        const remoteDebugger = new RemoteDebugger({bundleId: BUNDLE_ID, pageLoadStrategy: 'noNe'});
        assert.strictEqual(remoteDebugger.isPageLoadingCompleted('interactive'), true);
      });
      it('with loading readyState', function () {
        const remoteDebugger = new RemoteDebugger({bundleId: BUNDLE_ID, pageLoadStrategy: 'NONE'});
        assert.strictEqual(remoteDebugger.isPageLoadingCompleted('loading'), true);
      });
    });
  });

  describe('navToUrl', function () {
    const APP_ID_KEY = 'PID:42';
    const PAGE_URL = 'https://appium.io/';
    const PAGE_DICT = {
      '1': {WIRPageIdentifierKey: 1, WIRTitleKey: 'Appium', WIRURLKey: PAGE_URL, WIRTypeKey: 'WIRTypeWebPage'},
    };

    function makeRemoteDebugger(rpcClient: object) {
      const remoteDebugger = new RemoteDebugger({bundleId: 'com.apple.mobilesafari'});
      (remoteDebugger as any)._appIdKey = APP_ID_KEY;
      (remoteDebugger as any)._pageIdKey = 1;
      sinon.stub(remoteDebugger, 'requireRpcClient').returns(rpcClient as any);
      const pageChanges: unknown[] = [];
      remoteDebugger.on(RemoteDebugger.EVENT_PAGE_CHANGE, (notification) => pageChanges.push(notification));
      return {remoteDebugger, pageChanges};
    }

    it('should not report page changes while it waits for the page', async function () {
      const waitForPage = sinon.stub().returns(new Promise(() => {}));
      const {remoteDebugger, pageChanges} = makeRemoteDebugger(Object.assign(new EventEmitter(), {waitForPage}));
      void remoteDebugger.navToUrl(PAGE_URL);
      await remoteDebugger.onPageChange(null, APP_ID_KEY, PAGE_DICT);
      sinon.assert.calledOnceWithExactly(waitForPage, APP_ID_KEY, 1);
      assert.deepStrictEqual(pageChanges, []);
    });

    it('should report page changes again after it fails to wait for the page', async function () {
      const {remoteDebugger, pageChanges} = makeRemoteDebugger(new RpcClientSimulator({udid: 'sim'}));
      await assert.rejects(remoteDebugger.navToUrl(PAGE_URL), /No targets found for app 'PID:42'/);
      await remoteDebugger.onPageChange(null, APP_ID_KEY, PAGE_DICT);
      assert.deepStrictEqual(pageChanges, [
        {appIdKey: '42', pageArray: [{id: 1, title: 'Appium', url: PAGE_URL, isKey: false}]},
      ]);
    });

    it('should clear all timers when Page.loadEventFired resolves navToUrl', async function () {
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      try {
        const rpcClient = Object.assign(new EventEmitter(), {
          waitForPage: sinon.stub().resolves(),
          send: sinon.stub().resolves(),
        });
        const {remoteDebugger} = makeRemoteDebugger(rpcClient);
        const navPromise = remoteDebugger.navToUrl(PAGE_URL);
        await Promise.resolve();
        await Promise.resolve();
        rpcClient.emit('Page.loadEventFired');
        await navPromise;
        assert.strictEqual(clock.countTimers(), 0);
      } finally {
        clock.restore();
      }
    });

    it('should clear all timers when cancelPageLoad cancels navToUrl', async function () {
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      try {
        const rpcClient = Object.assign(new EventEmitter(), {
          waitForPage: sinon.stub().resolves(),
          send: sinon.stub().resolves(),
        });
        const {remoteDebugger} = makeRemoteDebugger(rpcClient);
        const navPromise = remoteDebugger.navToUrl(PAGE_URL);
        await Promise.resolve();
        await Promise.resolve();
        remoteDebugger.cancelPageLoad();
        await navPromise;
        assert.strictEqual(clock.countTimers(), 0);
      } finally {
        clock.restore();
      }
    });
  });

  describe('waitForDom', function () {
    it('should clear all timers when the page becomes ready', async function () {
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      try {
        const remoteDebugger = new RemoteDebugger({bundleId: 'com.apple.mobilesafari'});
        (remoteDebugger as any)._appIdKey = 'PID:42';
        sinon.stub(remoteDebugger, 'checkPageIsReady').resolves(true);
        const waitPromise = remoteDebugger.waitForDom();
        await clock.tickAsync(50);
        await waitPromise;
        assert.strictEqual(clock.countTimers(), 0);
      } finally {
        clock.restore();
      }
    });

    it('should clear all timers when cancelPageLoad cancels waitForDom', async function () {
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      try {
        const remoteDebugger = new RemoteDebugger({bundleId: 'com.apple.mobilesafari'});
        (remoteDebugger as any)._appIdKey = 'PID:42';
        sinon.stub(remoteDebugger, 'checkPageIsReady').resolves(false);
        const waitPromise = remoteDebugger.waitForDom();
        remoteDebugger.cancelPageLoad();
        await waitPromise;
        assert.strictEqual(clock.countTimers(), 0);
      } finally {
        clock.restore();
      }
    });

    it('should clear all timers when cancelPageLoad cancels waitForDom during an in-flight readiness check', async function () {
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      try {
        const remoteDebugger = new RemoteDebugger({bundleId: 'com.apple.mobilesafari'});
        (remoteDebugger as any)._appIdKey = 'PID:42';
        sinon.stub(remoteDebugger, 'execute').returns(new Promise(() => {}));
        const waitPromise = remoteDebugger.waitForDom();
        await clock.tickAsync(50);
        remoteDebugger.cancelPageLoad();
        await waitPromise;
        assert.strictEqual(clock.countTimers(), 0);
      } finally {
        clock.restore();
      }
    });
  });
});
