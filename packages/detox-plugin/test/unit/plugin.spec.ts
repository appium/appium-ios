import assert from 'node:assert/strict';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {DetoxXcuitestPlugin} from '../../lib/plugin.js';
import {FakeApp} from './fake-app.js';

class TestPlugin extends DetoxXcuitestPlugin {
  simulator = true;
  protected override async isSimulator(): Promise<boolean> {
    return this.simulator;
  }
}

describe('DetoxXcuitestPlugin', () => {
  let plugin: TestPlugin;
  let frameworkPath: string;
  let created: any[];
  const driver: any = {createSession: async (caps: any) => (created.push(caps), ['sid', {}])};
  const noNext = async () => {
    throw new Error('next() must not be called');
  };

  beforeEach(async () => {
    plugin = new TestPlugin('detox-xcuitest');
    created = [];
    frameworkPath = path.join(await mkdtemp(path.join(tmpdir(), 'detox-fw-')), 'Detox');
    await writeFile(frameworkPath, 'binary');
  });
  afterEach(async () => {
    await plugin.deleteSession(async () => null);
  });

  const caps = (detox: unknown = {frameworkPath, connectTimeout: 300}, extra: Record<string, any> = {}) => ({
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
    assert.equal(env.DYLD_INSERT_LIBRARIES, frameworkPath);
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

  it('stops the ws server when the driver fails to create the session', async () => {
    const failing: any = {createSession: async () => Promise.reject(new Error('xcuitest failed'))};
    await assert.rejects(plugin.createSession(noNext, failing, caps()), /xcuitest failed/);
    assert.equal(await plugin.getContexts(async () => ['NATIVE_APP']).then((c) => c.includes('DETOX')), false);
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
      caps({frameworkPath, connectTimeout: 300, syncSettings: {maxTimerWait: 1500, disabled: false}}),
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
});
