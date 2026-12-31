import assert from 'node:assert/strict';
import {describe, it, beforeEach, afterEach} from 'node:test';

import {errors} from '@appium/base-driver';
import {util} from '@appium/support';
import {JSDOM} from 'jsdom';

import {getAtom, getScriptForAtom} from '../../lib/atoms.js';
import {executeAtom} from '../../lib/mixins/execute.js';
import {getAutomationAtomScript} from '../../lib/rpc/automation/atoms.js';
import {convertJavascriptEvaluationResult} from '../../lib/utils/javascript.js';
import {patchLayout} from './helpers/layout.js';

const W3C_ELEMENT_KEY = util.W3C_WEB_ELEMENT_IDENTIFIER;

const FIXTURE_HTML = `<!doctype html><html><body>
  <div id="somediv" class="testclass">This is in #somediv</div>
  <div id="hiddendiv" style="display:none">hidden text</div>
  <input id="textinput" type="text" name="textinputname" value="" />
  <input id="numberinput" type="number" name="numberinputname" value="" />
  <input id="dateinput" type="date" name="dateinputname" value="" />
  <input id="checkbox" type="checkbox" />
  <select id="theselect">
    <option id="opt1" value="a">A</option>
    <option id="opt2" value="b" selected>B</option>
  </select>
  <button id="disabledbtn" disabled>Disabled</button>
  <form id="theform" action="#"><input id="submitbtn" type="submit" value="Go" /></form>
  <iframe id="frame1" name="frame-one"></iframe>
  <a id="thelink" href="#">Click Here</a>
  <div id="rel-top" class="rel-fixture">Top</div>
  <div id="rel-bottom" class="rel-fixture">Bottom</div>
</body></html>`;

function createDom(): JSDOM {
  const dom = new JSDOM(FIXTURE_HTML, {
    runScripts: 'dangerously',
    url: 'http://localhost/index.html',
    pretendToBeVisual: true,
  });
  patchLayout(dom.window);
  return dom;
}

async function runAtom(window: JSDOM['window'], atom: string, args: any[] = [], frames: string[] = []): Promise<any> {
  const script = await getScriptForAtom(atom, args, frames);
  return window.eval(script);
}

// `bot.inject.executeScript`/`executeAsyncScript` only JSON-stringify their `{status, value}`
// envelope when explicitly asked to (`opt_stringify`); the real Runtime.evaluate wire always
// crosses a JSON round-trip regardless, landing back in this process's own realm. A raw
// `window.eval()` result stays in jsdom's realm, so round-trip it here to match production.
function crossRealmToLocal(value: unknown): any {
  return JSON.parse(JSON.stringify(value));
}

// Atoms under the `webdriver.atoms.inject.*` namespace return a JSON string encoding
// `{status, value}` (Selenium's wire-protocol response shape, now with a W3C error string
// alongside the legacy status code on failure); this mirrors how
// `executeAtom`/`convertJavascriptEvaluationResult` unwrap a real Runtime.evaluate result.
async function runInjectAtom(
  window: JSDOM['window'],
  atom: string,
  args: any[] = [],
  frames: string[] = [],
): Promise<any> {
  return convertJavascriptEvaluationResult(await runAtom(window, atom, args, frames));
}

// A handful of atoms (bot.locators.findElement, webdriver.atoms.element.attribute.get,
// bot.dom.getEffectiveStyle, bot.dom.isEditable/isFocusable/isInteractable,
// bot.inject.cache.getElement) take a raw `!Element`/locator argument directly rather than the
// JSON-serializable `{ELEMENT: key}` handle the inject atoms use, so they can't go through
// `getScriptForAtom`'s arg-stringification. Build the invocation with the element looked up live
// inside the jsdom realm instead.
async function runFragmentAtom(window: JSDOM['window'], atom: string, rawArgs: string[]): Promise<any> {
  const atomSrc = (await getAtom(atom)).toString('utf8');
  return window.eval(`(${atomSrc})(${rawArgs.join(',')})`);
}

