import assert from 'node:assert/strict';
import {beforeEach, describe, it} from 'node:test';

import {errors} from '@appium/base-driver';
import type {Page} from 'playwright-core';

import {getScriptForAtom} from '../../../lib/atoms.js';
import {convertJavascriptEvaluationResult} from '../../../lib/utils/javascript.js';
import {openPage} from '../helpers/webkit.js';

const FIXTURE_HTML = `<!doctype html><html><body style="margin:0">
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

  it('should scroll a list inside a wrapper with no touch-action', async function () {
    await page.$eval('#scroller', (el) => {
      const wrapper = el.parentElement!.insertBefore(document.createElement('div'), el);
      wrapper.style.touchAction = 'none';
      wrapper.appendChild(el);
    });
    await perform(await swipeUp(50));
    assert.strictEqual(await scrollTop(), 50);
  });
});
