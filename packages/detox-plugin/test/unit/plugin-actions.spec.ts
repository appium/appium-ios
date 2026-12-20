import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {errors} from 'appium/driver.js';
import {util} from 'appium/support.js';

import {defaultReply, FakeApp} from './fake-app.js';
import {elementsReply, type FakeElement} from './fake-elements.js';
import {TestPlugin} from './test-plugin.js';

const noNext = async () => {
  throw new Error('next() must not be called');
};

const press = (origin: unknown, ...between: any[]) => [
  {
    type: 'pointer',
    id: 'finger',
    parameters: {pointerType: 'touch'},
    actions: [
      {type: 'pointerMove', duration: 0, origin, x: 0, y: 0},
      {type: 'pointerDown', button: 0},
      ...between,
      {type: 'pointerUp', button: 0},
    ],
  },
];

describe('DetoxXcuitestPlugin W3C Actions', () => {
  let plugin: TestPlugin;
  let elements: FakeElement[];
  let app: FakeApp;
  let button: unknown;
  const driver: any = {implicitWaitMs: 0};
  const invoked = (action: string) => app.received.filter((m) => m.params?.action === action).map((m) => m.params);

  beforeEach(async () => {
    plugin = new TestPlugin('detox-xcuitest');
    elements = [{identifier: 'button', type: 'UIButton', frame: {x: 10, y: 20, width: 100, height: 40}}];
    const args: any = {alwaysMatch: {'appium:detox': {connectTimeout: 500}}};
    await plugin.createSession(async () => ({value: ['sid', {}, 'W3C']}), driver, args);
    app = FakeApp.fromArgs(args.alwaysMatch['appium:processArguments'].args, elementsReply(elements, defaultReply));
    await app.connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    button = await plugin.findElement(noNext, driver, 'id', 'button');
  });
  afterEach(async () => {
    await plugin.deleteSession(async () => null);
  });

  it('passes actions without an element origin to the driver, and everything outside DETOX', async () => {
    const viewport = press('viewport');
    assert.equal(await plugin.performActions(async () => 'native', driver, viewport), 'native');
    assert.equal(await plugin.performActions(async () => 'native', driver, []), 'native');
    await plugin.setContext(async () => null, driver, 'NATIVE_APP');
    assert.equal(await plugin.performActions(async () => 'native', driver, press(button)), 'native');
  });

  it('taps the element at its center for a press without a pause', async () => {
    assert.equal(await plugin.performActions(noNext, driver, press(button)), null);
    assert.equal(invoked('tap').length, 1);
    // 100 x 40 element, Detox's point is from the top-left corner
    assert.deepEqual(invoked('tap')[0].params, [{x: 50, y: 20}]);
  });

  it('takes a press as a long press from 500 ms on, and a shorter one as a tap', async () => {
    await plugin.performActions(noNext, driver, press(button, {type: 'pause', duration: 499}));
    assert.equal(invoked('tap').length, 1);
    assert.equal(invoked('longPress').length, 0);
    await plugin.performActions(noNext, driver, press(button, {type: 'pause', duration: 500}));
    assert.equal(invoked('tap').length, 1);
    assert.deepEqual(invoked('longPress')[0].params, [{x: 50, y: 20}, 500]);
  });

  it('taps at an offset from the center, in the element coordinates Detox takes', async () => {
    const actions = press(button, {type: 'pause', duration: 100});
    (actions[0].actions[0] as any).x = 10;
    (actions[0].actions[0] as any).y = -5;
    await plugin.performActions(noNext, driver, actions);
    // 100 x 40 element: center (50, 20)
    assert.deepEqual(invoked('tap')[0].params, [{x: 60, y: 15}]);
  });

  it('long-presses for the pause between down and up', async () => {
    await plugin.performActions(noNext, driver, press(button, {type: 'pause', duration: 1500}));
    assert.deepEqual(invoked('longPress')[0].params, [{x: 50, y: 20}, 1500]);
    const offset = press(button, {type: 'pause', duration: 300}, {type: 'pause', duration: 300});
    (offset[0].actions[0] as any).x = 4;
    await plugin.performActions(noNext, driver, offset);
    assert.deepEqual(invoked('longPress')[1].params, [{x: 54, y: 20}, 600]);
    assert.equal(invoked('tap').length, 0);
  });

  it('waits for the pauses and the move before and after the press, and takes a legacy element object', async () => {
    const actions = press({ELEMENT: util.unwrapElement(button as any)});
    actions[0].actions.unshift({type: 'pause', duration: 100});
    (actions[0].actions[1] as any).duration = 100;
    actions[0].actions.push({type: 'pause', duration: 100});
    const start = performance.now();
    await plugin.performActions(noNext, driver, actions);
    assert.ok(performance.now() - start >= 280);
    assert.equal(invoked('tap').length, 1);
    assert.equal(invoked('longPress').length, 0);
  });

  it('ignores the sources of only pauses that Selenium ActionChains sends along', async () => {
    const idle = (type: string) => ({type, id: `${type}-1`, actions: [{type: 'pause', duration: 0}]});
    const chains = [idle('key'), ...press(button, {type: 'pause', duration: 1000}), idle('wheel'), idle('none')];
    await plugin.performActions(noNext, driver, chains);
    assert.equal(invoked('longPress').length, 1);
    await plugin.performActions(noNext, driver, [idle('key'), ...press(button)]);
    assert.equal(invoked('tap').length, 1);
  });

  it('refuses element actions it cannot translate, without touching the app', async () => {
    const drag = press(button, {type: 'pointerMove', duration: 200, origin: 'viewport', x: 0, y: 200});
    const twoSources = [...press(button), ...press(button)];
    const key = [{type: 'key', id: 'k', actions: [{type: 'keyDown', value: 'a'}]}, ...press(button)];
    const pen = press(button);
    pen[0].parameters.pointerType = 'pen';
    const right = press(button);
    (right[0].actions[1] as any).button = 2;
    const doubleTap = press(button, {type: 'pointerUp', button: 0}, {type: 'pointerDown', button: 0});
    for (const actions of [drag, twoSources, key, pen, right, doubleTap]) {
      await assert.rejects(plugin.performActions(noNext, driver, actions), errors.UnsupportedOperationError);
    }
    assert.equal(invoked('tap').length + invoked('longPress').length, 0);
  });

  it('rejects invalid values and unknown elements', async () => {
    const badOffset = press(button);
    (badOffset[0].actions[0] as any).x = 'left';
    await assert.rejects(plugin.performActions(noNext, driver, badOffset), errors.InvalidArgumentError);
    await assert.rejects(
      plugin.performActions(noNext, driver, press(button, {type: 'pause', duration: -1})),
      errors.InvalidArgumentError,
    );
    const holds = [[{type: 'pause', duration: 30_001}], Array(2).fill({type: 'pause', duration: 20_000})];
    for (const pauses of holds) {
      await assert.rejects(
        plugin.performActions(noNext, driver, press(button, ...pauses)),
        errors.InvalidArgumentError,
      );
    }
    const slow = press(button);
    (slow[0].actions[0] as any).duration = 1e9;
    await assert.rejects(plugin.performActions(noNext, driver, slow), errors.InvalidArgumentError);
    assert.equal(invoked('tap').length + invoked('longPress').length, 0);
    await assert.rejects(plugin.performActions(noNext, driver, press({other: 1})), errors.InvalidArgumentError);
    await assert.rejects(
      plugin.performActions(noNext, driver, press({'element-6066-11e4-a52e-4f735466cecf': 'nope'})),
      errors.NoSuchElementError,
    );
  });
});