describe('atoms (green path, jsdom, mobile Safari)', function () {
  let dom: JSDOM;
  let window: JSDOM['window'];

  beforeEach(function () {
    dom = createDom();
    window = dom.window;
  });

  afterEach(function () {
    window.close();
  });

  describe('locators', function () {
    it('find_element_fragment finds an element by css selector', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#somediv']);
      assert.strictEqual(typeof el.ELEMENT, 'string');
      // The W3C web element identifier must be present alongside the legacy key, with the same value.
      assert.strictEqual(el[W3C_ELEMENT_KEY], el.ELEMENT);
    });

    it('find_element_fragment returns null when nothing matches', async function () {
      assert.strictEqual(await runInjectAtom(window, 'find_element_fragment', ['css selector', '#nope']), null);
    });

    it('find_elements finds all matching elements', async function () {
      const els = await runInjectAtom(window, 'find_elements', ['css selector', 'div']);
      assert.strictEqual(els.length, 4);
    });

    it('find_element (fragment) locates the same node as a native DOM lookup', async function () {
      const found = await runFragmentAtom(window, 'find_element', [`{id: 'somediv'}`]);
      assert.strictEqual(found, window.document.getElementById('somediv'));
    });

    it('find_element_fragment accepts a root element referenced by either ELEMENT or the W3C key', async function () {
      const root = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#theform']);
      const viaLegacyKey = await runInjectAtom(window, 'find_element_fragment', [
        'css selector',
        '#submitbtn',
        {ELEMENT: root.ELEMENT},
      ]);
      const viaW3cKey = await runInjectAtom(window, 'find_element_fragment', [
        'css selector',
        '#submitbtn',
        {[W3C_ELEMENT_KEY]: root[W3C_ELEMENT_KEY]},
      ]);
      assert.strictEqual(typeof viaLegacyKey.ELEMENT, 'string');
      assert.strictEqual(viaW3cKey.ELEMENT, viaLegacyKey.ELEMENT);
    });
  });

  describe('locator strategies', function () {
    it('class name finds a class which is not a valid CSS selector', async function () {
      window.document.getElementById('somediv')!.classList.add('sm:flex', 'w-1/2', '2xl');
      for (const name of ['sm:flex', 'w-1/2', '2xl']) {
        const el = await runInjectAtom(window, 'find_element_fragment', ['class name', name]);
        assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'id']), 'somediv', name);
        assert.strictEqual((await runInjectAtom(window, 'find_elements', ['class name', name])).length, 1, name);
      }
    });

    it('class name accepts a name with a no-break space, which does not separate classes', async function () {
      const div = window.document.getElementById('somediv')!;
      for (const name of ['a\u00a0b', '\u00a0foo', 'foo\u00a0', '\u00a0']) {
        div.className = name;
        const found = await runInjectAtom(window, 'find_elements', ['class name', ` ${name}\t`]);
        assert.strictEqual(found.length, 1, JSON.stringify(name));
      }
    });

    it('class name searches within a shadow root', async function () {
      const host = window.document.getElementById('somediv')!;
      host.attachShadow({mode: 'open'}).innerHTML = '<span id="inner" class="sm:flex"></span>';
      const root = await runInjectAtom(window, 'execute_script', [
        'return document.getElementById("somediv").shadowRoot;',
        [],
        true,
      ]);
      const el = await runInjectAtom(window, 'find_element_fragment', ['class name', 'sm:flex', root]);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'id']), 'inner');
    });

    it('id, name and tag name search within a shadow root', async function () {
      const host = window.document.getElementById('somediv')!;
      host.attachShadow({mode: 'open'}).innerHTML = '<span id="1st" name="n" class="x"></span>';
      const root = await runInjectAtom(window, 'execute_script', [
        'return document.getElementById("somediv").shadowRoot;',
        [],
        true,
      ]);
      for (const [strategy, value] of [
        ['id', '1st'],
        ['name', 'n'],
        ['tag name', 'span'],
        ['tag name', 'SPAN'],
        ['tag name', '*'],
      ]) {
        const el = await runInjectAtom(window, 'find_element_fragment', [strategy, value, root]);
        assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'class']), 'x', strategy);
        assert.strictEqual((await runInjectAtom(window, 'find_elements', [strategy, value, root])).length, 1, strategy);
      }
    });

    it('id and name match any value exactly', async function () {
      const div = window.document.getElementById('somediv')!;
      for (const value of ['a b', `q'u"o\\te`, '1.2:3', 'line\nbreak', '"] div']) {
        div.id = value;
        div.setAttribute('name', value);
        for (const strategy of ['id', 'name']) {
          assert.strictEqual((await runInjectAtom(window, 'find_elements', [strategy, value])).length, 1, value);
        }
      }
    });

    it('id is case-sensitive on a quirks mode page too', async function () {
      const quirks = new JSDOM('<div id="Foo"></div>', {runScripts: 'dangerously', pretendToBeVisual: true}).window;
      assert.strictEqual(quirks.document.compatMode, 'BackCompat');
      assert.deepStrictEqual(await runInjectAtom(quirks, 'find_elements', ['id', 'foo']), []);
      assert.strictEqual(await runInjectAtom(quirks, 'find_element_fragment', ['id', 'foo']), null);
      assert.strictEqual((await runInjectAtom(quirks, 'find_elements', ['id', 'Foo'])).length, 1);
      quirks.close();
    });

    it('works on a page which replaces CSS, Array.from and the event constructors', async function () {
      const div = window.document.getElementById('somediv')!;
      div.className = 'q"u';
      div.setAttribute('name', 'q"u');
      const script = window.document.createElement('script');
      // like Prototype.js, whose `Array.from` ignores the map function
      script.textContent = `var CSS = {}; function Event() {} function MouseEvent() {}
        function KeyboardEvent() {} function InputEvent() {}
        Array.from = (items) => Array.prototype.slice.call(items);`;
      window.document.body.appendChild(script);
      for (const [strategy, value] of [
        ['id', 'textinput'],
        ['name', 'q"u'],
        ['class name', 'q"u'],
      ]) {
        assert.ok(await runInjectAtom(window, 'find_element_fragment', [strategy, value]), strategy);
      }
      const input = await runInjectAtom(window, 'find_element_fragment', ['id', 'textinput']);
      await runInjectAtom(window, 'type', [input, ['ab']]);
      await runInjectAtom(window, 'click', [input]);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [input, 'value']), 'ab');
    });

    it('searches a form whose controls shadow its query methods', async function () {
      const form = window.document.getElementById('theform')!;
      const input = window.document.getElementById('submitbtn')!;
      input.setAttribute('name', 'go');
      input.className = 'go';
      // jsdom, unlike WebKit, does not put named controls over the form's own properties
      for (const name of ['querySelector', 'querySelectorAll', 'getElementsByTagName']) {
        Object.defineProperty(form, name, {value: input, configurable: true});
      }
      const root = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#theform']);
      for (const [strategy, value] of [
        ['id', 'submitbtn'],
        ['name', 'go'],
        ['class name', 'go'],
        ['css selector', 'input'],
        ['tag name', 'input'],
      ]) {
        assert.ok(await runInjectAtom(window, 'find_element_fragment', [strategy, value, root]), strategy);
        assert.strictEqual((await runInjectAtom(window, 'find_elements', [strategy, value, root])).length, 1, strategy);
      }
    });

    it('id and name tell U+0000 and lone surrogates from U+FFFD', async function () {
      const div = window.document.getElementById('somediv')!;
      const count = async (strategy: string, value: string) =>
        (await runInjectAtom(window, 'find_elements', [strategy, value])).length;
      for (const [actual, other] of [
        ['a\0', 'a\uFFFD'],
        ['a\uFFFD', 'a\0'],
        ['a\uD800', 'a\uFFFD'],
        ['a\uFFFD', 'a\uD800'],
        ['a\uFFFD', 'a\uDFFF'],
        ['a\u{1F600}', 'a\uD83D'],
      ]) {
        div.id = actual;
        div.setAttribute('name', actual);
        for (const strategy of ['id', 'name']) {
          assert.strictEqual(await count(strategy, actual), 1, strategy);
          assert.strictEqual(await count(strategy, other), 0, strategy);
        }
      }
    });

    it('class name rejects a blank or compound name, whatever whitespace separates it', async function () {
      for (const name of ['  ', 'testclass other', 'testclass\tother']) {
        await assert.rejects(
          runInjectAtom(window, 'find_element_fragment', ['class name', name]),
          errors.InvalidSelectorError,
        );
      }
    });

    it('xpath finds an element by an XPath expression', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['xpath', '//*[@id="somediv"]']);
      assert.strictEqual(await runInjectAtom(window, 'get_text', [el]), 'This is in #somediv');
    });

    it('class name finds an element by its class attribute', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['class name', 'testclass']);
      assert.strictEqual(await runInjectAtom(window, 'get_text', [el]), 'This is in #somediv');
    });

    it('name finds an element by its name attribute', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['name', 'textinputname']);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'id']), 'textinput');
    });

    it('tag name finds an element by its tag', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['tag name', 'select']);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'id']), 'theselect');
    });

    it('link text and partial link text find an anchor by its visible text', async function () {
      const byFullText = await runInjectAtom(window, 'find_element_fragment', ['link text', 'Click Here']);
      const byPartialText = await runInjectAtom(window, 'find_element_fragment', ['partial link text', 'Click']);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [byFullText, 'id']), 'thelink');
      assert.strictEqual(byPartialText.ELEMENT, byFullText.ELEMENT);
    });

    it('relative locator filters candidates by spatial position', async function () {
      const relTop = window.document.getElementById('rel-top') as any;
      const relBottom = window.document.getElementById('rel-bottom') as any;
      relTop.getBoundingClientRect = () => ({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 100,
        bottom: 20,
        width: 100,
        height: 20,
      });
      relBottom.getBoundingClientRect = () => ({
        x: 0,
        y: 40,
        top: 40,
        left: 0,
        right: 100,
        bottom: 60,
        width: 100,
        height: 20,
      });

      const target = {root: {'class name': 'rel-fixture'}, filters: [{kind: 'below', args: [{id: 'rel-top'}]}]};
      const found = await runInjectAtom(window, 'find_elements', ['relative', target]);
      assert.strictEqual(found.length, 1);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [found[0], 'id']), 'rel-bottom');
    });
  });

  describe('errors', function () {
    it('a failed atom throws the Appium error class matching its W3C error string', async function () {
      await assert.rejects(
        runInjectAtom(window, 'find_element_fragment', ['css selector', '#somediv', {ELEMENT: 'bogus-cache-key'}]),
        errors.StaleElementReferenceError,
      );
    });

    it('a successful result shaped like an error (a plain `error` property) is not mistaken for a failure', async function () {
      const raw = await runAtom(window, 'execute_script', ['return {error: "not a real WebDriver error"};', []]);
      const result = convertJavascriptEvaluationResult(crossRealmToLocal(raw));
      assert.deepStrictEqual(result, {error: 'not a real WebDriver error'});
    });
  });

  describe('element state and text', function () {
    it('get_text returns the visible text of an element', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#somediv']);
      assert.strictEqual(await runInjectAtom(window, 'get_text', [el]), 'This is in #somediv');
    });

    it('get_text reads slots in a shadow root, and <content>/<shadow> as plain elements', async function () {
      const host = window.document.getElementById('somediv')!;
      host.innerHTML = '<span slot="a">assigned</span>';
      host.attachShadow({mode: 'open'}).innerHTML =
        '<p><slot name="a">unused</slot></p><p><slot name="b">fallback</slot></p>' +
        '<p><content>content</content></p><p><shadow>shadow</shadow></p>';
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#somediv']);
      assert.strictEqual(await runInjectAtom(window, 'get_text', [el]), 'assigned\nfallback\ncontent\nshadow');
    });

    it('is_displayed is true for a visible element and false for display:none', async function () {
      const visible = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#somediv']);
      const hidden = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#hiddendiv']);
      assert.strictEqual(await runInjectAtom(window, 'is_displayed', [visible]), true);
      assert.strictEqual(await runInjectAtom(window, 'is_displayed', [hidden]), false);
    });

    it('is_enabled reflects the disabled attribute', async function () {
      const enabled = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#somediv']);
      const disabled = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#disabledbtn']);
      assert.strictEqual(await runInjectAtom(window, 'is_enabled', [enabled]), true);
      assert.strictEqual(await runInjectAtom(window, 'is_enabled', [disabled]), false);
    });

    it('is_selected reflects an option/checkbox selection state', async function () {
      const opt = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#opt2']);
      assert.strictEqual(await runInjectAtom(window, 'is_selected', [opt]), true);
    });

    it('get_size returns numeric element dimensions', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#somediv']);
      const size = await runInjectAtom(window, 'get_size', [el]);
      assert.strictEqual(typeof size.width, 'number');
      assert.strictEqual(typeof size.height, 'number');
    });

    it('get_top_left_coordinates returns numeric x/y coordinates', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#somediv']);
      const coords = await runInjectAtom(window, 'get_top_left_coordinates', [el]);
      assert.strictEqual(typeof coords.x, 'number');
      assert.strictEqual(typeof coords.y, 'number');
    });

    it('get_value_of_css_property returns a computed style value', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#somediv']);
      assert.strictEqual(await runInjectAtom(window, 'get_value_of_css_property', [el, 'display']), 'block');
    });

    it('get_attribute_value and get_attribute (fragment) return the requested attribute', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#somediv']);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'id']), 'somediv');
      assert.strictEqual(
        await runFragmentAtom(window, 'get_attribute', [`document.getElementById('somediv')`, `'id'`]),
        'somediv',
      );
    });

    it('get_effective_style (fragment) returns a computed style value', async function () {
      assert.strictEqual(
        await runFragmentAtom(window, 'get_effective_style', [`document.getElementById('somediv')`, `'display'`]),
        'block',
      );
    });

    it('is_editable / is_focusable / is_interactable (fragment) reflect a normal text input', async function () {
      const elSrc = `document.getElementById('textinput')`;
      assert.strictEqual(await runFragmentAtom(window, 'is_editable', [elSrc]), true);
      assert.strictEqual(await runFragmentAtom(window, 'is_focusable', [elSrc]), true);
      assert.strictEqual(await runFragmentAtom(window, 'is_interactable', [elSrc]), true);
    });
  });

  describe('interaction', function () {
    it('type enters text, get_attribute_value reads it back, clear resets it', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#textinput']);
      await runInjectAtom(window, 'type', [el, 'hello world']);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'value']), 'hello world');
      await runInjectAtom(window, 'clear', [el]);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'value']), '');
    });

    it('type dispatches standard KeyboardEvent.key/.code values, not just legacy keyCode', async function () {
      // Widgets that read the modern KeyboardEvent API (e.g. a masked/segmented input's own
      // per-keystroke validation) see nothing usable from keyCode/charCode alone (appium/appium#16697).
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#textinput']);
      window.eval(`
        window.__seenKeys = [];
        document.querySelector('#textinput').addEventListener('keydown', (e) => window.__seenKeys.push([e.key, e.code]));
      `);
      const backspace = String.fromCharCode(0xe003);
      await runInjectAtom(window, 'type', [el, `7${backspace}`]);
      assert.deepStrictEqual(crossRealmToLocal(window.eval('window.__seenKeys')), [
        ['7', 'Digit7'],
        ['Backspace', 'Backspace'],
      ]);
    });

    it('type fires KeyboardEvent and InputEvent instances which leave a shadow root', async function () {
      const host = window.document.getElementById('somediv')!;
      host.attachShadow({mode: 'open'}).innerHTML = '<textarea id="inner"></textarea>';
      const keys: unknown[] = [];
      const inputs: unknown[] = [];
      for (const type of ['keydown', 'keypress', 'keyup']) {
        window.document.addEventListener(type, (e: any) =>
          keys.push([e.type, e instanceof window.KeyboardEvent, e.key, e.keyCode, e.charCode]),
        );
      }
      window.document.addEventListener('input', (e: any) =>
        inputs.push([e instanceof window.InputEvent, e.inputType, e.data]),
      );
      const root = await runInjectAtom(window, 'execute_script', [
        'return document.getElementById("somediv").shadowRoot;',
        [],
        true,
      ]);
      const el = await runInjectAtom(window, 'find_element_fragment', ['id', 'inner', root]);
      const [backspace, enter, home, del] = [0xe003, 0xe007, 0xe011, 0xe017].map((c) => String.fromCharCode(c));

      await runInjectAtom(window, 'type', [el, 'a']);
      assert.deepStrictEqual(keys, [
        ['keydown', true, 'a', 65, 0],
        ['keypress', true, 'a', 97, 97],
        ['keyup', true, 'a', 65, 0],
      ]);

      await runInjectAtom(window, 'type', [el, `${backspace}b${home}${del}${enter}`]);
      await runInjectAtom(window, 'type', [el, 'c']);
      await runInjectAtom(window, 'clear', [el]);
      assert.deepStrictEqual(inputs, [
        [true, 'insertText', 'a'],
        [true, 'deleteContentBackward', null],
        [true, 'insertText', 'b'],
        [true, 'deleteContentForward', null],
        [true, 'insertLineBreak', null],
        [true, 'insertText', 'c'],
        [true, 'deleteContentBackward', null],
      ]);
    });

    it('type sets the location of left modifiers and numpad keys', async function () {
      const locations: unknown[] = [];
      window.document.addEventListener('keydown', (e: any) => locations.push([e.code, e.location]));
      const el = await runInjectAtom(window, 'find_element_fragment', ['id', 'textinput']);
      const keys = [0xe008, 0xe01a, 0xe012].map((c) => String.fromCharCode(c)).join('');
      await runInjectAtom(window, 'type', [el, keys]);
      assert.deepStrictEqual(locations, [
        ['ShiftLeft', 1],
        ['Numpad0', 3],
        ['ArrowLeft', 0],
      ]);
    });

    it('type fires a plain input event on a date input, which leaves a shadow root', async function () {
      const host = window.document.getElementById('somediv')!;
      host.attachShadow({mode: 'open'}).innerHTML = '<input id="date" type="date">';
      const inputs: boolean[] = [];
      window.document.addEventListener('input', (e) => inputs.push(e instanceof window.InputEvent));
      const root = await runInjectAtom(window, 'execute_script', [
        'return document.getElementById("somediv").shadowRoot;',
        [],
        true,
      ]);
      const el = await runInjectAtom(window, 'find_element_fragment', ['id', 'date', root]);
      await runInjectAtom(window, 'type', [el, '2020-01-02']);
      assert.deepStrictEqual(inputs, [false]);
    });

    describe('type into a contenteditable', function () {
      async function typeAndRecord(keys: string, onBeforeInput?: (e: Event) => void): Promise<unknown[]> {
        const div = window.document.getElementById('somediv')!;
        div.textContent = 'ab';
        // jsdom does not implement `isContentEditable`, and cannot focus a plain div
        div.tabIndex = 0;
        Object.defineProperty(div, 'isContentEditable', {value: true});
        const events: unknown[] = [];
        for (const type of ['beforeinput', 'textInput', 'input']) {
          div.addEventListener(type, (e: any) => {
            events.push([e.type, e.inputType]);
            onBeforeInput?.(e);
          });
        }
        const el = await runInjectAtom(window, 'find_element_fragment', ['id', 'somediv']);
        await runInjectAtom(window, 'type', [el, keys]);
        return events;
      }

      const [home, del] = [0xe011, 0xe017].map((c) => String.fromCharCode(c));

      it('names a forward deletion the same before and after it', async function () {
        assert.deepStrictEqual(await typeAndRecord(`${home}${del}`), [
          ['beforeinput', 'deleteContentForward'],
          ['input', 'deleteContentForward'],
        ]);
      });

      it('fires nothing more if beforeinput is cancelled', async function () {
        const events = await typeAndRecord(`z${home}${del}`, (e) => e.preventDefault());
        assert.deepStrictEqual(events, [
          ['beforeinput', 'insertText'],
          ['beforeinput', 'deleteContentForward'],
        ]);
        assert.strictEqual(window.document.getElementById('somediv')!.textContent, 'ab');
      });

      const [backspace, shift, left] = [0xe003, 0xe008, 0xe012].map((c) => String.fromCharCode(c));

      it('keeps the caret position when the page applies a cancelled edit itself', async function () {
        const div = window.document.getElementById('somediv')!;
        await typeAndRecord(`c${shift}${left}`, (e: any) => {
          e.preventDefault();
          div.textContent += e.data;
          window.getSelection()!.collapse(div.firstChild, div.textContent!.length);
        });
        assert.strictEqual(String(window.getSelection()), 'c');
      });

      it('keeps the direction of a selection when an insertion is cancelled', async function () {
        const right = String.fromCharCode(0xe014);
        // releasing all modifiers is the second SHIFT
        await typeAndRecord(`${home}${shift}${right}x${right}${shift}`, (e) => e.preventDefault());
        assert.strictEqual(String(window.getSelection()), 'ab');
      });

      for (const [label, key] of [
        ['Backspace', backspace],
        ['Delete', del],
      ]) {
        it(`keeps the direction of a selection when ${label} is cancelled`, async function () {
          const shiftLeft = `${shift}${left}${shift}`;
          await typeAndRecord(`${shiftLeft}${key}${shiftLeft}`, (e) => e.preventDefault());
          assert.strictEqual(String(window.getSelection()), 'ab');
        });
      }

      for (const [label, keys, expected] of [
        ['Backspace', `${backspace}x`, 'abx'],
        ['Delete', `${home}${del}x`, 'xab'],
      ]) {
        it(`leaves no range selected after a cancelled ${label}`, async function () {
          await typeAndRecord(keys, (e: any) => {
            if (e.inputType?.startsWith('delete')) {
              e.preventDefault();
            }
          });
          assert.strictEqual(window.document.getElementById('somediv')!.textContent, expected);
        });
      }

      it('works on a page which replaces InputEvent', async function () {
        const script = window.document.createElement('script');
        script.textContent = 'function InputEvent() {}';
        window.document.body.appendChild(script);
        await typeAndRecord('z');
        assert.strictEqual(window.document.getElementById('somediv')!.textContent, 'abz');
      });
    });

    it('type resolves a WebDriver special key (Backspace) via the PUA Key map', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#textinput']);
      // WebDriver Key.BACK_SPACE (see webdriver/key.ts), built via fromCharCode to avoid embedding
      // a raw Unicode Private-Use-Area character in source.
      const backspace = String.fromCharCode(0xe003);
      await runInjectAtom(window, 'type', [el, `abc${backspace}`]);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'value']), 'ab');
    });

    it('type sends the full decimal string into a number input without dropping characters (#18765)', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#numberinput']);
      await runInjectAtom(window, 'type', [el, '0.25']);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'value']), '0.25');
    });

    it('type sends a leading-dot decimal into a number input', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#numberinput']);
      await runInjectAtom(window, 'type', [el, '.25']);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'value']), '.25');
    });

    it('type sends scientific notation into a number input', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#numberinput']);
      await runInjectAtom(window, 'type', [el, '1e-3']);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'value']), '1e-3');
    });

    it('type appends to a number input that already has a value, matching sendKeys semantics (#16697)', async function () {
      // Same sequence reported in #16697 ("00" then "7"): appending, not replacing, is the
      // spec-conformant `sendKeys` behavior here, since `sendKeys` never implies a prior clear.
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#numberinput']);
      await runInjectAtom(window, 'type', [el, '00']);
      await runInjectAtom(window, 'type', [el, '7']);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'value']), '007');
    });

    it('type dispatches one keyup per character into a number input, not a single batched event (#16697)', async function () {
      // A plain digit run never hits the #18765 intermediate-invalid-value problem, so it should
      // stay on the per-character loop instead of the number fast path — custom number-input
      // widgets (e.g. a masked/segmented duration input) rely on per-keystroke events like this.
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#numberinput']);
      window.eval(`
        window.__keyupCount = 0;
        document.querySelector('#numberinput').addEventListener('keyup', () => window.__keyupCount++);
      `);
      await runInjectAtom(window, 'type', [el, '777']);
      assert.strictEqual(window.eval('window.__keyupCount'), 3);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'value']), '777');
    });

    it('type accepts a raw JS number for values, not just a string', async function () {
      // xcuitest-driver's setValue()/sendKeys() accept a plain number and, under the default
      // sendKeyStrategy, forward it to this atom unconverted (only the 'oneByOne' strategy and the
      // native path stringify it first) — a bare number used to throw "keys is not iterable" here.
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#numberinput']);
      await runInjectAtom(window, 'type', [el, 123]);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'value']), '123');
    });

    it('type falls back to per-key handling for a number input when a special key breaks the fast path', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#numberinput']);
      // '\n' converts to a Key.ENTER object (see webdriver/element.ts), so `values` here is
      // ['1', '2', Key.ENTER] — an array mixing strings and a Key, not a plain numeric string.
      await runInjectAtom(window, 'type', [el, '12\n']);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'value']), '12');
    });

    it('type sets a date input without crashing on the touchstart/touchend simulation', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#dateinput']);
      await runInjectAtom(window, 'type', [el, '2024-01-31']);
      assert.strictEqual(await runInjectAtom(window, 'get_attribute_value', [el, 'value']), '2024-01-31');
    });

    it('click toggles a checkbox', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#checkbox']);
      assert.strictEqual(await runInjectAtom(window, 'is_selected', [el]), false);
      await runInjectAtom(window, 'click', [el]);
      assert.strictEqual(await runInjectAtom(window, 'is_selected', [el]), true);
    });

    it('type fires input and change on a date input', async function () {
      const events: string[] = [];
      const input = window.document.getElementById('dateinput')!;
      for (const type of ['input', 'change']) {
        input.addEventListener(type, () => events.push(type));
      }
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#dateinput']);
      await runInjectAtom(window, 'type', [el, '2024-01-31']);
      assert.deepStrictEqual(events, ['input', 'change']);
    });

    describe('click events', function () {
      const types = ['pointerdown', 'mousedown', 'focus', 'pointerup', 'mouseup', 'click'];

      async function clickAndRecord(selector: string, onEvent?: (e: any) => void): Promise<string[]> {
        const events: string[] = [];
        const target = window.document.querySelector(selector)!;
        for (const type of types) {
          target.addEventListener(type, (e: any) => {
            events.push(type);
            onEvent?.(e);
          });
        }
        const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', selector]);
        await runInjectAtom(window, 'click', [el]);
        return events;
      }

      it('fires pointer events around the mouse events', async function () {
        const pointers: unknown[] = [];
        const events = await clickAndRecord('#textinput', (e) => {
          if (e.type.startsWith('pointer')) {
            pointers.push([e instanceof window.PointerEvent, e.pointerType, e.button, e.buttons]);
          }
        });
        assert.deepStrictEqual(events, types);
        assert.deepStrictEqual(pointers, [
          [true, 'mouse', 0, 1],
          [true, 'mouse', 0, 0],
        ]);
      });

      it('fires mouse events which reach listeners outside a shadow root', async function () {
        const host = window.document.getElementById('somediv')!;
        host.attachShadow({mode: 'open'}).innerHTML = '<button id="inner">inner</button>';
        const events: string[] = [];
        const mouseTypes = ['mouseover', 'mousemove', 'mousedown', 'mouseup', 'click'];
        for (const type of mouseTypes) {
          window.document.addEventListener(type, () => events.push(type));
        }
        const root = await runInjectAtom(window, 'execute_script', [
          'return document.getElementById("somediv").shadowRoot;',
          [],
          true,
        ]);
        const el = await runInjectAtom(window, 'find_element_fragment', ['id', 'inner', root]);
        await runInjectAtom(window, 'click', [el]);
        assert.deepStrictEqual(events, mouseTypes);
      });

      it('skips the mouse events and the focus, but clicks, if pointerdown is cancelled', async function () {
        const events = await clickAndRecord('#textinput', (e) => {
          if (e.type === 'pointerdown') {
            e.preventDefault();
          }
        });
        assert.deepStrictEqual(events, ['pointerdown', 'pointerup', 'click']);
      });

      it('fires mouseup and click if a pointerup handler disables pointer events', async function () {
        const events = await clickAndRecord('#textinput', (e) => {
          if (e.type === 'pointerup') {
            e.target.style.pointerEvents = 'none';
          }
        });
        assert.deepStrictEqual(events, types);
      });

      for (const [change, apply] of [
        ['hides', (el: any) => (el.style.display = 'none')],
        ['turns off pointer events of', (el: any) => (el.style.pointerEvents = 'none')],
        ['disables', (el: any) => (el.disabled = true)],
      ] as const) {
        it(`still clicks if a pointerdown handler ${change} the element`, async function () {
          const events = await clickAndRecord('#textinput', (e) => {
            if (e.type === 'pointerdown') {
              apply(e.target);
            }
          });
          // jsdom and WebKit differ on whether a disabled element gets the focus
          assert.deepStrictEqual(
            events.filter((type) => type !== 'focus'),
            types.filter((type) => type !== 'focus'),
          );
        });
      }

      for (const [change, apply] of [
        ['hides', (el: any) => (el.style.display = 'none')],
        ['disables', (el: any) => (el.disabled = true)],
      ] as const) {
        it(`fires pointerup, but no mouseup or click, if a mousedown handler ${change} the element`, async function () {
          const events = await clickAndRecord('#textinput', (e) => {
            if (e.type === 'mousedown') {
              apply(e.target);
            }
          });
          assert.deepStrictEqual(
            events.filter((type) => type !== 'focus'),
            ['pointerdown', 'mousedown', 'pointerup'],
          );
        });
      }

      it('fires no pointer events on a select', async function () {
        const events = await clickAndRecord('#theselect');
        assert.ok(!events.some((type) => type.startsWith('pointer')), `${events}`);
      });
    });

    it('submit does not throw for a form element', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#theform']);
      await assert.doesNotReject(runInjectAtom(window, 'submit', [el]));
    });

    it('active_element and default_content return well-formed handles', async function () {
      const active = await runInjectAtom(window, 'active_element');
      assert.strictEqual(typeof active.ELEMENT, 'string');
      assert.strictEqual(active[W3C_ELEMENT_KEY], active.ELEMENT);
      assert.strictEqual(typeof (await runInjectAtom(window, 'default_content')).WINDOW, 'string');
    });
  });

  describe('a page which declares its own collections', function () {
    const names = ['Map', 'Set', 'WeakMap', 'WeakRef', 'WeakSet'];
    const throwing = ['WeakMap', 'WeakRef'].map(
      (name) => `Object.defineProperty(window, '${name}', {get() { throw new Error('unavailable'); }});`,
    );
    for (const declaration of [
      ...names.flatMap((name) => [`function ${name}() {}`, `class ${name} {}`]),
      ...throwing,
    ]) {
      it(`does not break the atoms: ${declaration}`, async function () {
        // a script element, as a class declared by `eval` stays local to it
        const script = window.document.createElement('script');
        script.textContent = declaration;
        window.document.body.appendChild(script);
        const find = async (selector: string) =>
          await runInjectAtom(window, 'find_element_fragment', ['css selector', selector]);

        const div = await find('#somediv');
        const input = await find('#textinput');
        const checkbox = await find('#checkbox');
        assert.strictEqual((await find('#somediv')).ELEMENT, div.ELEMENT);
        assert.strictEqual(await runInjectAtom(window, 'get_text', [div]), 'This is in #somediv');
        await runInjectAtom(window, 'click', [checkbox]);
        assert.strictEqual(window.document.querySelector<HTMLInputElement>('#checkbox')!.checked, true);
        await runInjectAtom(window, 'type', [input, 'Hi!']);
        assert.strictEqual(window.document.querySelector<HTMLInputElement>('#textinput')!.value, 'Hi!');
        const rawDiv = `document.getElementById('somediv')`;
        assert.strictEqual(await runFragmentAtom(window, 'get_attribute', [rawDiv, `'id'`]), 'somediv');
        assert.strictEqual(await runInjectAtom(window, 'is_displayed', [div]), true);
        window.document.getElementById('somediv')!.remove();
        await assert.rejects(runInjectAtom(window, 'get_text', [div]), errors.StaleElementReferenceError);
      });
    }
  });

  describe('a page which has replaced WeakRef', function () {
    const tagged = `window.WeakRef = class {
      constructor(t) { this.deref = () => t; }
      get [Symbol.toStringTag]() { return 'WeakRef'; }
    };`;
    for (const declaration of ['function WeakRef() {}', 'function WeakRef(t) { this.deref = () => t; }', tagged]) {
      it(`does not keep detached elements in the cache: ${declaration}`, async function () {
        const script = window.document.createElement('script');
        script.textContent = declaration;
        window.document.body.appendChild(script);
        const find = async (selector: string) =>
          await runInjectAtom(window, 'find_element_fragment', ['css selector', selector]);
        const size = () => (window.document as any).$wdc2_.size;
        const addParagraphs = `return Array.from({length: 250}, () => document.body.appendChild(document.createElement('p')));`;

        // each round adds one element which stays
        for (let i = 1; i <= 3; i++) {
          await runInjectAtom(window, 'execute_script', [addParagraphs, []]);
          window.document.querySelectorAll('p').forEach((p) => p.remove());
          window.document.body.insertAdjacentHTML('beforeend', `<b id="live${i}">live</b>`);
          await find(`#live${i}`);
          assert.strictEqual(size(), i);
        }

        const link = await find('#thelink');
        window.document.getElementById('thelink')!.remove();
        await assert.rejects(runInjectAtom(window, 'get_text', [link]), errors.StaleElementReferenceError);
        assert.strictEqual(size(), 3);
      });
    }
  });

  describe('a page which has replaced WeakMap', function () {
    it('does not keep elements as keys of its Map', async function () {
      const script = window.document.createElement('script');
      script.textContent = 'window.WeakMap = Map;';
      window.document.body.appendChild(script);
      const find = async () => await runInjectAtom(window, 'find_element_fragment', ['css selector', '#somediv']);

      const {ELEMENT} = await find();
      assert.strictEqual((await find()).ELEMENT, ELEMENT);
      assert.strictEqual((window.document as any).$wdc2_.ids, undefined);
    });
  });

  describe('frames', function () {
    it('frame_by_id_or_name, frame_by_index and get_frame_window resolve the iframe', async function () {
      assert.strictEqual(typeof (await runInjectAtom(window, 'frame_by_id_or_name', ['frame-one'])).WINDOW, 'string');
      assert.strictEqual(typeof (await runInjectAtom(window, 'frame_by_index', [0])).WINDOW, 'string');

      const frameEl = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#frame1']);
      assert.strictEqual(typeof (await runInjectAtom(window, 'get_frame_window', [frameEl])).WINDOW, 'string');
    });
  });

  describe('storage', function () {
    it('local storage: set/get/keys/size/key/remove/clear round-trip', async function () {
      assert.strictEqual(await runInjectAtom(window, 'get_local_storage_size'), 0);
      await runInjectAtom(window, 'set_local_storage_item', ['foo', 'bar']);
      assert.strictEqual(await runInjectAtom(window, 'get_local_storage_item', ['foo']), 'bar');
      assert.deepStrictEqual(await runInjectAtom(window, 'get_local_storage_keys'), ['foo']);
      assert.strictEqual(await runInjectAtom(window, 'get_local_storage_size'), 1);
      assert.strictEqual(await runFragmentAtom(window, 'get_local_storage_key', ['0']), 'foo');
      assert.strictEqual(await runInjectAtom(window, 'remove_local_storage_item', ['foo']), 'bar');
      assert.strictEqual(await runInjectAtom(window, 'get_local_storage_size'), 0);
      await runInjectAtom(window, 'set_local_storage_item', ['baz', 'qux']);
      await runInjectAtom(window, 'clear_local_storage');
      assert.strictEqual(await runInjectAtom(window, 'get_local_storage_size'), 0);
    });

    for (const [kind, thrown, expected] of [
      ['a DOMException', 'new window.DOMException("full", "InvalidStateError")', errors.UnknownError],
      ['a primitive', '"full"', errors.UnknownError],
      ['null', 'null', errors.UnknownError],
    ] as const) {
      it(`gives an unknown error when the storage throws ${kind}`, async function () {
        window.eval(`window.Storage.prototype.getItem = function () { throw ${thrown}; };`);
        const raw = await runAtom(window, 'get_local_storage_item', ['foo']);
        assert.throws(() => convertJavascriptEvaluationResult(raw), expected);
      });
    }

    it('session storage: set/get/keys/size/key/remove/clear round-trip', async function () {
      assert.strictEqual(await runInjectAtom(window, 'get_session_storage_size'), 0);
      await runInjectAtom(window, 'set_session_storage_item', ['foo', 'bar']);
      assert.strictEqual(await runInjectAtom(window, 'get_session_storage_item', ['foo']), 'bar');
      assert.deepStrictEqual(await runInjectAtom(window, 'get_session_storage_keys'), ['foo']);
      assert.strictEqual(await runInjectAtom(window, 'get_session_storage_size'), 1);
      assert.strictEqual(await runFragmentAtom(window, 'get_session_storage_key', ['0']), 'foo');
      assert.strictEqual(await runInjectAtom(window, 'remove_session_storage_item', ['foo']), 'bar');
      assert.strictEqual(await runInjectAtom(window, 'get_session_storage_size'), 0);
      await runInjectAtom(window, 'set_session_storage_item', ['baz', 'qux']);
      await runInjectAtom(window, 'clear_session_storage');
      assert.strictEqual(await runInjectAtom(window, 'get_session_storage_size'), 0);
    });
  });

  describe('script execution', function () {
    it('execute_script runs arbitrary JS and returns the result', async function () {
      const raw = await runAtom(window, 'execute_script', ['return 1 + 1;', []]);
      assert.strictEqual(convertJavascriptEvaluationResult(crossRealmToLocal(raw)), 2);
    });

    describe('execute_script with a script that returns a promise', function () {
      // as executeAtom calls it: stringify, default window, timeout
      async function runPromiseScript(script: string, timeout?: number): Promise<any> {
        // not runAtom: awaiting it would unwrap the promise
        const raw: any = window.eval(await getScriptForAtom('execute_script', [script, [], true, undefined, timeout]));
        assert.strictEqual(typeof raw?.then, 'function', 'the atom returns a promise');
        return convertJavascriptEvaluationResult(await raw);
      }

      it('resolves with the value of the promise', async function () {
        assert.strictEqual(await runPromiseScript('return Promise.resolve(5);'), 5);
      });

      it('waits for a promise that settles on a later task', async function () {
        assert.strictEqual(await runPromiseScript('return new Promise((r) => setTimeout(() => r(9), 20));'), 9);
      });

      it('resolves an async function', async function () {
        assert.deepStrictEqual(await runPromiseScript('return (async () => [1, 2])();'), [1, 2]);
      });

      it('resolves a promise of an element to an element reference', async function () {
        const el = await runPromiseScript('return Promise.resolve(document.getElementById("somediv"));');
        assert.strictEqual(typeof el[W3C_ELEMENT_KEY], 'string');
      });

      for (const [kind, script] of [
        ['an Error', 'throw new Error("boom");'],
        ['a primitive', 'throw "boom";'],
        ['a DOMException', 'document.createElement("div").appendChild(document);'],
        ['a syntax error', 'return (;'],
        [
          'an object whose marker getter throws',
          "throw {message: 'boom', get isAutomationError() { throw new Error('probe'); }};",
        ],
        ['a spoofed marker with a success code', "throw {message: 'boom', isAutomationError: true, code: 0};"],
        ['a spoofed marker with a stale element code', "throw {message: 'boom', isAutomationError: true, code: 10};"],
        ['a spoofed marker with a stale element code', "throw {message: 'boom', isAutomationError: true, code: 10};"],
        [
          'a spoofed marker whose message getter throws',
          'throw {get message() { throw 1; }, isAutomationError: true, code: 17};',
        ],
      ]) {
        it(`gives a javascript error when the script throws ${kind}`, async function () {
          const raw = await runAtom(window, 'execute_script', [script, [], true]);
          assert.throws(() => convertJavascriptEvaluationResult(raw), errors.JavaScriptError);
        });
      }

      it('keeps the code of an error of the atoms', async function () {
        const args = [[{[W3C_ELEMENT_KEY]: 'not-in-the-cache'}]];
        const raw = await runAtom(window, 'execute_script', ['return arguments[0];', ...args, true]);
        assert.throws(() => convertJavascriptEvaluationResult(raw), errors.StaleElementReferenceError);
      });

      for (const [script, expected] of [
        ['throw new RangeError("bad");', /RangeError: bad/],
        ['throw new TypeError("");', /TypeError/],
        ['throw {reason: "x"};', /"reason":"x"/],
        ['throw Object.create(null);', /The script threw an error/],
      ] as const) {
        it(`reports a readable message for \`${script}\``, async function () {
          const raw = await runAtom(window, 'execute_script', [script, [], true]);
          assert.throws(
            () => convertJavascriptEvaluationResult(raw),
            (err: Error) => {
              assert.ok(err instanceof errors.JavaScriptError);
              assert.match(err.message, expected);
              return true;
            },
          );
        });
      }

      it('gives a javascript error for a rejected promise', async function () {
        await assert.rejects(runPromiseScript('return Promise.reject(new Error("boom"));'), (err: Error) => {
          assert.ok(err instanceof errors.JavaScriptError);
          assert.match(err.message, /boom/);
          return true;
        });
      });

      it('gives a javascript error with a fallback message when the reason has no text', async function () {
        for (const reason of ['Object.create(null)', 'new Error("")', 'undefined']) {
          await assert.rejects(runPromiseScript(`return Promise.reject(${reason});`), (err: Error) => {
            assert.ok(err instanceof errors.JavaScriptError);
            assert.match(err.message, /promise returned by the script was rejected/);
            return true;
          });
        }
      });

      it('gives a javascript error when the value cannot be serialized', async function () {
        await assert.rejects(runPromiseScript('var a = {}; a.a = a; return Promise.resolve(a);'), (err: Error) => {
          assert.ok(err instanceof errors.JavaScriptError);
          assert.match(err.message, /Recursive object/);
          return true;
        });
      });

      it('gives a script timeout when the promise does not settle within the timeout', async function () {
        await assert.rejects(runPromiseScript('return new Promise(() => {});', 50), errors.ScriptTimeoutError);
      });

      it('keeps a timeout of 0: a promise that settles on a later task times out', async function () {
        await assert.rejects(
          runPromiseScript('return new Promise((r) => setTimeout(() => r(9), 20));', 0),
          errors.ScriptTimeoutError,
        );
        assert.strictEqual(await runPromiseScript('return Promise.resolve(5);', 0), 5);
      });

      for (const event of ['unload', 'pagehide']) {
        it(`gives an error on ${event} before the promise settles`, async function () {
          const raw: any = window.eval(
            await getScriptForAtom('execute_script', ['return new Promise(() => {});', [], true]),
          );
          window.dispatchEvent(new window.Event(event));
          await assert.rejects((async () => convertJavascriptEvaluationResult(await raw))(), (err: Error) => {
            assert.ok(err instanceof errors.UnknownError);
            assert.match(err.message, /page unload/);
            return true;
          });
        });
      }

      for (const [kind, script] of [
        ['sync', "return {get a() { throw 'boom'; }};"],
        ['promise', "return Promise.resolve({get a() { throw 'boom'; }});"],
        [
          'promise (marker getter)',
          "return Promise.resolve({get a() { throw {message: 'boom', get isAutomationError() { throw new Error('probe'); }}; }});",
        ],
      ]) {
        it(`gives a javascript error when a ${kind} value throws a primitive while serialized`, async function () {
          const atom = await getScriptForAtom('execute_script', [script, [], true]);
          const raw = await Promise.race([
            (async () => window.eval(atom))(),
            new Promise((resolve) => setTimeout(() => resolve('still waiting'), 1000)),
          ]);
          assert.throws(
            () => convertJavascriptEvaluationResult(raw),
            (err: Error) => {
              assert.ok(err instanceof errors.JavaScriptError, String(raw));
              assert.match(err.message, /boom/);
              return true;
            },
          );
        });
      }

      it('adopts a thenable that resolves with another thenable', async function () {
        assert.strictEqual(
          await runPromiseScript('return {then(r) { r({then(r2) { r2(Promise.resolve(5)); }}); }};'),
          5,
        );
      });

      it('returns a native promise when the page uses zone.js', async function () {
        // Runtime.awaitPromise accepts only a native promise. zone.js replaces window.Promise and
        // also patches the native then() to return its own promise.
        const NativePromise = (window as any).Promise;
        const nativeThen = NativePromise.prototype.then;
        window.eval(`((N, nativeThen) => {
          class ZoneAwarePromise {
            constructor(executor) { this.p = Reflect.construct(N, [executor]); }
            then(a, b) { return new ZoneAwarePromise((res, rej) => nativeThen.call(nativeThen.call(this.p, a, b), res, rej)); }
            static resolve(v) { return new ZoneAwarePromise((r) => r(v)); }
          }
          N.prototype.then = function (a, b) { return new ZoneAwarePromise((res, rej) => nativeThen.call(nativeThen.call(this, a, b), res, rej)); };
          window.Promise = ZoneAwarePromise;
        })(window.Promise, window.Promise.prototype.then);`);
        try {
          const raw: any = window.eval(
            await getScriptForAtom('execute_script', ['return Promise.resolve(5);', [], true]),
          );
          assert.ok(raw instanceof NativePromise, 'the atom returns a native promise');
          assert.strictEqual(convertJavascriptEvaluationResult(await raw), 5);
        } finally {
          (window as any).Promise = NativePromise;
          NativePromise.prototype.then = nativeThen;
        }
      });

      it('limits the timeout to one hour', async function () {
        const pageSetTimeout = window.setTimeout;
        const delays: unknown[] = [];
        (window as any).setTimeout = (fn: () => void, delay?: number) => {
          delays.push(delay);
          return pageSetTimeout.call(window, fn, delay);
        };
        try {
          const script = 'return new Promise((r) => setTimeout(() => r(9), 20));';
          assert.strictEqual(await runPromiseScript(script, 2 * 60 * 60 * 1000), 9);
        } finally {
          window.setTimeout = pageSetTimeout;
        }
        assert.deepStrictEqual(
          delays.toSorted((a, b) => Number(a) - Number(b)),
          [20, 60 * 60 * 1000],
        );
      });

      it('executeAtom gives the settled value with the real atom, as WebKit answers', async function () {
        // WebKit: evaluate gives primitives by value, objects by objectId
        const objects = new Map<string, unknown>();
        const send = async (method: string, opts: any) => {
          if (method === 'Runtime.evaluate') {
            const value = window.eval(opts.expression);
            if (opts.returnByValue || typeof value !== 'object') {
              return crossRealmToLocal(value);
            }
            const objectId = `object-${objects.size}`;
            objects.set(objectId, value);
            return {result: {type: 'object', className: 'Promise', objectId}};
          }
          assert.strictEqual(method, 'Runtime.awaitPromise');
          return crossRealmToLocal(await objects.get(opts.promiseObjectId));
        };
        const ctx: any = {
          _appIdKey: 'appId',
          _pageIdKey: 'pageId',
          log: {debug: () => {}},
          _rpcClient: {isConnected: true, send, waitForPage: async () => {}},
          requireRpcClient() {
            return this._rpcClient;
          },
        };

        const run = (script: string, timeoutMs?: number) =>
          executeAtom.call(ctx, 'execute_script', [script, []], [], {timeoutMs});
        assert.strictEqual(await run('return new Promise((r) => setTimeout(() => r(7), 10));'), 7);
        assert.strictEqual(await run('return 1 + 1;'), 2);
        assert.strictEqual(objects.size, 1);
        await assert.rejects(run('return Promise.reject(new Error("boom"));'), errors.JavaScriptError);
        await assert.rejects(run('return new Promise(() => {});', 20), errors.ScriptTimeoutError);
      });

      it('returns a value that is not a thenable synchronously', async function () {
        const raw = await runAtom(window, 'execute_script', ['return {then: 1};', [], true]);
        assert.strictEqual(typeof raw, 'string');
        assert.deepStrictEqual(convertJavascriptEvaluationResult(raw), {then: 1});
      });
    });

    it('execute_async_script invokes the provided callback with the result', async function () {
      const promiseName = 'atomsSpecAsyncResult';
      const asyncCallback = `function (res) { window.${promiseName} = res; }`;
      const script = await getScriptForAtom(
        'execute_async_script',
        ['arguments[arguments.length - 1](123);', [], 1000],
        [],
        asyncCallback,
      );
      window.eval(script);
      assert.strictEqual(convertJavascriptEvaluationResult(crossRealmToLocal((window as any)[promiseName])), 123);
    });
  });

  describe('execute_async_script errors', function () {
    for (const [kind, script] of [
      ['an Error', 'throw new Error("boom");'],
      ['null', 'throw null;'],
      ['a primitive', 'throw "boom";'],
      ['a DOMException', 'document.createElement("div").appendChild(document);'],
      ['a syntax error', 'return (;'],
      [
        'an object whose marker getter throws',
        "throw {message: 'boom', get isAutomationError() { throw new Error('probe'); }};",
      ],
      ['a spoofed marker with a success code', "throw {message: 'boom', isAutomationError: true, code: 0};"],
      [
        'a spoofed marker whose message getter throws',
        'throw {get message() { throw 1; }, isAutomationError: true, code: 17};',
      ],
    ]) {
      it(`gives a javascript error when the script throws ${kind}`, async function () {
        const callback = 'function (res) { window.atomsSpecAsyncError = res; }';
        window.eval(await getScriptForAtom('execute_async_script', [script, [], 1000], [], callback));
        assert.throws(
          () => convertJavascriptEvaluationResult(crossRealmToLocal((window as any).atomsSpecAsyncError)),
          errors.JavaScriptError,
        );
      });
    }

    it('keeps the code of an error of the atoms', async function () {
      const callback = 'function (res) { window.atomsSpecAsyncError = res; }';
      const args = ['arguments[arguments.length - 1](1);', [{[W3C_ELEMENT_KEY]: 'not-in-the-cache'}], 1000];
      window.eval(await getScriptForAtom('execute_async_script', args, [], callback));
      assert.throws(
        () => convertJavascriptEvaluationResult(crossRealmToLocal((window as any).atomsSpecAsyncError)),
        errors.StaleElementReferenceError,
      );
    });

    for (const event of ['unload', 'pagehide']) {
      it(`gives an error on ${event} before the callback is called`, async function () {
        const callback = 'function (res) { window.atomsSpecAsyncError = res; }';
        window.eval(await getScriptForAtom('execute_async_script', ['', [], 1000], [], callback));
        window.dispatchEvent(new window.Event(event));
        assert.throws(
          () => convertJavascriptEvaluationResult(crossRealmToLocal((window as any).atomsSpecAsyncError)),
          (err: Error) => err instanceof errors.UnknownError && /page unload/.test(err.message),
        );
      });
    }

    it('sends one response when the callback is called synchronously and onDone throws', async function () {
      const atom = (await getAtom('execute_async_script')).toString('utf8');
      let calls = 0;
      (window as any).atomsSpecOnDone = () => {
        calls++;
        throw new Error('onDone failed');
      };
      window.eval(`(${atom})('arguments[0](1);', [], 1000, window.atomsSpecOnDone, true)`);
      assert.strictEqual(calls, 1);
    });
  });

  describe('automation atoms', function () {
    // Automation.evaluateJavaScriptFunction relays only the message of a thrown error
    it('embeds the W3C state of a thrown BotError in the message of a plain Error', async function () {
      const atom = window.eval(`(${await getAutomationAtomScript('clear')})`) as (el: unknown) => void;
      assert.throws(
        () => atom(window.document.getElementById('somediv')),
        (err: Error) => {
          assert.deepStrictEqual(JSON.parse(err.message), {
            state: 'invalid element state',
            message: 'Element must be user-editable in order to clear it.',
          });
          return true;
        },
      );
    });
  });

  describe('html5 storage/geolocation', function () {
    it('get_location resolves the position via navigator.geolocation', async function () {
      (window.navigator as any).geolocation = {
        getCurrentPosition: (success: (pos: any) => void) =>
          success({coords: {latitude: 1, longitude: 2}, timestamp: 0}),
      };
      (window as any).__atomsSpecLocation = undefined;
      const src = (await getAtom('get_location')).toString('utf8');
      window.eval(`(${src})(function (pos) { window.__atomsSpecLocation = pos; })`);
      assert.strictEqual((window as any).__atomsSpecLocation.coords.latitude, 1);
    });
  });

  describe('element cache', function () {
    it('get_element_from_cache resolves a previously found element by its cache key', async function () {
      const el = await runInjectAtom(window, 'find_element_fragment', ['css selector', '#somediv']);
      const resolved = await runFragmentAtom(window, 'get_element_from_cache', [JSON.stringify(el.ELEMENT)]);
      assert.strictEqual(resolved, window.document.getElementById('somediv'));
    });
  });
});
