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
const ID = 'element-6066-11e4-a52e-4f735466cecf';

const finger = (...actions: any[]) => ({type: 'pointer', id: 'finger', parameters: {pointerType: 'touch'}, actions});
const move = (origin: unknown, x = 0, y = 0) => ({type: 'pointerMove', duration: 0, origin, x, y});

describe('DetoxXcuitestPlugin W3C Actions', () => {
  let plugin: TestPlugin;
  let elements: FakeElement[];
  let app: FakeApp;
  let button: unknown;
  let other: unknown;
  let performed: any[][];
  let driver: any;

  beforeEach(async () => {
    performed = [];
    driver = {
      implicitWaitMs: 0,
      getWindowSize: async () => ({width: 400, height: 800}),
      performActions: async (actions: any[]) => {
        performed.push(actions);
      },
    };
    plugin = new TestPlugin('detox-xcuitest');
    elements = [
      {identifier: 'button', type: 'UIButton', frame: {x: 10, y: 20, width: 100, height: 40}},
      {identifier: 'other', type: 'UIView', frame: {x: 200, y: 300, width: 50, height: 60}},
      {identifier: 'partial', type: 'UIView', frame: {x: 300, y: 700, width: 200, height: 200}},
      {identifier: 'edge', type: 'UIView', frame: {x: 399, y: 100, width: 100, height: 50}},
      {identifier: 'away', type: 'UIView', frame: {x: 0, y: 900, width: 50, height: 60}},
    ];
    const args: any = {alwaysMatch: {'appium:detox': {connectTimeout: 500}}};
    await plugin.createSession(async () => ({value: ['sid', {}, 'W3C']}), driver, args);
    app = FakeApp.fromArgs(args.alwaysMatch['appium:processArguments'].args, elementsReply(elements, defaultReply));
    await app.connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    button = await plugin.findElement(noNext, driver, 'id', 'button');
    other = await plugin.findElement(noNext, driver, 'id', 'other');
  });
  afterEach(async () => {
    await plugin.deleteSession(async () => null);
  });

  it('passes actions without an element origin to the driver, and everything outside DETOX', async () => {
    const viewport = [finger(move('viewport', 5, 5), {type: 'pointerDown', button: 0}, {type: 'pointerUp', button: 0})];
    for (const actions of [viewport, [finger(move('pointer', 1, 1))], []]) {
      assert.equal(await plugin.performActions(async () => 'native', driver, actions), 'native');
    }
    await plugin.setContext(async () => null, driver, 'NATIVE_APP');
    assert.equal(await plugin.performActions(async () => 'native', driver, [finger(move(button))]), 'native');
    assert.deepEqual(performed, []);
  });

  it('moves from the center of the element, as viewport coordinates, and keeps the rest of the actions', async () => {
    const down = {type: 'pointerDown', button: 0};
    const actions = [
      {type: 'key', id: 'keys', actions: [{type: 'pause', duration: 0}]},
      finger(move(button, 10, -5), down, {type: 'pause', duration: 800}, {type: 'pointerUp', button: 0}),
    ];
    const before = structuredClone(actions);
    assert.equal(await plugin.performActions(noNext, driver, actions), null);
    // 100 x 40 element at (10, 20): center (60, 40)
    assert.deepEqual(performed, [
      [
        actions[0],
        finger(
          {type: 'pointerMove', duration: 0, origin: 'viewport', x: 70, y: 35},
          down,
          {type: 'pause', duration: 800},
          {type: 'pointerUp', button: 0},
        ),
      ],
    ]);
    assert.deepEqual(actions, before);
  });

  it('translates every element in the sequences, as in a drag or a pinch, and reads each element once', async () => {
    const readsBefore = app.received.filter((m) => m.params?.action === 'getAttributes').length;
    const wrapped = (el: any) => ({[ID]: util.unwrapElement(el)});
    const drag = finger(
      move(wrapped(button)),
      {type: 'pointerDown', button: 0},
      {...move(wrapped(other), 1, 2), duration: 300},
      move(wrapped(button), 0.4, 0),
      {type: 'pointerUp', button: 0},
    );
    const second = finger(move({ELEMENT: util.unwrapElement(other as any)}, -5, 0), move('viewport', 3, 4));
    await plugin.performActions(noNext, driver, [drag, second]);
    const [[first, pinch]] = performed;
    assert.deepEqual(
      first.actions.filter((a: any) => a.type === 'pointerMove').map((a: any) => [a.origin, a.x, a.y, a.duration]),
      [
        ['viewport', 60, 40, 0],
        ['viewport', 226, 332, 300],
        ['viewport', 60, 40, 0],
      ],
    );
    assert.deepEqual(
      pinch.actions.map((a: any) => [a.origin, a.x, a.y]),
      [
        ['viewport', 220, 330],
        ['viewport', 3, 4],
      ],
    );
    const reads = app.received.filter((m) => m.params?.action === 'getAttributes').length;
    assert.equal(reads - readsBefore, 2);
  });

  it('aims at the center of the visible part of an element, and refuses one that is off the screen', async () => {
    const partial = await plugin.findElement(noNext, driver, 'id', 'partial');
    await plugin.performActions(noNext, driver, [finger(move(partial, 1, 0))]);
    // Visible part: x 300-400, y 700-800
    assert.deepEqual(
      performed[0][0].actions.map((a: any) => [a.origin, a.x, a.y]),
      [['viewport', 351, 750]],
    );
    // Only x = 399 of this one is visible: the center is floored, not rounded up past the edge
    const edge = await plugin.findElement(noNext, driver, 'id', 'edge');
    await plugin.performActions(noNext, driver, [finger(move(edge))]);
    assert.deepEqual(
      performed[1][0].actions.map((a: any) => [a.x, a.y]),
      [[399, 125]],
    );
    const away = await plugin.findElement(noNext, driver, 'id', 'away');
    await assert.rejects(
      plugin.performActions(noNext, driver, [finger(move(away))]),
      errors.MoveTargetOutOfBoundsError,
    );
    assert.equal(performed.length, 2);
  });

  it('passes on the failure of the driver', async () => {
    driver.performActions = async () => {
      throw new errors.InvalidArgumentError('nope');
    };
    await assert.rejects(plugin.performActions(noNext, driver, [finger(move(button))]), errors.InvalidArgumentError);
  });

  it('rejects invalid origins and offsets, and unknown or gone elements, before anything is performed', async () => {
    await assert.rejects(
      plugin.performActions(noNext, driver, [finger(move({other: 1}))]),
      errors.InvalidArgumentError,
    );
    await assert.rejects(
      plugin.performActions(noNext, driver, [finger(move(button, 'left' as any))]),
      errors.InvalidArgumentError,
    );
    await assert.rejects(
      plugin.performActions(noNext, driver, [finger(move({[ID]: 'nope'}))]),
      errors.NoSuchElementError,
    );
    elements.splice(0, 1);
    await assert.rejects(
      plugin.performActions(noNext, driver, [finger(move(button))]),
      errors.StaleElementReferenceError,
    );
    assert.deepEqual(performed, []);
  });
});
