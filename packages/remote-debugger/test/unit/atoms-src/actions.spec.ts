import assert from 'node:assert/strict';
import {beforeEach, describe, it} from 'node:test';

import {errors} from '@appium/base-driver';
import type {Page} from 'playwright-core';

import {getScriptForAtom} from '../../../lib/atoms.js';
import {convertJavascriptEvaluationResult} from '../../../lib/utils/javascript.js';
import {openPage} from '../helpers/webkit.js';

// unscaled, as a scaled page rounds scroll offsets on Linux
const FIXTURE_HTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width"></head>
<body style="margin:0">
  <style>
    .box { width: 100px; height: 40px; display: block }
    #scroller { width: 200px; height: 100px; overflow: auto }
    #scroller div { height: 1000px }
  </style>
  <div id="target" class="box">target</div>
  <input id="input" class="box" />
  <input id="checkbox" type="checkbox" class="box" />
  <a id="link" class="box" href="#followed">link</a>
  <button id="disabled" class="box" disabled>disabled</button>
  <div id="scroller"><div></div></div>
  <div id="host" class="box"></div>
  <iframe id="frame" style="width:200px;height:60px;border:5px solid;padding:3px"
    srcdoc="<body style='margin:0'><button style='width:100px;height:40px'>framed</button></body>"></iframe>
  <div style="height:2000px"></div>
