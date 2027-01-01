import assert from 'node:assert/strict';
import {describe, it, beforeEach} from 'node:test';

import sinon from 'sinon';

import {getDebuggerAppKey, onAppDisconnect} from '../../../lib/mixins/message-handlers.js';
import {RemoteDebugger} from '../../../lib/remote-debugger.js';
import type {AppInfo} from '../../../lib/types.js';

describe('connect', function () {
  let rd: RemoteDebugger;

  beforeEach(function () {
    rd = new RemoteDebugger();
  });

  describe('Safari Inspector names', function () {
    const id = 'PID:1';
    const app = {WIRApplicationIdentifierKey: id, WIRApplicationBundleIdentifierKey: 'com.apple.mobilesafari'};
    const name = '検査用の名前';
    const blank = {WIRPageIdentifierKey: 2, WIRURLKey: 'about:blank', WIROverrideNameKey: name};
    const extension = {...blank, WIRPageIdentifierKey: 1, WIRURLKey: 'safari-web-extension://example/background'};
    const ordinary = {...blank, WIRPageIdentifierKey: 3, WIRURLKey: 'https://example.test/'};
    const matches = (key = id) => rd.appDict[key].pageArray?.find((page) => page.id === 2)?.matchesKnownExtensionName;
    const unconfirmed = () => rd.appDict[id].pageArray?.find((page) => page.id === 2)?.hasUnconfirmedInspectorName;

    beforeEach(async function () {
      await rd.onAppConnect(null, app);
    });

    it('shares the initial app listing with subsequent page events without exposing the name', async function () {
      rd = new RemoteDebugger({bundleId: app.WIRApplicationBundleIdentifierKey});
      await rd.onAppConnect(null, {...app, WIRRemoteAutomationEnabledKey: true});
      const selectApp = sinon.stub().resolves([id, {extension}]);
      (rd as any)._rpcClient = {selectApp};
      const pages = await rd.selectApp(null, 1);
      assert.equal(pages.length, 1);
      assert.equal(JSON.stringify(pages).includes(name), false);
      const listener = sinon.spy();
      rd.on(RemoteDebugger.EVENT_PAGE_CHANGE, listener);
      await rd.onPageChange(null, id, {blank});
      await rd.onPageChange(null, id, {blank});
      assert.equal(listener.callCount, 1);
      const event = listener.firstCall.args[0];
      assert.equal(event.pageArray[0].matchesKnownExtensionName, true);
      assert.equal(JSON.stringify(event).includes(name), false);
      assert.equal(selectApp.callCount, 1);
    });

    it('reports a new override without disclosing it or treating it as a confirmed match', async function () {
      const listener = sinon.spy();
      rd.on(RemoteDebugger.EVENT_PAGE_CHANGE, listener);
      await rd.onPageChange(null, id, {blank});
      assert.equal(listener.firstCall.args[0].pageArray[0].hasUnconfirmedInspectorName, true);
      assert.equal(matches(), undefined);
      assert.equal(JSON.stringify(listener.firstCall.args[0]).includes(name), false);
      await rd.onPageChange(null, id, {extension: {...extension, WIRPageIdentifierKey: 2}});
      assert.equal(unconfirmed(), undefined);
      await rd.onPageChange(null, id, {blank});
      assert.equal(matches(), true);
      assert.equal(unconfirmed(), undefined);
    });

    it('uses only earlier confirmed names, independent of page ID, title and app updates', async function () {
      await rd.onPageChange(null, id, {extension, blank});
      assert.equal(matches(), undefined);
      await rd.onAppUpdate(null, {...app, WIRIsApplicationActiveKey: 1});
      await rd.onPageChange(null, id, {blank});
      assert.equal(matches(), true);
      assert.equal(JSON.stringify(rd.appDict).includes(name), false);
      await rd.onPageChange(null, id, {blank: {...blank, WIRTitleKey: name, WIROverrideNameKey: ''}});
      assert.equal(matches(), undefined);
      await rd.onPageChange(null, id, {blank: {...blank, WIROverrideNameKey: 'different'}});
      assert.equal(matches(), undefined);
    });

    it('rejects conflicting ordinary pages even later in the same listing or before learning', async function () {
      await rd.onPageChange(null, id, {extension});
      await rd.onPageChange(null, id, {blank, ordinary});
      assert.equal(matches(), undefined);
      assert.equal(unconfirmed(), undefined);
      await rd.onPageChange(null, id, {extension});
      await rd.onPageChange(null, id, {blank});
      assert.equal(matches(), undefined);
      await rd.onAppConnect(null, app);
      await rd.onPageChange(null, id, {ordinary});
      await rd.onPageChange(null, id, {extension});
      await rd.onPageChange(null, id, {blank});
      assert.equal(matches(), undefined);
      assert.equal(unconfirmed(), undefined);
    });

    it('does not learn from empty names, missing URLs, or non-page targets', async function () {
      for (const value of [undefined, null, '', '  ']) {
        await rd.onPageChange(null, id, {extension: {...extension, WIROverrideNameKey: value}});
        await rd.onPageChange(null, id, {blank: {...blank, WIROverrideNameKey: value}});
        assert.equal(matches(), undefined);
        assert.equal(unconfirmed(), undefined);
      }
      await rd.onPageChange(null, id, {
        script: {...extension, WIRTypeKey: 'WIRTypeJavaScript'},
        unknown: {...extension, WIRURLKey: undefined},
      });
      await rd.onPageChange(null, id, {blank});
      assert.equal(matches(), undefined);
    });

    it('isolates app processes and skips embedded web views', async function () {
      await rd.onPageChange(null, id, {extension});
      const other = 'PID:2';
      await rd.onAppConnect(null, {...app, WIRApplicationIdentifierKey: other});
      await rd.onPageChange(null, other, {blank});
      assert.equal(matches(other), undefined);
      await rd.onAppUpdate(null, {...app, WIRApplicationBundleIdentifierKey: 'com.example.app'});
      await rd.onPageChange(null, id, {extension});
      await rd.onPageChange(null, id, {blank});
      assert.equal(matches(), undefined);
      assert.equal(unconfirmed(), undefined);
    });

    it('forgets names on app and Inspector reconnect, even with reused IDs', async function () {
      for (const reset of [() => rd.onAppDisconnect(null, app), () => rd.teardown(), () => rd.setup(), () => {}]) {
        await rd.onPageChange(null, id, {extension});
        await rd.onPageChange(null, id, {blank});
        assert.equal(matches(), true);
        reset();
        await rd.onAppConnect(null, app);
        await rd.onPageChange(null, id, {blank});
        assert.equal(matches(), undefined);
      }
    });
  });

  describe('onAppDisconnect', function () {
    it('should stop the automation session when it tracks the disconnected app', function () {
      const automationSession = {trackedAppIdKey: 'PID:1', stop: sinon.stub().resolves()};
      (rd as any)._automationSession = automationSession;
      (rd as any)._appDict = {'PID:1': {id: 'PID:1', bundleId: 'com.apple.mobilesafari'} as AppInfo};

      onAppDisconnect.call(rd, null, {WIRApplicationIdentifierKey: 'PID:1'});

      assert.strictEqual(automationSession.stop.calledOnce, true);
      assert.strictEqual((rd as any)._automationSession, undefined);
    });

    it('should not stop the automation session when a different app disconnects', function () {
      const automationSession = {trackedAppIdKey: 'PID:1', stop: sinon.stub().resolves()};
      (rd as any)._automationSession = automationSession;
      (rd as any)._appDict = {
        'PID:1': {id: 'PID:1', bundleId: 'com.apple.mobilesafari'} as AppInfo,
        'PID:2': {id: 'PID:2', bundleId: 'com.example.app'} as AppInfo,
      };

      onAppDisconnect.call(rd, null, {WIRApplicationIdentifierKey: 'PID:2'});

      assert.strictEqual(automationSession.stop.called, false);
      assert.strictEqual((rd as any)._automationSession, automationSession);
    });

    it('should not fail when there is no automation session', function () {
      (rd as any)._appDict = {'PID:1': {id: 'PID:1', bundleId: 'com.apple.mobilesafari'} as AppInfo};
      assert.doesNotThrow(() => onAppDisconnect.call(rd, null, {WIRApplicationIdentifierKey: 'PID:1'}));
    });
  });

  describe('getDebuggerAppKey', function () {
    it('should return the app key for the bundle', function () {
      (rd as any)._appDict = {
        ['42']: {
          id: '42',
          bundleId: 'io.appium.bundle',
          isProxy: false,
          name: 'Bundle',
          isActive: true,
          isAutomationEnabled: true,
        } as AppInfo,
      };
      assert.strictEqual(getDebuggerAppKey.bind(rd)('io.appium.bundle'), '42');
    });
    it('should return the app key for the bundle when proxied', function () {
      (rd as any)._appDict = {
        ['42']: {
          id: '42',
          bundleId: 'io.appium.bundle',
          isProxy: false,
          name: 'Bundle',
          isActive: true,
          isAutomationEnabled: true,
        } as AppInfo,
        ['43']: {
          id: '43',
          bundleId: 'io.appium.proxied.bundle',
          isProxy: true,
          hostId: '42',
          name: 'ProxiedBundle',
          isActive: true,
          isAutomationEnabled: true,
        } as AppInfo,
      };
      assert.strictEqual(getDebuggerAppKey.bind(rd)('io.appium.bundle'), '43');
    });
    it('should return undefined when there is no appropriate app', function () {
      (rd as any)._appDict = {};
      assert.strictEqual(getDebuggerAppKey.bind(rd)('io.appium.bundle'), undefined);
    });
  });
});
