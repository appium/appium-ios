import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {DetoxXcuitestPlugin} from '../../lib/plugin.js';
import {FakeApp} from './fake-app.js';

const FRAMEWORK = '/fake/Detox.framework/Detox';

class TestPlugin extends DetoxXcuitestPlugin {
  simulator: boolean | ((udid: string) => boolean) = true;
  protected override async resolveFrameworkBinary(): Promise<string> {
    return FRAMEWORK;
  }
  protected override async isSimulator(udid: string): Promise<boolean> {
    return typeof this.simulator === 'function' ? this.simulator(udid) : this.simulator;
  }
}

describe('DetoxXcuitestPlugin', () => {
  let plugin: TestPlugin;
  let created: any[];
  const driver: any = {
    createSession: async (caps: any) => (created.push(caps), {protocol: 'W3C', value: ['sid', {}, 'W3C']}),
  };
  const noNext = async () => {
    throw new Error('next() must not be called');
  };

  beforeEach(() => {
    plugin = new TestPlugin('detox-xcuitest');
    created = [];
  });
  afterEach(async () => {
    await plugin.deleteSession(async () => null);
  });

  const caps = (detox: unknown = {connectTimeout: 300}, extra: Record<string, any> = {}) => ({
    alwaysMatch: {platformName: 'iOS', 'appium:detox': detox, ...extra},
  });
  const launchArgs = () => created[0].alwaysMatch['appium:processArguments'].args as string[];

  it('is transparent without the capability', async () => {
    const original = {alwaysMatch: {platformName: 'iOS'}};
    assert.equal(await plugin.createSession(async () => 'native', driver, original), 'native');
    assert.deepEqual(created, []);
    assert.deepEqual(await plugin.getContexts(async () => ['NATIVE_APP']), ['NATIVE_APP']);
    await assert.rejects(plugin.setContext(noNext, driver, 'DETOX'), /only available/);
    assert.equal(await plugin.setContext(async () => 'native', driver, 'WEBVIEW_1'), 'native');
  });

  it('patches the capabilities passed to the driver', async () => {
    await plugin.createSession(noNext, driver, caps());
    const forwarded = created[0].alwaysMatch;
    assert.equal('appium:detox' in forwarded, false);
    const {args, env} = forwarded['appium:processArguments'];
    assert.equal(args[0], '-detoxServer');
    assert.match(args[1], /^ws:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(env.DYLD_INSERT_LIBRARIES, FRAMEWORK);
    assert.equal(env.GULGeneratedClassDisposeDisabled, 'YES');
  });

  it('refuses real devices before creating anything', async () => {
    plugin.simulator = false;
    await assert.rejects(
      plugin.createSession(noNext, driver, caps(true, {'appium:udid': '00008030-000A49391460202E'})),
      /real devices/,
    );
    assert.deepEqual(created, []);
  });

  it('stops the ws server when the driver returns an error envelope', async () => {
    const failing: any = {
      createSession: async (caps: any) => (created.push(caps), {protocol: 'W3C', error: new Error('xcuitest failed')}),
    };
    const res: any = await plugin.createSession(noNext, failing, caps());
    assert.equal(res.error.message, 'xcuitest failed');
    assert.deepEqual(await plugin.getContexts(async () => ['NATIVE_APP']), ['NATIVE_APP']);
    await assert.rejects(FakeApp.fromArgs(launchArgs()).connect(), 'the port is closed');
  });

  it('stops the ws server when the driver throws', async () => {
    const failing: any = {createSession: async (caps: any) => (created.push(caps), Promise.reject(new Error('boom')))};
    await assert.rejects(plugin.createSession(noNext, failing, caps()), /boom/);
    await assert.rejects(FakeApp.fromArgs(launchArgs()).connect());
  });

  it('refuses the session when any candidate udid is a real device', async () => {
    plugin.simulator = (udid: string) => udid === 'SIM';
    await assert.rejects(
      plugin.createSession(noNext, driver, {
        alwaysMatch: {'appium:detox': true},
        firstMatch: [{'appium:udid': 'SIM'}, {'appium:udid': 'REAL'}],
      }),
      /real devices/,
    );
    assert.deepEqual(created, []);
  });

  it('lists DETOX and switches to it once the app is ready', async () => {
    await plugin.createSession(noNext, driver, caps());
    assert.deepEqual(await plugin.getContexts(async () => ['NATIVE_APP']), ['NATIVE_APP', 'DETOX']);
    assert.equal(await plugin.getCurrentContext(async () => 'NATIVE_APP'), 'NATIVE_APP');

    const app = FakeApp.fromArgs(launchArgs());
    await app.connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    assert.equal(await plugin.getCurrentContext(noNext), 'DETOX');
    assert.equal(await plugin.getPageSource(noNext), '<UIWindow/>');
    assert.deepEqual(await plugin.detoxStatus(noNext, driver), {app_status: 'idle'});

    assert.equal(await plugin.setContext(async () => 'native', driver, 'NATIVE_APP'), 'native');
    assert.equal(await plugin.getPageSource(async () => '<native/>'), '<native/>');
    await assert.rejects(plugin.detoxStatus(noNext, driver), /Switch to the DETOX context/);
  });

  it('fails the context switch (not the session) when the app does not connect', async () => {
    await plugin.createSession(noNext, driver, caps());
    await assert.rejects(plugin.setContext(noNext, driver, 'DETOX'), /did not connect/);
    // the session stays usable and the switch can be retried
    const app = FakeApp.fromArgs(launchArgs());
    await app.connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    assert.equal(await plugin.getCurrentContext(noNext), 'DETOX');
  });

  it('applies the initial sync settings on first connect', async () => {
    await plugin.createSession(
      noNext,
      driver,
      caps({connectTimeout: 300, syncSettings: {maxTimerWait: 1500, disabled: false}}),
    );
    const app = FakeApp.fromArgs(launchArgs());
    await app.connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    const sync = app.received.find((m) => m.type === 'setSyncSettings');
    assert.deepEqual(sync.params, {maxTimerWait: 1500, disabled: false});
  });

  it('forwards the reactNativeReload message', async () => {
    await plugin.createSession(noNext, driver, caps());
    const app = FakeApp.fromArgs(launchArgs());
    await app.connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    await plugin.detoxReloadReactNative(noNext, driver);
    assert.ok(app.received.some((m) => m.type === 'reactNativeReload' && m.messageId === -1000));
  });
  it('stays in DETOX when the driver rejects a switch to an unknown context', async () => {
    await plugin.createSession(noNext, driver, caps());
    await FakeApp.fromArgs(launchArgs()).connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    await assert.rejects(
      plugin.setContext(async () => Promise.reject(new Error('no such context')), driver, 'BOGUS'),
      /no such context/,
    );
    assert.equal(await plugin.getCurrentContext(noNext), 'DETOX');
  });

  it('waits for a relaunched app and applies the sync settings again', async () => {
    await plugin.createSession(noNext, driver, caps({connectTimeout: 1000, syncSettings: {disabled: true}}));
    const first = FakeApp.fromArgs(launchArgs());
    await first.connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    first.disconnect();
    while ((plugin as any)._detox.isAppConnected) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const second = FakeApp.fromArgs(launchArgs());
    const source = plugin.getPageSource(noNext);
    await second.connect();
    assert.equal(await source, '<UIWindow/>');
    assert.ok(second.received.some((m) => m.type === 'isReady'));
    assert.deepEqual(second.received.find((m) => m.type === 'setSyncSettings')?.params, {disabled: true});
  });
  it('routes mobile: extension commands to the mixed-in commands', async () => {
    await plugin.createSession(noNext, driver, caps());
    await FakeApp.fromArgs(launchArgs()).connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    assert.deepEqual(await plugin.execute(noNext, driver, 'mobile: detoxStatus', [{}]), {app_status: 'idle'});
    assert.equal(await plugin.execute(noNext, driver, 'mobile: detoxReloadReactNative', [{}]), null);
    assert.equal(await plugin.execute(async () => 'passed on', driver, 'mobile: unknown', [{}]), 'passed on');
  });
});