</body></html>`;

const MOUSE_EVENTS = [
  'pointerover',
  'pointerenter',
  'pointerdown',
  'pointermove',
  'pointerup',
  'pointerout',
  'pointerleave',
  'pointercancel',
  'mouseover',
  'mouseenter',
  'mousedown',
  'mousemove',
  'mouseup',
  'click',
  'dblclick',
  'contextmenu',
  'auxclick',
  'touchstart',
  'touchmove',
  'touchend',
  'touchcancel',
];

describe('perform_actions and release_actions atoms', function () {
  let page: Page;

  beforeEach(async function () {
    page = await openPage(FIXTURE_HTML);
    await page.frameLocator('#frame').locator('button').waitFor();
  });

  async function perform(actions: unknown[]): Promise<unknown> {
    return convertJavascriptEvaluationResult(await page.evaluate(await getScriptForAtom('perform_actions', [actions])));
  }

  async function release(): Promise<unknown> {
    return convertJavascriptEvaluationResult(await page.evaluate(await getScriptForAtom('release_actions')));
  }

  /** Records the types of the events which reach `selector` itself. */
  async function record(selector: string, types: string[] = MOUSE_EVENTS): Promise<void> {
    await page.$eval(
      selector,
      (el, eventTypes) => {
        const events: string[] = ((window as any).__events ??= []);
        for (const type of eventTypes) {
          el.addEventListener(type, (e) => e.target === el && events.push(type));
        }
      },
      types,
    );
  }

  const recorded = async (): Promise<string[]> => await page.evaluate(() => (window as any).__events);

  async function center(selector: string): Promise<{x: number; y: number}> {
    const rect = await page.$eval(selector, (el) => el.getBoundingClientRect().toJSON());
    return {x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2)};
  }

  const pointer = (pointerType: string, actions: unknown[], id: string = pointerType) => ({
    type: 'pointer',
    id,
    parameters: {pointerType},
    actions,
  });
  const moveTo = (x: number, y: number, more: object = {}) => ({type: 'pointerMove', x, y, ...more});
  const DOWN = {type: 'pointerDown', button: 0};
  const UP = {type: 'pointerUp', button: 0};
  const tapAt = ({x, y}: {x: number; y: number}, pointerType = 'touch') =>
    pointer(pointerType, [moveTo(x, y), DOWN, UP]);

  const keys = (...actions: [string, string][]) => ({
    type: 'key',
    id: 'keyboard',
    actions: actions.map(([type, value]) => ({type, value})),
  });
  const typed = (text: string) =>
    keys(
      ...Array.from(text).flatMap((ch): [string, string][] => [
        ['keyDown', ch],
        ['keyUp', ch],
      ]),
    );

  it('should click with a mouse', async function () {
    await record('#target');
    await perform([tapAt(await center('#target'), 'mouse')]);
    assert.deepStrictEqual(await recorded(), [
      'pointerover',
      'pointerenter',
      'mouseover',
      'mouseenter',
      'pointermove',
      'mousemove',
      'pointerdown',
      'mousedown',
      'pointerup',
      'mouseup',
      'click',
    ]);
  });

  it('should tap with a finger as mobile Safari does', async function () {
    await record('#target');
    await perform([tapAt(await center('#target'))]);
    assert.deepStrictEqual(await recorded(), [
      'pointerover',
      'pointerenter',
      'pointerdown',
      'touchstart',
      'pointerup',
      'pointerout',
      'pointerleave',
      'touchend',
      'mouseover',
      'mouseenter',
      'mousemove',
      'mousedown',
      'mouseup',
      'click',
    ]);
  });

  it('should run the activation behaviour of clicked elements', async function () {
    await perform([tapAt(await center('#checkbox'))]);
    assert.strictEqual(await page.isChecked('#checkbox'), true);
    await perform([tapAt(await center('#link'), 'mouse')]);
    assert.ok(page.url().endsWith('#followed'));
  });

  it('should focus what is clicked and type there', async function () {
    await page.fill('#input', 'ab');
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await perform([tapAt(await center('#input'))]);
    await perform([typed('cD 😀!')]);
    assert.strictEqual(await page.inputValue('#input'), 'abcD 😀!');
  });

  it('should type the given characters whatever SHIFT is', async function () {
    await page.focus('#input');
    await page.$eval('#input', (el) => {
      const seen: unknown[] = ((window as any).__events = []);
      el.addEventListener('keydown', (e) => {
        const {key, code, shiftKey} = e as KeyboardEvent;
        seen.push([key, code, shiftKey]);
      });
    });
    await perform([keys(['keyDown', '\uE008'], ['keyDown', 'a'], ['keyUp', 'a'], ['keyUp', '\uE008'])]);
    await perform([typed('A')]);
    assert.strictEqual(await page.inputValue('#input'), 'aA');
    assert.deepStrictEqual(await recorded(), [
      // as the `type` atom: the modifier is not set yet on its own keydown
      ['Shift', 'ShiftLeft', false],
      ['a', 'KeyA', true],
      ['A', 'KeyA', false],
    ]);
  });

  it('should edit text and not type shortcuts', async function () {
    await page.focus('#input');
    await perform([typed('ab\uE003')]);
    await perform([keys(['keyDown', '\uE03D'], ['keyDown', 'x'], ['keyUp', 'x'], ['keyUp', '\uE03D'])]);
    assert.strictEqual(await page.inputValue('#input'), 'a');
  });

  it('should keep pressed keys between calls until they are released', async function () {
    await page.focus('#input');
    await record('#input', ['keydown', 'keyup']);
    await perform([keys(['keyDown', '\uE008'])]);
    await perform([keys(['keyDown', 'a'])]);
    assert.deepStrictEqual(await recorded(), ['keydown', 'keydown']);
    await release();
    assert.deepStrictEqual(await recorded(), ['keydown', 'keydown', 'keyup', 'keyup']);
    await release();
    assert.strictEqual((await recorded()).length, 4);
  });

  it('should keep the pointer position between calls', async function () {
    const {x, y} = await center('#target');
    await record('#target', ['click']);
    await perform([pointer('mouse', [moveTo(x - 10, y)])]);
    await perform([pointer('mouse', [moveTo(10, 0, {origin: 'pointer'}), DOWN, UP])]);
    assert.deepStrictEqual(await recorded(), ['click']);
  });

  it('should release a pressed button', async function () {
    await record('#target', ['pointerup', 'mouseup', 'click']);
    const {x, y} = await center('#target');
    await perform([pointer('mouse', [moveTo(x, y), DOWN])]);
    await release();
    assert.deepStrictEqual(await recorded(), ['pointerup', 'mouseup', 'click']);
  });

  it('should not emulate mouse events of a cancelled pointerdown', async function () {
    await record('#target', ['mousedown', 'mouseup', 'click']);
    await page.$eval('#target', (el) => el.addEventListener('pointerdown', (e) => e.preventDefault()));
    await perform([tapAt(await center('#target'), 'mouse')]);
    assert.deepStrictEqual(await recorded(), ['click']);
  });

  it('should double click and open context menus', async function () {
    const {x, y} = await center('#target');
    await record('#target', ['click', 'dblclick', 'contextmenu', 'auxclick']);
    await perform([pointer('mouse', [moveTo(x, y), DOWN, UP, DOWN, UP])]);
    await perform([
      pointer('mouse', [
        {...DOWN, button: 2},
        {...UP, button: 2},
      ]),
    ]);
    assert.deepStrictEqual(await recorded(), ['click', 'click', 'dblclick', 'contextmenu', 'auxclick']);
  });

  it('should not click disabled controls', async function () {
    await record('#disabled', ['pointerdown', 'mousedown', 'click']);
    await perform([tapAt(await center('#disabled'), 'mouse')]);
    assert.deepStrictEqual(await recorded(), ['pointerdown']);
  });

  it('should take time to move', async function () {
    const points = await page.evaluateHandle(() => {
      const xs: number[] = [];
      document.addEventListener('mousemove', (e) => xs.push(e.clientX));
      return xs;
    });
    const start = performance.now();
    await perform([pointer('mouse', [moveTo(10, 10), moveTo(110, 10, {duration: 200})])]);
    assert.ok(performance.now() - start >= 200);
    const xs = await points.jsonValue();
    assert.ok(xs.length > 3, `${xs}`);
    assert.strictEqual(xs.at(-1), 110);
    assert.deepStrictEqual(
      xs,
      xs.toSorted((a, b) => a - b),
    );
  });

  const swipeUp = async (distance: number) => {
    const {x, y} = await center('#scroller');
    return [pointer('touch', [moveTo(x, y), DOWN, moveTo(x, y - distance, {duration: 100}), UP])];
  };
  const scrollTop = async () => await page.$eval('#scroller', (el) => el.scrollTop);

  it('should scroll by a swipe, which cancels the pointer', async function () {
    await record('#scroller > div', ['pointercancel', 'pointerup', 'touchend', 'click']);
    await perform(await swipeUp(50));
    assert.strictEqual(await scrollTop(), 50);
    assert.deepStrictEqual(await recorded(), ['pointercancel', 'touchend']);
  });

  it('should leave a swipe to pages which handle it', async function () {
    await record('#scroller > div', ['pointercancel', 'pointerup', 'click']);
    await page.$eval('#scroller', (el) => ((el as HTMLElement).style.touchAction = 'none'));
    await perform(await swipeUp(50));
    await page.$eval('#scroller', (el) => {
      (el as HTMLElement).style.touchAction = '';
      el.addEventListener('touchmove', (e) => e.preventDefault());
    });
    await perform(await swipeUp(50));
    assert.strictEqual(await scrollTop(), 0);
    assert.deepStrictEqual(await recorded(), ['pointerup', 'pointerup']);
  });

  it('should report all fingers', async function () {
    await page.$eval('#target', (el) => {
      const counts: number[] = ((window as any).__events = []);
      el.addEventListener('touchstart', (e) => counts.push((e as TouchEvent).touches.length));
      el.addEventListener('touchend', (e) => counts.push((e as TouchEvent).touches.length));
    });
    const {x, y} = await center('#target');
    await perform([
      pointer('touch', [moveTo(x - 20, y), DOWN, UP], 'first'),
      pointer('touch', [moveTo(x + 20, y), DOWN, UP], 'second'),
    ]);
    assert.deepStrictEqual(await recorded(), [1, 2, 1, 0]);
  });

  const scroll = (more: object) => ({type: 'wheel', id: 'wheel', actions: [{type: 'scroll', ...more}]});

  it('should scroll by a wheel unless the page prevents it', async function () {
    const {x, y} = await center('#scroller');
    await perform([scroll({x, y, deltaX: 0, deltaY: 101, duration: 60})]);
    assert.strictEqual(await scrollTop(), 101);
    await page.$eval('#scroller', (el) => el.addEventListener('wheel', (e) => e.preventDefault()));
    await perform([scroll({x, y, deltaX: 0, deltaY: 100})]);
    assert.strictEqual(await scrollTop(), 101);
  });

  it('should give the page the deltas of a wheel', async function () {
    await page.$eval('#scroller', (el) => {
      const seen: number[][] = ((window as any).__events = []);
      el.addEventListener('wheel', (e: any) =>
        seen.push([e.deltaX, e.deltaY, e.wheelDeltaX, e.wheelDeltaY, e.wheelDelta]),
      );
    });
    const {x, y} = await center('#scroller');
    await perform([scroll({x, y, deltaX: 0, deltaY: 101})]);
    assert.deepStrictEqual(await recorded(), [[0, 101, 0, -101, -101]]);
  });

  it('should scroll the page from an element which cannot scroll', async function () {
    await perform([scroll({x: 10, y: 10, deltaX: 0, deltaY: 30})]);
    assert.strictEqual(await page.evaluate(() => window.scrollY), 30);
  });

  it('should click inside shadow roots and frames', async function () {
    await page.$eval('#host', (host) => {
      const seen: string[] = ((window as any).__events = []);
      const root = host.attachShadow({mode: 'open'});
      root.innerHTML = '<button style="width:100px;height:40px">shadow</button>';
      root.querySelector('button')!.addEventListener('click', () => seen.push('shadow'));
      const frame = document.querySelector('iframe')!;
      frame.contentDocument!.querySelector('button')!.addEventListener('click', (e) => {
        seen.push(`frame ${(e as MouseEvent).clientX} ${(e as MouseEvent).clientY}`);
      });
    });
    const {left, top} = await page.$eval('#frame', (el) => el.getBoundingClientRect().toJSON());
    await perform([tapAt(await center('#host'))]);
    // the border and the padding of the frame are 8px
    await perform([tapAt({x: Math.round(left) + 28, y: Math.round(top) + 18})]);
    assert.deepStrictEqual(await recorded(), [
      'shadow',
      `frame ${Math.round(left) + 20 - left} ${Math.round(top) + 10 - top}`,
    ]);
  });

  it('should take element origins', async function () {
    await record('#target', ['click']);
    const element = convertJavascriptEvaluationResult(
      await page.evaluate(
        await getScriptForAtom('execute_script', ['return document.getElementById("target")', [], true]),
      ),
    );
    await perform([pointer('mouse', [moveTo(1, 1, {origin: element}), DOWN, UP])]);
    assert.deepStrictEqual(await recorded(), ['click']);
  });

  it('should reject invalid actions before dispatching anything', async function () {
    await record('#target', ['pointerdown']);
    const {x, y} = await center('#target');
    for (const actions of [
      {},
      [{type: 'gamepad', id: 'a', actions: []}],
      [pointer('mouse', [moveTo(x, y), DOWN, {type: 'keyDown', value: 'a'}])],
      [keys(['keyDown', 'ab'])],
      [pointer('mouse', [moveTo(x, y), DOWN, {type: 'pause', duration: -1}])],
      [pointer('mouse', [moveTo(x, y), DOWN, {type: 'pause', duration: 1.5}])],
      [scroll({x: 10, y: 10, deltaX: 0, deltaY: 1.5})],
      [scroll({x: 10.5, y: 10, deltaX: 0, deltaY: 1})],
    ]) {
      await assert.rejects(perform(actions as unknown[]), errors.InvalidArgumentError, JSON.stringify(actions));
    }
    assert.deepStrictEqual(await recorded(), []);
  });

  it('should reject moves out of the viewport', async function () {
    await assert.rejects(perform([pointer('mouse', [moveTo(-1, 0)])]), errors.MoveTargetOutOfBoundsError);
    await assert.rejects(
      perform([pointer('mouse', [moveTo(5000, 0, {duration: 100})])]),
      errors.MoveTargetOutOfBoundsError,
    );
  });

  it('should end waiting when the page goes, unless input is left', async function () {
    // in one evaluation, so that the page cannot go before the atom listens
    const performAndLeave = async (actions: unknown[]) =>
      convertJavascriptEvaluationResult(
        await page.evaluate(
          `(() => { setTimeout(() => window.dispatchEvent(new Event('pagehide')), 50);
            return ${await getScriptForAtom('perform_actions', [actions])}; })()`,
        ),
      );
    await performAndLeave([{type: 'none', id: 'n', actions: [{type: 'pause', duration: 30_000}]}]);
    await assert.rejects(
      performAndLeave([pointer('mouse', [{type: 'pause', duration: 30_000}, DOWN])]),
      errors.UnknownError,
    );
  });

  it('should carry on after a hovered and pressed frame is removed', async function () {
    const {x, y} = await page.$eval('#frame', (el) => {
      const rect = el.getBoundingClientRect();
      return {x: Math.round(rect.left) + 20, y: Math.round(rect.top) + 20};
    });
    await perform([tapAt({x, y})]);
    await perform([pointer('mouse', [moveTo(x, y), DOWN])]);
    await page.$eval('#frame', (el) => el.remove());
    await record('#target', ['click']);
    await release();
    await perform([tapAt(await center('#target'))]);
    assert.deepStrictEqual(await recorded(), ['click']);
  });

  it('should scroll a body which is the scroll container', async function () {
    await page.addStyleTag({content: 'html { height: 100%; overflow: hidden } body { height: 100%; overflow: auto }'});
    await perform([scroll({x: 10, y: 10, deltaX: 0, deltaY: 30})]);
    assert.strictEqual(await page.evaluate(() => document.body.scrollTop), 30);
  });

  it('should delete in inputs which have no selection', async function () {
    await page.$eval('#input', (el) => {
      (el as HTMLInputElement).type = 'email';
      (el as HTMLInputElement).focus();
    });
    await perform([typed('abc\uE012\uE011\uE003')]);
    assert.strictEqual(await page.inputValue('#input'), 'ab');
  });

  it('should not click after several fingers, and have one primary one', async function () {
    await page.$eval('#target', (el) => {
      const seen: unknown[] = ((window as any).__events = []);
      el.addEventListener('pointerdown', (e) => seen.push((e as PointerEvent).isPrimary));
      el.addEventListener('click', () => seen.push('click'));
    });
    const {x, y} = await center('#target');
    const pause = {type: 'pause'};
    await perform([
      pointer('touch', [moveTo(x - 20, y), pause, DOWN, UP], 'first'),
      pointer('touch', [moveTo(x + 20, y), DOWN, pause, pause, UP], 'second'),
    ]);
    assert.deepStrictEqual(await recorded(), [true, false]);
  });

  it('should release a key of an earlier call where the focus is', async function () {
    await page.$eval('#frame', (frame) => {
      const doc = (frame as HTMLIFrameElement).contentDocument!;
      const input = doc.body.appendChild(doc.createElement('input'));
      const seen: string[] = ((window as any).__events = []);
      input.addEventListener('keyup', () => seen.push('keyup'));
      input.focus();
    });
    await perform([keys(['keyDown', 'a'])]);
    await release();
    assert.deepStrictEqual(await recorded(), ['keyup']);
  });

  it('should focus a container with a negative tabindex', async function () {
    await page.$eval('#target', (el) => {
      el.setAttribute('tabindex', '-1');
      el.innerHTML = '<span style="display:block;height:40px">child</span>';
    });
    await page.focus('#input');
    await perform([tapAt(await center('#target'))]);
    assert.strictEqual(await page.evaluate(() => document.activeElement?.id), 'target');
  });

  it('should not scroll to what a press focuses', async function () {
    await page.$eval('#target', (el) => {
      el.setAttribute('tabindex', '-1');
      (el as HTMLElement).style.height = '3000px';
    });
    await perform([tapAt({x: 50, y: 100})]);
    assert.deepStrictEqual(await page.evaluate(() => [document.activeElement?.id, window.scrollY]), ['target', 0]);
  });

  it('should keep an editor focused when it is tapped again', async function () {
    await page.$eval('#target', (el) => {
      el.setAttribute('contenteditable', 'true');
      el.innerHTML = '<p style="margin:0;height:40px">text</p>';
      const seen: string[] = ((window as any).__events = []);
      el.addEventListener('focus', () => seen.push('focus'));
      el.addEventListener('blur', () => seen.push('blur'));
    });
    const tap = tapAt(await center('#target'));
    await perform([tap]);
    await perform([tap]);
    await perform([typed('!')]);
    assert.deepStrictEqual(await recorded(), ['focus']);
    assert.strictEqual(await page.textContent('#target p'), 'text!');
  });

  it('should move the caret of an editor by every tap', async function () {
    await page.$eval('#target', (el) => {
      el.setAttribute('contenteditable', 'true');
      (el as HTMLElement).style.height = 'auto';
      el.innerHTML = '<p style="margin:0;height:40px">one</p><p style="margin:0;height:40px">two</p>';
    });
    for (const [paragraph, character] of [
      ['p:first-child', '1'],
      ['p:last-child', '2'],
    ]) {
      await perform([tapAt(await center(`#target ${paragraph}`))]);
      await perform([typed(character)]);
    }
    assert.deepStrictEqual(await page.locator('#target p').allTextContents(), ['one1', 'two2']);
  });

  it('should place the caret in an editable body', async function () {
    await page.setContent('<body contenteditable style="margin:0"><p style="margin:0;height:40px">one</p></body>');
    await perform([tapAt({x: 10, y: 10})]);
    await perform([typed('!')]);
    assert.strictEqual(await page.textContent('p'), 'one!');
  });

  for (const mode of ['contenteditable', 'designMode']) {
    it(`should type into a frame which is an editor by ${mode}`, async function () {
      await page.$eval(
        '#frame',
        (frame, editorMode) => {
          const doc = (frame as HTMLIFrameElement).contentDocument!;
          doc.body.innerHTML = '<p style="margin:0;height:40px">one</p>';
          if (editorMode === 'designMode') {
            doc.designMode = 'on';
          } else {
            doc.body.contentEditable = 'true';
          }
        },
        mode,
      );
      await page.focus('#input');
      const {x, y} = await page.$eval('#frame', (el) => {
        const rect = el.getBoundingClientRect();
        return {x: Math.round(rect.left) + 20, y: Math.round(rect.top) + 20};
      });
      await perform([tapAt({x, y})]);
      await perform([typed('!')]);
      assert.strictEqual(await page.frameLocator('#frame').locator('p').textContent(), 'one!');
      assert.strictEqual(await page.inputValue('#input'), '');
    });
  }

  it('should leave the focus on a checkbox inside an editor', async function () {
    await page.$eval('#target', (el) => {
      el.setAttribute('contenteditable', 'true');
      el.innerHTML = 'text <input type="checkbox" id="inner" style="width:30px;height:30px">';
    });
    await perform([tapAt(await center('#inner'))]);
    assert.strictEqual(await page.evaluate(() => document.activeElement?.id), 'inner');
  });

  it('should keep the rest of a number when deleting its decimals', async function () {
    await page.$eval('#input', (el) => {
      Object.assign(el as HTMLInputElement, {type: 'number', value: '1.5'}).focus();
    });
    await perform([typed('\uE003')]);
    assert.strictEqual(await page.inputValue('#input'), '1');
  });

  it('should have a primary pointer per pointer type', async function () {
    await page.$eval('#target', (el) => {
      const seen: unknown[] = ((window as any).__events = []);
      el.addEventListener('pointerdown', (e) => seen.push((e as PointerEvent).isPrimary));
    });
    const {x, y} = await center('#target');
    await perform([
      pointer('touch', [moveTo(x - 20, y), DOWN, {type: 'pause'}], 'finger'),
      pointer('pen', [moveTo(x + 20, y), {type: 'pause'}, DOWN], 'stylus'),
    ]);
    assert.deepStrictEqual(await recorded(), [true, true]);
  });

  const setNumberInput = async (value = '') =>
    await page.$eval(
      '#input',
      (el, initial) => Object.assign(el as HTMLInputElement, {type: 'number', value: initial}).focus(),
      value,
    );

  for (const number of ['-5', '1.5', '-0.25', '1e-3']) {
    it(`should type the number ${number}`, async function () {
      await setNumberInput();
      await perform([typed(number)]);
      assert.strictEqual(await page.inputValue('#input'), number);
    });
  }

  it('should keep an incomplete number between calls and deletions', async function () {
    await setNumberInput();
    await perform([typed('-')]);
    await perform([typed('15.')]);
    await perform([typed('\uE003\uE003.5')]);
    assert.strictEqual(await page.inputValue('#input'), '-1.5');
  });

  it('should not start over after text which is no number', async function () {
    await setNumberInput();
    await perform([typed('1,000')]);
    assert.strictEqual(await page.inputValue('#input'), '');
    await perform([typed('\uE003\uE003\uE003\uE003')]);
    assert.strictEqual(await page.inputValue('#input'), '1');
    await perform([typed('2-\uE003')]);
    assert.strictEqual(await page.inputValue('#input'), '12');
  });

  it('should write into textual fields only', async function () {
    await page.$eval('#input', (el) => Object.assign(el as HTMLInputElement, {type: 'range', value: '80'}).focus());
    await perform([typed(' 1\uE003')]);
    assert.strictEqual(await page.inputValue('#input'), '80');
    await page.$eval('#input', (el) => Object.assign(el as HTMLInputElement, {value: '', type: 'file'}).focus());
    await perform([typed('a')]);
  });

  it('should type into one text node of an editor', async function () {
    await page.$eval('#target', (el) => {
      el.setAttribute('contenteditable', 'true');
      el.textContent = '';
      (el as HTMLElement).focus();
    });
    await perform([typed('abc')]);
    assert.deepStrictEqual(await page.$eval('#target', (el) => [el.childNodes.length, el.textContent]), [1, 'abc']);
  });

  it('should scroll a wrapper of slotted content', async function () {
    await page.$eval('#host', (host) => {
      (host as HTMLElement).style.height = '100px';
      host.innerHTML = '<div style="height:1000px">slotted</div>';
      const root = host.attachShadow({mode: 'open'});
      root.innerHTML = '<div style="height:100px;overflow:auto"><slot></slot></div>';
      root.firstElementChild!.addEventListener('mouseenter', () => ((window as any).__events = ['entered']));
    });
    const {x, y} = await center('#host');
    await perform([scroll({x, y, deltaX: 0, deltaY: 40})]);
    await perform([pointer('mouse', [moveTo(x, y)])]);
    const scrolled = await page.$eval('#host', (host) => [host.shadowRoot!.firstElementChild!.scrollTop, scrollY]);
    assert.deepStrictEqual([scrolled, await recorded()], [[40, 0], ['entered']]);
  });

  const addSnapping = async () =>
    await page.$eval('#scroller', (el) => {
      (el as HTMLElement).style.scrollSnapType = 'y mandatory';
      el.innerHTML = '<div style="height:100px;scroll-snap-align:start"></div>'.repeat(4);
    });
  const snapping = async () =>
    await page.$eval('#scroller', (el) => [el.scrollTop, (el as HTMLElement).style.scrollSnapType, scrollY]);

  it('should swipe a scroll snap container to a snap point', async function () {
    await addSnapping();
    await perform(await swipeUp(70));
    assert.deepStrictEqual(await snapping(), [100, 'y mandatory', 0]);
  });

  it('should scroll a scroll snap container by a slow wheel', async function () {
    await addSnapping();
    const {x, y} = await center('#scroller');
    await perform([scroll({x, y, deltaX: 0, deltaY: 180, duration: 100})]);
    assert.deepStrictEqual(await snapping(), [200, 'y mandatory', 0]);
  });

  it('should replace the content of a number field which the page advances to', async function () {
    await page.$eval('#input', (el) => {
      const first = el as HTMLInputElement;
      first.type = 'number';
      const second = first.parentElement!.insertBefore(document.createElement('input'), first.nextSibling);
      Object.assign(second, {type: 'number', id: 'second', value: '12'});
      first.addEventListener('input', () => second.focus());
      first.focus();
    });
    await perform([typed('34')]);
    assert.deepStrictEqual([await page.inputValue('#input'), await page.inputValue('#second')], ['3', '4']);
  });

  it('should replace only with the first key after the page moved the focus', async function () {
    await page.$eval('#input', (el) => {
      const second = el.parentElement!.insertBefore(document.createElement('input'), el.nextSibling);
      Object.assign(second, {type: 'number', id: 'second', value: '12'});
      el.addEventListener('input', () => second.focus());
      (el as HTMLInputElement).focus();
    });
    await perform([typed('x\uE0033')]);
    assert.strictEqual(await page.inputValue('#second'), '13');
  });

  it('should append to a field which the page focused before anything was typed', async function () {
    await setNumberInput('12');
    const {x, y} = await center('#target');
    await page.$eval('#input', (el) => {
      (el as HTMLInputElement).blur();
      document.getElementById('target')!.addEventListener('mouseover', () => setTimeout(() => el.focus(), 50));
    });
    await perform([
      pointer('mouse', [moveTo(x, y), {type: 'pause', duration: 200}]),
      keys(['pause', ''], ['pause', ''], ['keyDown', '3']),
    ]);
    assert.strictEqual(await page.inputValue('#input'), '123');
  });

  it('should append to a field which a click focused', async function () {
    await page.$eval('#input', (el) => {
      Object.assign(el as HTMLInputElement, {type: 'number', value: '12'});
      const button = document.getElementById('target')!;
      button.addEventListener('mousedown', (e) => e.preventDefault());
      button.addEventListener('click', () => (el as HTMLInputElement).focus());
    });
    // the sources of a payload run in parallel, so the key waits for the tap
    const pause = {type: 'pause'};
    const key = (type: string) => ({type, value: '3'});
    await perform([
      tapAt(await center('#target')),
      {type: 'key', id: 'keyboard', actions: [pause, pause, pause, key('keyDown'), key('keyUp')]},
    ]);
    await perform([tapAt(await center('#target'))]);
    await perform([typed('4')]);
    assert.strictEqual(await page.inputValue('#input'), '1234');
  });

  it('should extend a selection with SHIFT from the caret', async function () {
    await page.$eval('#input', (el) => {
      const input = el as HTMLInputElement;
      input.value = 'abc';
      input.focus();
      input.setSelectionRange(3, 3);
    });
    const selected = async () =>
      await page.$eval('#input', (el) => [
        (el as HTMLInputElement).selectionStart,
        (el as HTMLInputElement).selectionEnd,
      ]);
    await perform([keys(['keyDown', '\uE008'], ['keyDown', '\uE012'], ['keyUp', '\uE012'])]);
    assert.deepStrictEqual(await selected(), [2, 3]);
    await perform([keys(['keyDown', '\uE012'], ['keyUp', '\uE012'], ['keyUp', '\uE008'])]);
    assert.deepStrictEqual(await selected(), [1, 3]);
  });

  it('should move the focus into a frame and out of it by presses', async function () {
    await page.$eval('#frame', (frame) => {
      const doc = (frame as HTMLIFrameElement).contentDocument!;
      doc.body.innerHTML = '<p style="margin:0;height:20px">text</p><input style="height:20px">';
    });
    const frame = await page.$eval('#frame', (el) => {
      const rect = el.getBoundingClientRect();
      return {x: Math.round(rect.left) + 20, y: Math.round(rect.top) + 15};
    });
    const inner = async () => await page.frameLocator('#frame').locator('input').inputValue();
    await perform([tapAt(await center('#input'))]);
    await perform([tapAt(frame)]);
    await perform([typed('x')]);
    assert.strictEqual(await page.inputValue('#input'), '');

    await perform([tapAt({x: frame.x, y: frame.y + 20})]);
    await perform([typed('y')]);
    await perform([tapAt(await center('#target'))]);
    await perform([typed('z')]);
    assert.strictEqual(await inner(), 'y');
  });

  it('should let the page catch up after a click', async function () {
    await page.$eval('#target', (el) => {
      el.addEventListener('click', () =>
        queueMicrotask(() => {
          el.textContent = '';
          const item = el.appendChild(document.createElement('button'));
          item.style.cssText = 'width:100%;height:40px';
          item.addEventListener('click', () => ((window as any).__events = ['item']));
        }),
      );
    });
    const {x, y} = await center('#target');
    await perform([pointer('mouse', [moveTo(x, y), DOWN, UP, DOWN, UP])]);
    assert.deepStrictEqual(await recorded(), ['item']);
  });

  it('should move for the whole tick without a duration', async function () {
    const points = await page.evaluateHandle(() => {
      const xs: number[] = [];
      document.addEventListener('mousemove', (e) => xs.push(e.clientX));
      return xs;
    });
    await perform([
      pointer('mouse', [moveTo(10, 10), moveTo(110, 10)]),
      {type: 'none', id: 'timer', actions: [{type: 'pause'}, {type: 'pause', duration: 200}]},
    ]);
    const xs = await points.jsonValue();
    assert.ok(xs.length > 3, `${xs}`);
    assert.strictEqual(xs.at(-1), 110);
  });

  it('should reject pointer properties out of their range', async function () {
    for (const property of [{pressure: 5}, {tiltX: 91}, {twist: 1.5}, {width: -1}]) {
      await assert.rejects(perform([pointer('pen', [{...DOWN, ...property}])]), errors.InvalidArgumentError);
    }
  });

  it('should click with pointer events', async function () {
    await page.$eval('#target', (el) => {
      const seen: string[] = ((window as any).__events = []);
      for (const type of ['click', 'contextmenu']) {
        el.addEventListener(type, (e) => seen.push(`${type} ${(e as PointerEvent).pointerType}`));
      }
    });
    const point = await center('#target');
    await perform([tapAt(point)]);
    await perform([pointer('mouse', [moveTo(point.x, point.y), {...DOWN, button: 2}, {...UP, button: 2}])]);
    assert.deepStrictEqual(await recorded(), ['click touch', 'contextmenu mouse']);
  });

  it('should scroll a list inside a wrapper with no touch-action', async function () {
    await page.$eval('#scroller', (el) => {
      const wrapper = el.parentElement!.insertBefore(document.createElement('div'), el);
      wrapper.style.touchAction = 'none';
      wrapper.appendChild(el);
    });
    await perform(await swipeUp(50));
    assert.strictEqual(await scrollTop(), 50);
  });

  it('should type forwards into an editor inside nested shadow roots', async function () {
    await page.$eval('#host', (host) => {
      const outer = host.attachShadow({mode: 'open'}).appendChild(document.createElement('div'));
      outer.attachShadow({mode: 'open'}).innerHTML = '<div contenteditable style="height:40px">xy</div>';
    });
    await perform([tapAt(await center('#host'))]);
    await perform([typed('abc\uE012d')]);
    assert.strictEqual(await page.locator('#host [contenteditable]').textContent(), 'xyabdc');
  });

  it('should not yield between the words of a text', async function () {
    await page.$eval('#input', (el) => {
      const area = el.parentElement!.insertBefore(document.createElement('textarea'), el);
      const seen: number[] = ((window as any).__events = []);
      let turns = 0;
      area.addEventListener('keyup', () => setTimeout(() => turns++));
      area.addEventListener('keydown', () => seen.push(turns));
      area.focus();
    });
    await perform([typed('a b c')]);
    assert.deepStrictEqual(await recorded(), [0, 0, 0, 0, 0]);
  });

  for (const [name, html, key, cancels] of [
    ['a textarea which cancels Enter', '<textarea></textarea>', 'Enter', true],
    ['an editor which cancels Enter', '<div contenteditable></div>', 'Enter', true],
    ['a textarea which only listens to Enter', '<textarea></textarea>', 'Enter', false],
    ['an input which cancels Space', '<input>', ' ', true],
  ] as const) {
    it(`should let ${name} send and clear the text first`, async function () {
      await page.$eval(
        '#input',
        (el, [markup, sendKey, cancel]) => {
          el.insertAdjacentHTML('beforebegin', markup);
          const field = el.previousElementSibling as HTMLElement & {value?: string};
          const seen: string[] = ((window as any).__events = []);
          const prop = 'value' in field ? 'value' : 'textContent';
          field.addEventListener('keydown', (e) => {
            if ((e as KeyboardEvent).key === sendKey) {
              if (cancel) {
                e.preventDefault();
              }
              setTimeout(() => {
                seen.push(field[prop]!.trim());
                field[prop] = '';
              });
            }
          });
          field.focus();
        },
        [html, key, cancels] as const,
      );
      const end = key === 'Enter' ? '\n' : ' ';
      await perform([typed(`hi${end}yo${end}`)]);
      // nothing follows the last key, so the call returns before the page has sent
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
      assert.deepStrictEqual(await recorded(), ['hi', 'yo']);
    });
  }

  it('should take the focus back from an editor frame', async function () {
    await page.$eval('#frame', (frame) => {
      (frame as HTMLIFrameElement).contentDocument!.body.contentEditable = 'true';
      (frame as HTMLIFrameElement).contentDocument!.body.textContent = '';
    });
    const {x, y} = await page.$eval('#frame', (el) => {
      const rect = el.getBoundingClientRect();
      return {x: Math.round(rect.left) + 20, y: Math.round(rect.top) + 20};
    });
    await perform([tapAt({x, y})]);
    await perform([typed('in')]);
    await perform([tapAt(await center('#target'))]);
    await perform([typed('out')]);
    assert.strictEqual(await page.frameLocator('#frame').locator('body').textContent(), 'in');
  });

  it('should report all pressed buttons with a contextmenu', async function () {
    await page.$eval('#target', (el) => {
      const seen: number[] = ((window as any).__events = []);
      el.addEventListener('contextmenu', (e) => seen.push((e as MouseEvent).buttons));
    });
    const {x, y} = await center('#target');
    await perform([pointer('mouse', [moveTo(x, y), DOWN, {...DOWN, button: 2}, {...UP, button: 2}, UP])]);
    assert.deepStrictEqual(await recorded(), [3]);
  });

  it('should not loop over named elements which hide DOM properties', {timeout: 20_000}, async function () {
    await page.evaluate(() =>
      document.body.insertAdjacentHTML(
        'afterbegin',
        `<img name="host"><div id="editor" contenteditable style="height:40px">ab</div><form>
        <input name="assignedSlot" hidden><input name="parentNode" hidden><input name="nodeType" hidden>
        <input name="shadowRoot" hidden><button type="button" id="inform">b</button></form>`,
      ),
    );
    await perform([tapAt(await center('#editor'))]);
    await perform([typed('c')]);
    assert.strictEqual(await page.locator('#editor').textContent(), 'abc');
    await record('#inform', ['click']);
    await perform([tapAt(await center('#inform'))]);
    assert.deepStrictEqual(await recorded(), ['click']);
  });

  it('should type into the empty line which was pressed', async function () {
    await page.evaluate(() =>
      document.body.insertAdjacentHTML('afterbegin', '<div id="rich" contenteditable><p>abc</p><p><br></p></div>'),
    );
    await perform([tapAt(await center('#rich p:last-child'))]);
    await perform([typed('xy')]);
    assert.strictEqual(await page.locator('#rich').innerHTML(), '<p>abc</p><p>xy<br></p>');
  });

  it('should stay in an empty last line on End', async function () {
    await page.evaluate(() =>
      document.body.insertAdjacentHTML(
        'afterbegin',
        '<div id="rich" contenteditable><div>ab</div><div><br></div></div>',
      ),
    );
    await perform([tapAt(await center('#rich div:last-child'))]);
    await perform([typed('\ue010x')]);
    assert.strictEqual(await page.locator('#rich').innerHTML(), '<div>ab</div><div>x<br></div>');
  });

  it('should type after the image of an editor which was pressed', async function () {
    await page.evaluate(() =>
      document.body.insertAdjacentHTML(
        'afterbegin',
        '<div id="rich" contenteditable><img width="50" height="50"></div>',
      ),
    );
    await perform([tapAt(await center('#rich img'))]);
    await perform([typed('x')]);
    assert.strictEqual(await page.locator('#rich').innerHTML(), '<img width="50" height="50">x');
  });

  it('should keep scrolling what a wheel started on', async function () {
    await page.evaluate(() =>
      document.body.insertAdjacentHTML(
        'afterbegin',
        `<div id="inner" style="position:absolute;top:500px;left:0;width:300px;height:150px;overflow:auto">
        <div style="height:3000px"></div></div>`,
      ),
    );
    await perform([scroll({x: 200, y: 450, deltaX: 0, deltaY: 600, duration: 200})]);
    const scrolled = await page.evaluate(() => [window.scrollY, document.getElementById('inner')!.scrollTop]);
    assert.deepStrictEqual(scrolled, [600, 0]);
  });

  it('should fire no wheel events without a delta', async function () {
    await page.$eval('#scroller', (el) => {
      const seen: number[] = ((window as any).__events = []);
      el.addEventListener('wheel', (e) => seen.push((e as WheelEvent).deltaY));
    });
    const {x, y} = await center('#scroller');
    await perform([scroll({x, y, deltaX: 0, deltaY: 5, duration: 300})]);
    const deltas: number[] = await page.evaluate(() => (window as any).__events.splice(0));
    assert.ok(
      deltas.every((delta) => delta > 0),
      `${deltas}`,
    );
    assert.strictEqual(
      deltas.reduce((sum, delta) => sum + delta),
      5,
    );
    await perform([scroll({x, y, deltaX: 0, deltaY: 0, duration: 100})]);
    assert.deepStrictEqual(await recorded(), [0]);
  });

  it('should stay over the ancestors of a frame which the mouse enters', async function () {
    await page.evaluate(() => {
      const seen: string[] = ((window as any).__events = []);
      document.body.addEventListener('mouseleave', () => seen.push('left body'));
      document.getElementById('frame')!.addEventListener('mouseenter', () => seen.push('entered frame'));
      document.getElementById('frame')!.addEventListener('mouseleave', () => seen.push('left frame'));
    });
    const outside = await center('#target');
    const {left, top} = await page.$eval('#frame', (el) => el.getBoundingClientRect().toJSON());
    const inside = {x: Math.round(left) + 30, y: Math.round(top) + 30};
    await perform([pointer('mouse', [moveTo(outside.x, outside.y), moveTo(inside.x, inside.y)])]);
    assert.deepStrictEqual(await recorded(), ['entered frame']);
    await perform([pointer('mouse', [moveTo(outside.x, outside.y)])]);
    assert.deepStrictEqual(await recorded(), ['entered frame', 'left frame']);
  });

  it('should give the events over a frame the point in the document of its parent', async function () {
    await page.$eval('#frame', (frame) => {
      const seen: number[][] = ((window as any).__events = []);
      frame.addEventListener('mouseenter', (e) => seen.push([(e as MouseEvent).clientX, (e as MouseEvent).clientY]));
    });
    const {left, top} = await page.$eval('#frame', (el) => el.getBoundingClientRect().toJSON());
    const inside = {x: Math.round(left) + 30, y: Math.round(top) + 30};
    await perform([pointer('mouse', [moveTo(inside.x, inside.y)])]);
    assert.deepStrictEqual(await recorded(), [[inside.x, inside.y]]);
  });

  it('should reject another pointer type before anything is dispatched', async function () {
    await perform([tapAt(await center('#input'), 'mouse')]);
    const pause = {type: 'pause'};
    const result = perform([typed('a'), pointer('touch', [pause, pause, moveTo(1, 1)], 'mouse')]);
    await assert.rejects(result, /is a mouse pointer/);
    assert.strictEqual(await page.locator('#input').inputValue(), '');
  });

  it('should repeat a key which is held', async function () {
    await page.$eval('#input', (el) => {
      const seen: [string, boolean][] = ((window as any).__events = []);
      for (const type of ['keydown', 'keyup']) {
        el.addEventListener(type, (e) => seen.push([(e as KeyboardEvent).key, (e as KeyboardEvent).repeat]));
      }
      (el as HTMLElement).focus();
    });
    await perform([
      keys(['keyDown', 'a'], ['keyDown', 'a'], ['keyDown', '\uE008'], ['keyDown', '\uE008'], ['keyUp', '\uE008']),
    ]);
    await release();
    assert.deepStrictEqual(await recorded(), [
      ['a', false],
      ['a', true],
      ['Shift', false],
      ['Shift', true],
      ['Shift', false],
      ['a', false],
    ]);
  });

  it('should count the clicks of mousedown and mouseup', async function () {
    await page.$eval('#target', (el) => {
      const seen: number[] = ((window as any).__events = []);
      for (const type of ['mousedown', 'mouseup']) {
        el.addEventListener(type, (e) => seen.push((e as MouseEvent).detail));
      }
    });
    const {x, y} = await center('#target');
    await perform([pointer('mouse', [moveTo(x, y), DOWN, UP, DOWN, UP])]);
    await perform([tapAt({x, y})]);
    assert.deepStrictEqual(await recorded(), [1, 1, 2, 2, 3, 3]);
  });

  it('should decide the click count when a press starts', async function () {
    await page.$eval('#target', (el) => {
      const seen: [string, number][] = ((window as any).__events = []);
      for (const type of ['mousedown', 'mouseup', 'click']) {
        el.addEventListener(type, (e) => seen.push([type, (e as MouseEvent).detail]));
      }
    });
    const {x, y} = await center('#target');
    const hold = {type: 'pause', duration: 600};
    await perform([pointer('mouse', [moveTo(x, y), DOWN, UP, DOWN, hold, UP])]);
    assert.deepStrictEqual((await recorded()).slice(3), [
      ['mousedown', 2],
      ['mouseup', 2],
      ['click', 2],
    ]);
  });

  it('should not enter again what holds a frame which navigated', async function () {
    await page.evaluate(() => {
      const seen: string[] = ((window as any).__events = []);
      document.body.addEventListener('mouseenter', () => seen.push('body'));
      document.getElementById('frame')!.addEventListener('mouseenter', () => seen.push('frame'));
    });
    const {left, top} = await page.$eval('#frame', (el) => el.getBoundingClientRect().toJSON());
    const inside = {x: Math.round(left) + 30, y: Math.round(top) + 30};
    await perform([pointer('mouse', [moveTo(inside.x, inside.y)])]);
    await page.$eval('#frame', async (frame: any) => {
      const loaded = new Promise((resolve) => frame.addEventListener('load', resolve, {once: true}));
      frame.srcdoc = "<body style='margin:0'><button style='width:100px;height:40px'>next</button></body>";
      await loaded;
    });
    await perform([pointer('mouse', [moveTo(inside.x + 1, inside.y)])]);
    assert.deepStrictEqual(await recorded(), ['body', 'frame']);
  });

  it('should move over a frame whose document hides defaultView', {timeout: 30_000}, async function () {
    await page.$eval('#frame', (frame: any) => {
      frame.contentDocument.body.innerHTML = '<iframe name="defaultView" style="width:10px;height:10px"></iframe>';
    });
    const {left, top} = await page.$eval('#frame', (el) => el.getBoundingClientRect().toJSON());
    await record('#target', ['pointerover']);
    await perform([pointer('mouse', [moveTo(Math.round(left) + 100, Math.round(top) + 30)])]);
    await perform([pointer('mouse', [moveTo(20, 20)])]);
    assert.deepStrictEqual(await recorded(), ['pointerover']);
  });

  it('should keep scrolling the container when what a wheel started on goes', async function () {
    await page.evaluate(() => {
      document.body.insertAdjacentHTML(
        'afterbegin',
        `<div id="inner" style="position:absolute;top:400px;left:0;width:300px;height:150px;overflow:auto">
        <div style="height:3000px"></div></div>
        <div id="placeholder" style="position:absolute;top:400px;left:0;width:300px;height:150px"></div>`,
      );
      const placeholder = document.getElementById('placeholder')!;
      placeholder.addEventListener('wheel', () => placeholder.remove());
    });
    await perform([scroll({x: 100, y: 450, deltaX: 0, deltaY: 600, duration: 200})]);
    const scrolled = await page.evaluate(() => [window.scrollY, document.getElementById('inner')!.scrollTop]);
    assert.deepStrictEqual(scrolled, [600, 0]);
  });

  it('should scroll on after the frame which a wheel started on goes', async function () {
    await page.$eval('#frame', (frame: any) => {
      frame.contentDocument.addEventListener('wheel', () => frame.remove());
    });
    const {x, y} = await center('#frame');
    await perform([scroll({x, y, deltaX: 0, deltaY: 60, duration: 200})]);
    assert.ok((await page.evaluate(() => window.scrollY)) > 0);
  });

  it('should retype in an empty line after Backspace', async function () {
    await page.evaluate(() =>
      document.body.insertAdjacentHTML('afterbegin', '<div id="rich" contenteditable><p>abc</p><p><br></p></div>'),
    );
    await perform([tapAt(await center('#rich p:last-child'))]);
    await perform([typed('x\ue003y')]);
    assert.strictEqual(await page.locator('#rich').innerHTML(), '<p>abc</p><p>y<br></p>');
  });
});
