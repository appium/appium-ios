import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {errors} from '@appium/base-driver';

import {useRemoteDebuggerFixture} from './rd-fixture.js';

// fixture.selectTestPage() relies on a Web Inspector target/page initialization handshake that,
// on some CI simulators, can occasionally stall for the full targetCreationTimeoutMs before
// giving up. Give each test that calls it an explicit timeout so a single stuck test fails on
// its own instead of being able to eat the whole suite's --test-timeout budget.
const SELECT_TEST_PAGE_TIMEOUT_MS = 5 * 60 * 1000;

describe('Safari remote debugger atoms', function () {
  const fixture = useRemoteDebuggerFixture();

  it('should be able to execute an atom', {timeout: SELECT_TEST_PAGE_TIMEOUT_MS}, async function () {
    await fixture.selectTestPage();

    const script = 'return 1 + 1;';
    const sum = await fixture.rd().executeAtom('execute_script', [script, []]);
    assert.strictEqual(sum, 2);
  });

  it('should be able to find an element', {timeout: SELECT_TEST_PAGE_TIMEOUT_MS}, async function () {
    await fixture.selectTestPage();

    const el = await fixture.rd().executeAtom('find_element_fragment', ['css selector', '#somediv']);
    const text = await fixture.rd().executeAtom('get_text', [el]);
    assert.strictEqual(text, 'This is in #somediv');
  });

  it(
    'should find elements where CSS or form controls get in the way',
    {timeout: SELECT_TEST_PAGE_TIMEOUT_MS},
    async function () {
      await fixture.selectTestPage();
      const rd = fixture.rd();
      await rd.executeAtom('execute_script', [
        `document.body.insertAdjacentHTML('beforeend', '<form id="clobbered"><input name="querySelector">' +
        '<input name="querySelectorAll"><input name="getElementsByTagName"><input id="key" name="key"></form>' +
        '<p id="nul\\uFFFD"></p>');`,
        [],
      ]);
      const root = await rd.executeAtom('find_element_fragment', ['css selector', '#clobbered']);
      for (const [strategy, value, count] of [
        ['id', 'key', 1],
        ['name', 'key', 1],
        ['css selector', '#key', 1],
        ['tag name', 'input', 4],
      ] as const) {
        const found = await rd.executeAtom('find_elements', [strategy, value, root]);
        assert.strictEqual(found.length, count, strategy);
      }
      for (const value of ['nul\0', 'nul\uD800']) {
        assert.strictEqual((await rd.executeAtom('find_elements', ['id', value])).length, 0);
      }
    },
  );

  it('should fire mouse events which leave a shadow root', {timeout: SELECT_TEST_PAGE_TIMEOUT_MS}, async function () {
    await fixture.selectTestPage();
    const rd = fixture.rd();
    const run = async (script: string) => await rd.executeAtom('execute_script', [script, []]);
    await run(`const host = document.body.appendChild(document.createElement('div'));
      host.id = 'clickhost';
      host.attachShadow({mode: 'open'}).innerHTML = '<button id="inner">inner</button>';
      window.seen = [];
      for (const type of ['mousedown', 'mouseup', 'click']) {
        document.addEventListener(type, () => window.seen.push(type));
      }`);
    const root = await run('return document.getElementById("clickhost").shadowRoot;');
    await rd.executeAtom('click', [await rd.executeAtom('find_element_fragment', ['id', 'inner', root])]);
    assert.deepStrictEqual(await run('return window.seen;'), ['mousedown', 'mouseup', 'click']);
  });

  it(
    'should not let WebKit act on typed keys a second time',
    {timeout: SELECT_TEST_PAGE_TIMEOUT_MS},
    async function () {
      await fixture.selectTestPage();
      const rd = fixture.rd();
      await rd.navToUrl(fixture.freshUrl());
      const run = async (script: string) => await rd.executeAtom('execute_script', [script, []]);
      await run(`document.body.insertAdjacentHTML('beforeend',
      '<form id="keys"><input id="field"><button id="go">go</button></form><select id="pick"><option>a</option><option>b</option></select>' +
      '<dialog id="modal"><input id="inside"></dialog>');
      window.seen = [];
      document.getElementById('keys').addEventListener('submit', (e) => { e.preventDefault(); window.seen.push('submit'); });
      document.getElementById('go').addEventListener('click', () => window.seen.push('click'));
      document.getElementById('keys').addEventListener('keypress', (e) => window.seen.push([e instanceof KeyboardEvent, e.charCode, e.which]));`);
      const type = async (id: string, keys: string) =>
        await rd.executeAtom('type', [await rd.executeAtom('find_element_fragment', ['id', id]), [keys]]);
      const enter = String.fromCharCode(0xe007);

      await type('field', enter);
      assert.deepStrictEqual(await run('return window.seen.splice(0);'), [[true, 13, 13], 'click', 'submit']);
      await type('go', enter);
      assert.deepStrictEqual(await run('return window.seen.splice(0);'), [[true, 13, 13]]);
      await type('pick', 'b');
      assert.strictEqual(await run('return document.getElementById("pick").value;'), 'a');
      await run('document.getElementById("modal").showModal();');
      await type('inside', String.fromCharCode(0xe00c));
      assert.strictEqual(await run('return document.getElementById("modal").open;'), true);
    },
  );

  it('should not submit an invalid form on Enter', {timeout: SELECT_TEST_PAGE_TIMEOUT_MS}, async function () {
    await fixture.selectTestPage();
    const rd = fixture.rd();
    const run = async (script: string) => await rd.executeAtom('execute_script', [script, []]);
    await run(`document.body.insertAdjacentHTML('beforeend',
      '<form id="signup"><input id="first"><input id="second" required><input type="submit"></form>');
      window.seen = [];
      document.getElementById('signup').addEventListener('submit', (e) => { e.preventDefault(); window.seen.push('submit'); });`);
    const first = await rd.executeAtom('find_element_fragment', ['id', 'first']);
    const enter = String.fromCharCode(0xe007);

    await rd.executeAtom('type', [first, [enter]]);
    assert.deepStrictEqual(await run('return window.seen;'), []);
    await run('document.getElementById("second").value = "b";');
    await rd.executeAtom('type', [first, [enter]]);
    assert.deepStrictEqual(await run('return window.seen;'), ['submit']);
  });

  it(
    'should not replace text after a page cancels a deletion',
    {timeout: SELECT_TEST_PAGE_TIMEOUT_MS},
    async function () {
      await fixture.selectTestPage();
      const rd = fixture.rd();
      const run = async (script: string) => await rd.executeAtom('execute_script', [script, []]);
      await run(`document.body.insertAdjacentHTML('beforeend', '<div id="editor" contenteditable>ab</div>');
      document.getElementById('editor').addEventListener('beforeinput', (e) => {
        if (e.inputType.startsWith('delete')) e.preventDefault();
      });`);
      const editor = await rd.executeAtom('find_element_fragment', ['id', 'editor']);
      await rd.executeAtom('type', [editor, [`${String.fromCharCode(0xe003)}x`]]);
      assert.strictEqual(await run('return document.getElementById("editor").textContent;'), 'abx');
    },
  );

  it('should let a tap open a window', {timeout: SELECT_TEST_PAGE_TIMEOUT_MS}, async function () {
    await fixture.selectTestPage();
    const rd = fixture.rd();
    await rd.navToUrl(fixture.freshUrl());
    await rd.executeAtom('execute_script', [
      `const button = document.body.appendChild(document.createElement('button'));
      button.style.cssText = 'position: fixed; left: 0; top: 0; width: 100px; height: 100px';
      button.addEventListener('click', () => (window.opened = !!window.open('about:blank')));`,
      [],
    ]);
    // the defaults of the common clients: a move which takes time, then a pause before the release
    const finger = {
      type: 'pointer',
      id: 'finger',
      parameters: {pointerType: 'touch'},
      actions: [
        {type: 'pointerMove', duration: 250, x: 50, y: 50},
        {type: 'pointerDown', button: 0},
        {type: 'pause', duration: 100},
        {type: 'pointerUp', button: 0},
      ],
    };
    await rd.executeAtom('perform_actions', [[finger]], [], {emulateUserGesture: true});
    assert.strictEqual(await rd.executeAtom('execute_script', ['return window.opened;', []]), true);
  });

  it('should type forwards into an editor in a shadow root', {timeout: SELECT_TEST_PAGE_TIMEOUT_MS}, async function () {
    await fixture.selectTestPage();
    const rd = fixture.rd();
    await rd.navToUrl(fixture.freshUrl());
    const run = async (script: string) => await rd.executeAtom('execute_script', [script, []]);
    await run(`const host = document.body.appendChild(document.createElement('div'));
      host.attachShadow({mode: 'open'}).innerHTML = '<div contenteditable>xy</div>';
      window.editor = host.shadowRoot.firstChild;`);
    await rd.executeAtom('type', [await run('return window.editor;'), 'abc']);
    const key = {type: 'key', id: 'keyboard', actions: [{type: 'keyDown', value: 'd'}]};
    await rd.executeAtom('perform_actions', [[key]]);
    await rd.executeAtom('release_actions', []);
    assert.strictEqual(await run('return window.editor.textContent;'), 'xyabcd');
  });

  it('should not let WebKit scroll by a wheel too', {timeout: SELECT_TEST_PAGE_TIMEOUT_MS}, async function () {
    await fixture.selectTestPage();
    const rd = fixture.rd();
    await rd.navToUrl(fixture.freshUrl());
    const run = async (script: string) => await rd.executeAtom('execute_script', [script, []]);
    // without the `scrollTo` of the atom, only WebKit itself could move the box
    await run(`const box = document.body.appendChild(document.createElement('div'));
      box.style.cssText = 'position:fixed;top:100px;left:10px;width:200px;height:120px;overflow:auto';
      box.innerHTML = '<div style="height:1000px">wheel</div>';
      box.addEventListener('wheel', () => {});
      box.scrollTo = () => {};
      window.box = box;
      return box.scrollTop;`);
    const wheel = {type: 'wheel', id: 'wheel', actions: [{type: 'scroll', x: 60, y: 150, deltaX: 0, deltaY: 101}]};
    const scrollTop = async () => {
      await rd.executeAtom('perform_actions', [[wheel]]);
      // WebKit of iOS 27 scrolls after the call at times
      return await run('return new Promise((resolve) => setTimeout(() => resolve(window.box.scrollTop), 150));');
    };
    assert.strictEqual(await scrollTop(), 0);
    await run('delete window.box.scrollTo;');
    assert.strictEqual(await scrollTop(), 101);
  });

  it('should type on after Backspace at the start', {timeout: SELECT_TEST_PAGE_TIMEOUT_MS}, async function () {
    await fixture.selectTestPage();
    const rd = fixture.rd();
    const run = async (script: string) => await rd.executeAtom('execute_script', [script, []]);
    await run(`document.body.insertAdjacentHTML('beforeend', '<div id="short" contenteditable>ab</div>');`);
    const editor = await rd.executeAtom('find_element_fragment', ['id', 'short']);
    await rd.executeAtom('type', [editor, [`${String.fromCharCode(0xe003).repeat(3)}x`]]);
    assert.strictEqual(await run('return document.getElementById("short").textContent;'), 'x');
  });

  it(
    'should keep the selection direction and surrogate pairs in edit events',
    {timeout: SELECT_TEST_PAGE_TIMEOUT_MS},
    async function () {
      await fixture.selectTestPage();
      const rd = fixture.rd();
      const run = async (script: string) => await rd.executeAtom('execute_script', [script, []]);
      await run(`document.body.insertAdjacentHTML('beforeend',
        '<div id="backward" contenteditable>abcd</div><input id="emoji">');
      const editor = document.getElementById('backward');
      editor.focus();
      getSelection().setBaseAndExtent(editor.firstChild, 3, editor.firstChild, 1);
      editor.addEventListener('beforeinput', (e) => e.preventDefault());
      window.data = [];
      document.getElementById('emoji').addEventListener('input', (e) => window.data.push(e.data));`);
      const editor = await rd.executeAtom('find_element_fragment', ['id', 'backward']);
      await rd.executeAtom('type', [editor, [String.fromCharCode(0xe003)]]);
      assert.deepStrictEqual(await run('return [getSelection().anchorOffset, getSelection().focusOffset];'), [3, 1]);

      const input = await rd.executeAtom('find_element_fragment', ['id', 'emoji']);
      await rd.executeAtom('type', [input, ['😀']]);
      assert.deepStrictEqual(await run('return window.data;'), ['😀']);
    },
  );

  it('should keep element ids through garbage collection', {timeout: SELECT_TEST_PAGE_TIMEOUT_MS}, async function () {
    await fixture.selectTestPage();
    const rd = fixture.rd();
    // a late reload from the fixture's `openUrl` would drop the page state this test relies on
    await rd.navToUrl(fixture.freshUrl());
    const run = async (script: string) => await rd.executeAtom('execute_script', [script, []]);

    // `garbageCollect` only logs a failure, so unreferenced nodes prove that it ran
    const collectGarbage = async () => {
      await run('window.probes = Array.from({length: 100}, () => new WeakRef(document.createElement("p")));');
      await rd.garbageCollect();
      const alive = await run('return window.probes.filter((probe) => probe.deref()).length;');
      // the conservative stack scan may keep a few
      assert.ok(alive < 50, `${alive} of 100 unreferenced nodes are alive`);
    };

    // neither element has a reference from the page's scripts
    const attached = await rd.executeAtom('find_element_fragment', ['css selector', '#somediv']);
    await run(`window.box = document.body.appendChild(document.createElement('div'));
      window.box.innerHTML = '<span id="weak">weak</span>';`);
    const inBox = await rd.executeAtom('find_element_fragment', ['css selector', '#weak']);
    await collectGarbage();
    assert.strictEqual(await rd.executeAtom('get_text', [attached]), 'This is in #somediv');

    // detached, but the page can still re-attach it
    await run('window.box.remove();');
    await collectGarbage();
    await assert.rejects(rd.executeAtom('get_text', [inBox]), errors.StaleElementReferenceError);
    await run('document.body.appendChild(window.box);');
    assert.strictEqual(await rd.executeAtom('get_text', [inBox]), 'weak');
  });

  it(
    'should be able to send text to an element and get attribute values',
    {timeout: SELECT_TEST_PAGE_TIMEOUT_MS},
    async function () {
      await fixture.selectTestPage();

      assert.strictEqual(await fixture.rd().isJavascriptExecutionBlocked(), false);
      const el = await fixture.rd().executeAtom('find_element_fragment', ['css selector', '#input']);
      let text = await fixture.rd().executeAtom('get_text', [el]);
      assert.strictEqual(text, '');
      await fixture.rd().executeAtom('type', [el, 'hello world']);

      text = await fixture.rd().executeAtom('get_attribute_value', [el, 'value']);
      assert.strictEqual(text, 'hello world');

      // clean up page
      await fixture.rd().executeAtom('execute_script', ['window.location.reload()']);
    },
  );

  it(
    'should be able to check element visibility and enabled state',
    {timeout: SELECT_TEST_PAGE_TIMEOUT_MS},
    async function () {
      await fixture.selectTestPage();

      const visibleEl = await fixture.rd().executeAtom('find_element_fragment', ['css selector', '#somediv']);
      assert.strictEqual(await fixture.rd().executeAtom('is_displayed', [visibleEl]), true);
      assert.strictEqual(await fixture.rd().executeAtom('is_enabled', [visibleEl]), true);

      const hiddenEl = await fixture.rd().executeAtom('find_element_fragment', ['css selector', '#hiddendiv']);
      assert.strictEqual(await fixture.rd().executeAtom('is_displayed', [hiddenEl]), false);
    },
  );

  it(
    'should be able to click a checkbox and read its selected state',
    {timeout: SELECT_TEST_PAGE_TIMEOUT_MS},
    async function () {
      await fixture.selectTestPage();

      const el = await fixture.rd().executeAtom('find_element_fragment', ['css selector', '#checkbox']);
      assert.strictEqual(await fixture.rd().executeAtom('is_selected', [el]), false);
      await fixture.rd().executeAtom('click', [el]);
      assert.strictEqual(await fixture.rd().executeAtom('is_selected', [el]), true);

      // clean up page
      await fixture.rd().executeAtom('execute_script', ['window.location.reload()']);
    },
  );

  it('should be able to clear a text input', {timeout: SELECT_TEST_PAGE_TIMEOUT_MS}, async function () {
    await fixture.selectTestPage();

    const el = await fixture.rd().executeAtom('find_element_fragment', ['css selector', '#input']);
    await fixture.rd().executeAtom('type', [el, 'some text']);
    assert.strictEqual(await fixture.rd().executeAtom('get_attribute_value', [el, 'value']), 'some text');
    await fixture.rd().executeAtom('clear', [el]);
    assert.strictEqual(await fixture.rd().executeAtom('get_attribute_value', [el, 'value']), '');

    // clean up page
    await fixture.rd().executeAtom('execute_script', ['window.location.reload()']);
  });

  it(
    'should be able to round-trip local and session storage',
    {timeout: SELECT_TEST_PAGE_TIMEOUT_MS},
    async function () {
      await fixture.selectTestPage();

      await fixture.rd().executeAtom('set_local_storage_item', ['foo', 'bar']);
      assert.strictEqual(await fixture.rd().executeAtom('get_local_storage_item', ['foo']), 'bar');
      await fixture.rd().executeAtom('remove_local_storage_item', ['foo']);

      await fixture.rd().executeAtom('set_session_storage_item', ['foo', 'bar']);
      assert.strictEqual(await fixture.rd().executeAtom('get_session_storage_item', ['foo']), 'bar');
      await fixture.rd().executeAtom('remove_session_storage_item', ['foo']);
    },
  );

  it(
    'should be able to get the active element and default content',
    {timeout: SELECT_TEST_PAGE_TIMEOUT_MS},
    async function () {
      await fixture.selectTestPage();

      assert.ok((await fixture.rd().executeAtom('active_element', [])).ELEMENT);
      assert.ok((await fixture.rd().executeAtom('default_content', [])).WINDOW);
    },
  );

  it('should perform W3C actions', {timeout: SELECT_TEST_PAGE_TIMEOUT_MS}, async function () {
    await fixture.selectTestPage();
    const rd = fixture.rd();
    const run = async (script: string) => await rd.executeAtom('execute_script', [script, []]);
    // a fresh page, as other tests leave listeners on theirs
    await rd.navToUrl(fixture.freshUrl());
    await run(`const box = document.createElement('div');
      box.id = 'actions';
      box.style.cssText = 'position:fixed;inset:0;background:white;z-index:9999';
      box.innerHTML = '<input id="field" style="width:200px;height:40px">' +
        '<div id="scroller" style="width:200px;height:100px;overflow:auto"><div style="height:1000px"></div></div>' +
        '<a id="link" href="#followed" style="display:block;height:40px">link</a>';
      document.body.appendChild(box);
      window.seen = [];
      for (const type of ['pointerdown', 'pointercancel', 'touchstart', 'touchend', 'click']) {
        box.addEventListener(type, () => window.seen.push(type), true);
      }`);
    const center = async (id: string) =>
      await run(`const r = document.getElementById('${id}').getBoundingClientRect();
        return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)};`);
    const touch = (...actions: object[]) => [{type: 'pointer', id: 'f', parameters: {pointerType: 'touch'}, actions}];
    const down = {type: 'pointerDown', button: 0};
    const up = {type: 'pointerUp', button: 0};
    const tap = async (id: string) =>
      await rd.executeAtom('perform_actions', [touch({type: 'pointerMove', ...(await center(id))}, down, up)]);

    await tap('field');
    const keys = ['H', 'i'].flatMap((value) => [
      {type: 'keyDown', value},
      {type: 'keyUp', value},
    ]);
    await rd.executeAtom('perform_actions', [[{type: 'key', id: 'k', actions: keys}]]);
    assert.strictEqual(await run('return document.getElementById("field").value;'), 'Hi');
    assert.deepStrictEqual(await run('return window.seen.splice(0);'), [
      'pointerdown',
      'touchstart',
      'touchend',
      'click',
    ]);

    const from = await center('scroller');
    await rd.executeAtom('perform_actions', [
      touch({type: 'pointerMove', ...from}, down, {type: 'pointerMove', x: from.x, y: from.y - 40, duration: 200}, up),
    ]);
    assert.strictEqual(await run('return document.getElementById("scroller").scrollTop;'), 40);
    assert.deepStrictEqual(await run('return window.seen.splice(0);'), [
      'pointerdown',
      'touchstart',
      'pointercancel',
      'touchend',
    ]);

    await tap('link');
    assert.strictEqual(await run('return location.hash;'), '#followed');
    await rd.executeAtom('release_actions', []);
  });

  describe('executeAtomAsync', function () {
    const timeout = 1000;

    it('should be able to execute an atom asynchronously', {timeout: SELECT_TEST_PAGE_TIMEOUT_MS}, async function () {
      await fixture.selectTestPage();

      const script = 'arguments[arguments.length - 1](123);';
      assert.strictEqual(await fixture.rd().executeAtomAsync('execute_async_script', [script, [], timeout]), 123);
    });

    it('should bubble up JS errors', {timeout: SELECT_TEST_PAGE_TIMEOUT_MS}, async function () {
      await fixture.selectTestPage();

      const script = `arguments[arguments.length - 1](1--);`;
      await assert.rejects(
        fixture.rd().executeAtomAsync('execute_async_script', [script, [], timeout]),
        /operator applied to value that is not a reference/,
      );
    });

    it('should timeout when callback is not invoked', {timeout: SELECT_TEST_PAGE_TIMEOUT_MS}, async function () {
      await fixture.selectTestPage();

      const script = 'return 1 + 2';
      await assert.rejects(
        fixture.rd().executeAtomAsync('execute_async_script', [script, [], timeout]),
        /Timed out waiting for/,
      );
    });

    it('should be able to execute asynchronously in frame', {timeout: SELECT_TEST_PAGE_TIMEOUT_MS}, async function () {
      await fixture.selectTestPage();

      // go to the frameset page
      await fixture.rd().navToUrl(`${fixture.address()}/frameset.html`);

      // get the correct frame
      const {WINDOW: frame} = await fixture.rd().executeAtom('frame_by_id_or_name', ['first']);
      const script = `arguments[arguments.length - 1](document.getElementsByTagName('h1')[0].innerHTML);`;
      const res = await fixture.rd().executeAtomAsync('execute_async_script', [script, [], timeout], [frame]);
      assert.strictEqual(res, 'Sub frame 1');
    });
  });
});
