import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {errors} from 'appium/driver.js';

import {FakeApp} from './fake-app.js';
import {FRAMEWORK, TestPlugin} from './test-plugin.js';

describe('DetoxXcuitestPlugin', () => {
  let plugin: TestPlugin;
  let created: any[];
  const driver: any = {};
  const ok = () => ({protocol: 'W3C', value: ['sid', {}, 'W3C']});
  // Mimics Appium: next() runs the driver's createSession with the same (possibly patched in place) caps object
  const create = (c: any, result: () => unknown = ok) =>
    plugin.createSession(async () => (created.push(structuredClone(c)), result()), driver, c);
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
    await create(caps());
    const forwarded = created[0].alwaysMatch;
    assert.equal('appium:detox' in forwarded, false);
    const {args, env} = forwarded['appium:processArguments'];
    assert.equal(args[0], '-detoxServer');
    assert.match(args[1], /^ws:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(env.DYLD_INSERT_LIBRARIES, FRAMEWORK);
    assert.equal(env.GULGeneratedClassDisposeDisabled, 'YES');
    // Detox would dump the view hierarchy on every failed poll of an implicit wait
    assert.deepEqual(args.slice(-2), ['-detoxDisableHierarchyDump', 'YES']);
  });

  it('lets later plugins in the chain handle createSession (patched caps reach next)', async () => {
    const order: string[] = [];
    const second = new TestPlugin('second');
    (second as any).createSession = async (next: () => Promise<unknown>, _d: unknown, c: any) => {
      order.push(`second saw ${c.alwaysMatch['appium:processArguments'].args[0]}`);
      return await next();
    };
    const c: any = caps();
    const chain = async () => (created.push(structuredClone(c)), ok());
    const res: any = await plugin.createSession(() => (second as any).createSession(chain, driver, c), driver, c);
    assert.deepEqual(res.value, ['sid', {}, 'W3C']);
    assert.deepEqual(order, ['second saw -detoxServer']);
    assert.equal('appium:detox' in c.alwaysMatch, false);
  });

  it('keeps launch arguments given as a JSON string', async () => {
    await create(caps(true, {'appium:processArguments': JSON.stringify({args: ['-a'], env: {A: '1'}})}));
    const {args, env} = created[0].alwaysMatch['appium:processArguments'];
    assert.equal(args[0], '-a');
    assert.equal(args[1], '-detoxServer');
    assert.equal(env.A, '1');
    assert.equal(env.DYLD_INSERT_LIBRARIES, FRAMEWORK);
  });

  it('merges into each firstMatch candidate when alwaysMatch requests Detox', async () => {
    await create({
      alwaysMatch: {platformName: 'iOS', 'appium:detox': true},
      firstMatch: [{'appium:processArguments': {args: ['-x']}}, {}],
    });
    const {alwaysMatch, firstMatch} = created[0];
    assert.equal('appium:processArguments' in alwaysMatch, false);
    assert.equal(firstMatch[0]['appium:processArguments'].args[0], '-x');
    assert.equal(firstMatch[0]['appium:processArguments'].args[1], '-detoxServer');
    assert.equal(firstMatch[1]['appium:processArguments'].args[0], '-detoxServer');
  });

  it('refuses real devices before creating anything', async () => {
    plugin.simulator = false;
    await assert.rejects(create(caps(true, {'appium:udid': '00008030-000A49391460202E'})), /real devices/);
    assert.deepEqual(created, []);
  });

  it('stops the ws server when the driver returns an error envelope', async () => {
    const res: any = await create(caps(), () => ({protocol: 'W3C', error: new Error('xcuitest failed')}));
    assert.equal(res.error.message, 'xcuitest failed');
    assert.deepEqual(await plugin.getContexts(async () => ['NATIVE_APP']), ['NATIVE_APP']);
    await assert.rejects(FakeApp.fromArgs(launchArgs()).connect(), 'the port is closed');
  });

  it('stops the ws server when the driver throws', async () => {
    await assert.rejects(
      create(caps(), () => Promise.reject(new Error('boom'))),
      /boom/,
    );
    await assert.rejects(FakeApp.fromArgs(launchArgs()).connect());
  });

  it('refuses the session when any candidate udid is a real device', async () => {
    plugin.simulator = (udid: string) => udid === 'SIM';
    await assert.rejects(
      create({
        alwaysMatch: {'appium:detox': true},
        firstMatch: [{'appium:udid': 'SIM'}, {'appium:udid': 'REAL'}],
      }),
      /real devices/,
    );
    assert.deepEqual(created, []);
  });

  it('lists DETOX and switches to it once the app is ready', async () => {
    await create(caps());
    assert.deepEqual(await plugin.getContexts(async () => ['NATIVE_APP']), ['NATIVE_APP', 'DETOX']);
    assert.equal(await plugin.getCurrentContext(async () => 'NATIVE_APP'), 'NATIVE_APP');

    const app = FakeApp.fromArgs(launchArgs());
    await app.connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    assert.equal(await plugin.getCurrentContext(noNext), 'DETOX');
    assert.match(await plugin.getPageSource(noNext), /<UIWindow alpha="1.0" class="UIWindow" height="2" width="1" \/>/);
    assert.deepEqual(await plugin.detoxStatus(noNext, driver), {app_status: 'idle'});

    assert.equal(await plugin.setContext(async () => 'native', driver, 'NATIVE_APP'), 'native');
    assert.equal(await plugin.getPageSource(async () => '<native/>'), '<native/>');
    await assert.rejects(plugin.detoxStatus(noNext, driver), /Switch to the DETOX context/);
  });

  it('refuses DETOX while XCUITest is in another context, such as a web view', async () => {
    await create(caps());
    await FakeApp.fromArgs(launchArgs()).connect();
    driver.getCurrentContext = async () => 'WEBVIEW_1';
    await assert.rejects(plugin.setContext(noNext, driver, 'DETOX'), errors.InvalidContextError);
    assert.equal(await plugin.getCurrentContext(async () => 'WEBVIEW_1'), 'WEBVIEW_1');
    driver.getCurrentContext = async () => 'NATIVE_APP';
    await plugin.setContext(noNext, driver, 'DETOX');
    assert.equal(await plugin.getCurrentContext(noNext), 'DETOX');
    delete driver.getCurrentContext;
  });

  it('fails the context switch (not the session) when the app does not connect', async () => {
    await create(caps());
    await assert.rejects(plugin.setContext(noNext, driver, 'DETOX'), /did not connect/);
    // the session stays usable and the switch can be retried
    const app = FakeApp.fromArgs(launchArgs());
    await app.connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    assert.equal(await plugin.getCurrentContext(noNext), 'DETOX');
  });

  it('applies the initial sync settings on first connect', async () => {
    await create(caps({connectTimeout: 300, syncSettings: {maxTimerWait: 1500, disabled: false}}));
    const app = FakeApp.fromArgs(launchArgs());
    await app.connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    const sync = app.received.find((m) => m.type === 'setSyncSettings');
    assert.deepEqual(sync.params, {maxTimerWait: 1500, disabled: false});
  });

  it('forwards the reactNativeReload message', async () => {
    await create(caps());
    const app = FakeApp.fromArgs(launchArgs());
    await app.connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    await plugin.detoxReloadReactNative(noNext, driver);
    assert.ok(app.received.some((m) => m.type === 'reactNativeReload' && m.messageId === -1000));
  });
  it('stays in DETOX when the driver rejects a switch to an unknown context', async () => {
    await create(caps());
    await FakeApp.fromArgs(launchArgs()).connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    await assert.rejects(
      plugin.setContext(async () => Promise.reject(new Error('no such context')), driver, 'BOGUS'),
      /no such context/,
    );
    assert.equal(await plugin.getCurrentContext(noNext), 'DETOX');
  });

  it('waits for a relaunched app and applies the sync settings again', async () => {
    await create(caps({connectTimeout: 1000, syncSettings: {disabled: true}}));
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
    assert.match(await source, /<UIWindow /);
    assert.ok(second.received.some((m) => m.type === 'isReady'));
    assert.deepEqual(second.received.find((m) => m.type === 'setSyncSettings')?.params, {disabled: true});
  });
  it('routes mobile: extension commands to the mixed-in commands', async () => {
    await create(caps());
    await FakeApp.fromArgs(launchArgs()).connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    assert.deepEqual(await plugin.execute(noNext, driver, 'mobile: detoxStatus', [{}]), {app_status: 'idle'});
    assert.equal(await plugin.execute(noNext, driver, 'mobile: detoxReloadReactNative', [{}]), null);
    assert.equal(await plugin.execute(async () => 'passed on', driver, 'mobile: unknown', [{}]), 'passed on');
  });
});
