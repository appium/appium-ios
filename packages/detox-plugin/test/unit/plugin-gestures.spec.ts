import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {errors} from 'appium/driver.js';
import {util} from 'appium/support.js';

import {defaultReply, FakeApp} from './fake-app.js';
import {elementsReply, type FakeElement} from './fake-elements.js';
import {TestPlugin} from './test-plugin.js';

const idOf = (el: any) => util.unwrapElement(el) as string;
const noNext = async () => {
  throw new Error('next() must not be called');
};

describe('DetoxXcuitestPlugin gestures', () => {
  let plugin: TestPlugin;
  let elements: FakeElement[];
  let app: FakeApp;
  let list: string;
  const driver: any = {implicitWaitMs: 0};
  const run = async (name: string, args: Record<string, unknown>) =>
    await plugin.execute(noNext, driver, `mobile: ${name}`, [{elementId: list, ...args}]);
  const lastInvoke = (action: string) => app.received.filter((m) => m.params?.action === action).at(-1).params;

  beforeEach(async () => {
    plugin = new TestPlugin('detox-xcuitest');
    elements = [
      {identifier: 'list', type: 'UIScrollView', enabled: true, visible: true},
      {identifier: 'off', type: 'UIButton', enabled: false, visible: true},
    ];
    const args: any = {alwaysMatch: {'appium:detox': {connectTimeout: 500}}};
    await plugin.createSession(async () => ({value: ['sid', {}, 'W3C']}), driver, args);
    app = FakeApp.fromArgs(args.alwaysMatch['appium:processArguments'].args, elementsReply(elements, defaultReply));
    await app.connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    list = idOf(await plugin.findElement(noNext, driver, 'id', 'list'));
  });
  afterEach(async () => {
    await plugin.deleteSession(async () => null);
  });

  it('swipes with Detox defaults, and passes an unset value as null', async () => {
    assert.equal(await run('detoxSwipe', {direction: 'left'}), null);
    assert.deepEqual(lastInvoke('swipe').params, ['left', 'fast', 0.75, null, null]);
    await run('detoxSwipe', {direction: 'up', speed: 'slow', offset: 0.5, startX: 0.1, startY: 0.9});
    assert.deepEqual(lastInvoke('swipe').params, ['up', 'slow', 0.5, 0.1, 0.9]);
    assert.equal(lastInvoke('swipe').atIndex, 0);
  });

  it('scrolls by pixels and to an edge', async () => {
    await run('detoxScroll', {pixels: 200});
    assert.deepEqual(lastInvoke('scroll').params, [200, 'down', null, null]);
    await run('detoxScroll', {pixels: 50, direction: 'right', startX: 0.5, startY: 0.5});
    assert.deepEqual(lastInvoke('scroll').params, [50, 'right', 0.5, 0.5]);
    await run('detoxScrollTo', {edge: 'bottom'});
    assert.deepEqual(lastInvoke('scrollTo').params, ['bottom', null, null]);
  });

  it('long-presses, multi-taps and pinches', async () => {
    await run('detoxLongPress', {});
    assert.deepEqual(lastInvoke('longPress').params, [null, null]);
    await run('detoxLongPress', {duration: 1500, x: 10, y: 20});
    assert.deepEqual(lastInvoke('longPress').params, [{x: 10, y: 20}, 1500]);
    await run('detoxMultiTap', {times: 2});
    assert.deepEqual(lastInvoke('multiTap').params, [2]);
    await run('detoxPinch', {scale: 0.5});
    assert.deepEqual(lastInvoke('pinch').params, [0.5, 'fast', 0]);
    await run('detoxPinch', {scale: 2, speed: 'slow', angle: 1.5});
    assert.deepEqual(lastInvoke('pinch').params, [2, 'slow', 1.5]);
  });

  it('taps at a point, adjusts sliders and sets pickers', async () => {
    await run('detoxTap', {x: 10, y: 20});
    assert.deepEqual(lastInvoke('tap').params, [{x: 10, y: 20}]);
    await run('detoxAdjustSlider', {position: 0.25});
    assert.deepEqual(lastInvoke('adjustSliderToPosition').params, [0.25]);
    await run('detoxSetPickerColumn', {column: 1, value: 'Blue'});
    assert.deepEqual(lastInvoke('setColumnToValue').params, [1, 'Blue']);
    await run('detoxSetDatePicker', {date: '2019-02-01T09:00:00.000Z'});
    assert.deepEqual(lastInvoke('setDatePickerDate').params, ['2019-02-01T09:00:00Z', 'ISO8601']);
    await run('detoxSetDatePicker', {date: '2019-02-01T09:00:00.123456Z'});
    assert.deepEqual(lastInvoke('setDatePickerDate').params, ['2019-02-01T09:00:00Z', 'ISO8601']);
    await run('detoxSetDatePicker', {date: '2024-02-29T09:00:00+02:00'});
    assert.deepEqual(lastInvoke('setDatePickerDate').params, ['2024-02-29T09:00:00+02:00', 'ISO8601']);
  });

  it('pinches with an angle and replaces text', async () => {
    await run('detoxPinchWithAngle', {direction: 'inward'});
    assert.deepEqual(lastInvoke('pinchWithAngle').params, ['inward', 'slow', 0]);
    await run('detoxPinchWithAngle', {direction: 'outward', speed: 'fast', angle: null});
    assert.deepEqual(lastInvoke('pinchWithAngle').params, ['outward', 'fast', 0]);
    await run('detoxPinchWithAngle', {direction: 'outward', angle: 0.5});
    assert.deepEqual(lastInvoke('pinchWithAngle').params, ['outward', 'slow', 0.5]);
    await run('detoxTapKey', {key: 'return'});
    assert.equal(lastInvoke('tapReturnKey').params, undefined);
    await run('detoxTapKey', {key: 'backspace'});
    assert.equal(lastInvoke('tapBackspaceKey').params, undefined);
    await run('detoxReplaceText', {text: 'hello'});
    assert.deepEqual(lastInvoke('replaceText').params, ['hello']);
    await run('detoxReplaceText', {text: ''});
    assert.deepEqual(lastInvoke('replaceText').params, ['']);
  });

  it('long-presses and drags onto a target element', async () => {
    const off = idOf(await plugin.findElement(noNext, driver, 'id', 'off'));
    await run('detoxLongPressAndDrag', {targetElementId: off, duration: 800});
    const sent = lastInvoke('longPress');
    assert.deepEqual(sent.params, [800, null, null, null, null, 'fast', 1000]);
    assert.deepEqual(sent.targetElement, {predicate: {type: 'id', value: 'off', isRegex: false}, atIndex: 0});
    await run('detoxLongPressAndDrag', {
      targetElementId: util.wrapElement(off),
      duration: 0,
      startX: 0.1,
      startY: 0.2,
      endX: 0.9,
      endY: 0.8,
      speed: 'slow',
      holdDuration: 0,
    });
    assert.deepEqual(lastInvoke('longPress').params, [0, 0.1, 0.2, 0.9, 0.8, 'slow', 0]);
  });

  it('drops onto the match of the target locator the id stands for', async () => {
    elements.push(
      {identifier: 'row', type: 'UIButton', enabled: true, visible: true},
      {identifier: 'row', type: 'UIButton', enabled: true, visible: true},
    );
    const rows = (await plugin.findElements(noNext, driver, 'id', 'row')).map(idOf);
    assert.equal(rows.length, 2);
    await run('detoxLongPressAndDrag', {targetElementId: rows[1], duration: 100});
    assert.deepEqual(lastInvoke('longPress').targetElement, {
      predicate: {type: 'id', value: 'row', isRegex: false},
      atIndex: 1,
    });
  });

  it('accepts the element as the W3C object, too', async () => {
    await run('detoxMultiTap', {times: 3, elementId: util.wrapElement(list)});
    assert.deepEqual(lastInvoke('multiTap').params, [3]);
  });

  it('treats null like an unset optional argument', async () => {
    await run('detoxLongPress', {duration: null, x: null, y: null});
    assert.deepEqual(lastInvoke('longPress').params, [null, null]);
    await run('detoxPinch', {scale: 0.8, angle: null});
    assert.deepEqual(lastInvoke('pinch').params, [0.8, 'fast', 0]);
    await run('detoxSwipe', {direction: 'up', speed: null, offset: null, startX: null, startY: null});
    assert.deepEqual(lastInvoke('swipe').params, ['up', 'fast', 0.75, null, null]);
  });

  it('rejects invalid arguments before anything reaches the app', async () => {
    const before = app.received.length;
    const bad: [string, Record<string, unknown>][] = [
      ['detoxSwipe', {direction: 'sideways'}],
      ['detoxSwipe', {direction: 'up', speed: 'warp'}],
      ['detoxSwipe', {direction: 'up', offset: 1.5}],
      ['detoxSwipe', {direction: 'up', startX: '0.5'}],
      ['detoxScroll', {pixels: 'many'}],
      ['detoxScroll', {pixels: 10, direction: 'top'}],
      ['detoxScrollTo', {edge: 'up'}],
      ['detoxLongPress', {x: 1}],
      ['detoxLongPress', {duration: -1}],
      ['detoxLongPress', {duration: 30_001}],
      ['detoxMultiTap', {times: 0}],
      ['detoxMultiTap', {times: 1.5}],
      ['detoxPinch', {scale: 0}],
      ['detoxPinch', {scale: 1, speed: 'medium'}],
      ['detoxPinchWithAngle', {direction: 'sideways'}],
      ['detoxPinchWithAngle', {direction: 'inward', speed: 'medium'}],
      ['detoxPinchWithAngle', {direction: 'inward', angle: 'x'}],
      ['detoxReplaceText', {text: 5}],
      ['detoxTapKey', {key: 'enter'}],
      ['detoxTapKey', {key: 'toString'}],
      ['detoxTap', {x: 1}],
      ['detoxTap', {x: 1, y: 'a'}],
      ['detoxAdjustSlider', {position: 1.1}],
      ['detoxAdjustSlider', {position: '0.5'}],
      ['detoxSetPickerColumn', {column: -1, value: 'a'}],
      ['detoxSetPickerColumn', {column: 0, value: 5}],
      ['detoxSetDatePicker', {date: ''}],
      ['detoxSetDatePicker', {date: '2026-12-24T09:30:00Zxyz'}],
      ['detoxSetDatePicker', {date: '2026-02-30T09:30:00Z'}],
      ['detoxSetDatePicker', {date: '2027-02-29T09:30:00Z'}],
      ['detoxSetDatePicker', {date: '2026-12-24T24:00:00Z'}],
      ['detoxSetDatePicker', {date: '2026-12-24T09:30Z'}],
      ['detoxSetDatePicker', {date: '2026-12-24T09:30:00'}],
      ['detoxSetPickerColumn', {column: 1e30, value: 'a'}],
      ['detoxSetPickerColumn', {column: 1.5, value: 'a'}],
      ['detoxSetDatePicker', {date: 20190201}],
      ['detoxLongPressAndDrag', {targetElementId: list, duration: -1}],
      ['detoxLongPressAndDrag', {targetElementId: list, duration: 1000, holdDuration: 30_001}],
      ['detoxLongPressAndDrag', {targetElementId: list, duration: 100, speed: 'warp'}],
      ['detoxLongPressAndDrag', {targetElementId: list, duration: 100, endX: 2}],
      ['detoxLongPressAndDrag', {targetElementId: {}, duration: 100}],
      ['detoxMultiTap', {times: 2, elementId: {}}],
      ['detoxMultiTap', {times: 2, elementId: 42}],
      ['detoxMultiTap', {times: 2, elementId: ''}],
    ];
    for (const [name, args] of bad) {
      await assert.rejects(run(name, args), errors.InvalidArgumentError, `${name} ${JSON.stringify(args)}`);
    }
    assert.equal(app.received.length, before);
  });

  it('refuses an element id that was not issued in DETOX', async () => {
    await assert.rejects(run('detoxMultiTap', {times: 2, elementId: 'native-id'}), errors.NoSuchElementError);
  });

  it('maps Detox failures to W3C errors', async () => {
    const off = idOf(await plugin.findElement(noNext, driver, 'id', 'off'));
    await assert.rejects(run('detoxMultiTap', {times: 2, elementId: off}), errors.ElementNotInteractableError);
    elements.shift();
    await assert.rejects(run('detoxSwipe', {direction: 'up'}), errors.StaleElementReferenceError);
  });

  it('is only available in the DETOX context', async () => {
    await plugin.setContext(async () => null, driver, 'NATIVE_APP');
    await assert.rejects(run('detoxSwipe', {direction: 'up'}), errors.InvalidContextError);
    // An id the DETOX registry does not know (e.g. a native one) is still a context error
    await assert.rejects(run('detoxMultiTap', {times: 2, elementId: 'native-id'}), errors.InvalidContextError);
  });
});
