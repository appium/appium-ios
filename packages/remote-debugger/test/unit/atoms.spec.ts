import assert from 'node:assert/strict';
import {describe, it, beforeEach} from 'node:test';

import {errors} from '@appium/base-driver';
import {util} from '@appium/support';
import type {Page} from 'playwright-core';

import {getAtom, getScriptForAtom} from '../../lib/atoms.js';
import {executeAtom} from '../../lib/mixins/execute.js';
import {getAutomationAtomScript} from '../../lib/rpc/automation/atoms.js';
import {convertJavascriptEvaluationResult} from '../../lib/utils/javascript.js';
import {openPage} from './helpers/webkit.js';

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
  <!-- a gap, as the "below" locator misses adjacent boxes whose edges differ by float rounding -->
  <div id="rel-top" class="rel-fixture" style="margin-bottom:20px">Top</div>
  <div id="rel-bottom" class="rel-fixture">Bottom</div>
</body></html>`;

async function runAtom(page: Page, atom: string, args: any[] = [], frames: string[] = []): Promise<any> {
  return await page.evaluate(await getScriptForAtom(atom, args, frames));
}

// Atoms under the `webdriver.atoms.inject.*` namespace return a JSON string encoding
// `{status, value}` (Selenium's wire-protocol response shape, now with a W3C error string
// alongside the legacy status code on failure); this mirrors how
// `executeAtom`/`convertJavascriptEvaluationResult` unwrap a real Runtime.evaluate result.
async function runInjectAtom(page: Page, atom: string, args: any[] = [], frames: string[] = []): Promise<any> {
  return convertJavascriptEvaluationResult(await runAtom(page, atom, args, frames));
}

// A handful of atoms (bot.locators.findElement, webdriver.atoms.element.attribute.get,
// bot.dom.getEffectiveStyle, bot.dom.isEditable/isFocusable/isInteractable,
// bot.inject.cache.getElement) take a raw `!Element`/locator argument directly rather than the
// JSON-serializable `{ELEMENT: key}` handle the inject atoms use, so they can't go through
// `getScriptForAtom`'s arg-stringification. Build the invocation with the element looked up live
// inside the page instead.
async function fragmentScript(atom: string, rawArgs: string[]): Promise<string> {
  const atomSrc = (await getAtom(atom)).toString('utf8');
  return `(${atomSrc})(${rawArgs.join(',')})`;
}

async function runFragmentAtom(page: Page, atom: string, rawArgs: string[]): Promise<any> {
  return await page.evaluate(await fragmentScript(atom, rawArgs));
}

describe('atoms (green path, WebKit, mobile Safari)', function () {
  let page: Page;

  beforeEach(async function () {
    page = await openPage(FIXTURE_HTML);
  });

  async function addScript(source: string): Promise<void> {
    // a script element, as a class declared by `eval` stays local to it
    await page.evaluate((textContent) => {
      document.body.appendChild(Object.assign(document.createElement('script'), {textContent}));
    }, source);
  }

  /** Records the events of the given types which reach `selector`, see `recordedEvents`. */
  async function recordEvents(selector: string, types: string[]): Promise<void> {
    await page.$eval(
      selector,
      (el, eventTypes) => {
        const events: string[] = ((window as any).__events = []);
        for (const type of eventTypes) {
          el.addEventListener(type, () => events.push(type));
        }
      },
      types,
    );
  }

  async function recordedEvents(): Promise<string[]> {
    return await page.evaluate<string[]>('window.__events');
  }

  describe('locators', function () {
    it('find_element_fragment finds an element by css selector', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#somediv']);
      assert.strictEqual(typeof el.ELEMENT, 'string');
      // The W3C web element identifier must be present alongside the legacy key, with the same value.
      assert.strictEqual(el[W3C_ELEMENT_KEY], el.ELEMENT);
    });

    it('find_element_fragment returns null when nothing matches', async function () {
      assert.strictEqual(await runInjectAtom(page, 'find_element_fragment', ['css selector', '#nope']), null);
    });

    it('find_elements finds all matching elements', async function () {
      const els = await runInjectAtom(page, 'find_elements', ['css selector', 'div']);
      assert.strictEqual(els.length, 4);
    });

    it('find_element (fragment) locates the same node as a native DOM lookup', async function () {
      const script = await fragmentScript('find_element', [`{id: 'somediv'}`]);
      assert.ok(await page.evaluate(`${script} === document.getElementById('somediv')`));
    });

    it('find_element_fragment accepts a root element referenced by either ELEMENT or the W3C key', async function () {
      const root = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#theform']);
      const viaLegacyKey = await runInjectAtom(page, 'find_element_fragment', [
        'css selector',
        '#submitbtn',
        {ELEMENT: root.ELEMENT},
      ]);
      const viaW3cKey = await runInjectAtom(page, 'find_element_fragment', [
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
      await page.$eval('#somediv', (div) => div.classList.add('sm:flex', 'w-1/2', '2xl'));
      for (const name of ['sm:flex', 'w-1/2', '2xl']) {
        const el = await runInjectAtom(page, 'find_element_fragment', ['class name', name]);
        assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'id']), 'somediv', name);
        assert.strictEqual((await runInjectAtom(page, 'find_elements', ['class name', name])).length, 1, name);
      }
    });

    it('class name accepts a name with a no-break space, which does not separate classes', async function () {
      for (const name of ['a\u00a0b', '\u00a0foo', 'foo\u00a0', '\u00a0']) {
        await page.evaluate((value) => (document.getElementById('somediv')!.className = value), name);
        const found = await runInjectAtom(page, 'find_elements', ['class name', ` ${name}\t`]);
        assert.strictEqual(found.length, 1, JSON.stringify(name));
      }
    });

    it('class name searches within a shadow root', async function () {
      await page.$eval('#somediv', (host) => {
        host.attachShadow({mode: 'open'}).innerHTML = '<span id="inner" class="sm:flex"></span>';
      });
      const root = await runInjectAtom(page, 'execute_script', [
        'return document.getElementById("somediv").shadowRoot;',
        [],
        true,
      ]);
      const el = await runInjectAtom(page, 'find_element_fragment', ['class name', 'sm:flex', root]);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'id']), 'inner');
    });

    it('id, name and tag name search within a shadow root', async function () {
      await page.$eval('#somediv', (host) => {
        host.attachShadow({mode: 'open'}).innerHTML = '<span id="1st" name="n" class="x"></span>';
      });
      const root = await runInjectAtom(page, 'execute_script', [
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
        const el = await runInjectAtom(page, 'find_element_fragment', [strategy, value, root]);
        assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'class']), 'x', strategy);
        assert.strictEqual((await runInjectAtom(page, 'find_elements', [strategy, value, root])).length, 1, strategy);
      }
    });

    it('id and name match any value exactly', async function () {
      const div = (await page.$('#somediv'))!;
      for (const value of ['a b', `q'u"o\\te`, '1.2:3', 'line\nbreak', '"] div']) {
        await div.evaluate((el, v) => {
          el.id = v;
          el.setAttribute('name', v);
        }, value);
        for (const strategy of ['id', 'name']) {
          assert.strictEqual((await runInjectAtom(page, 'find_elements', [strategy, value])).length, 1, value);
        }
      }
    });

    it('id is case-sensitive on a quirks mode page too', async function () {
      const quirks = await openPage('<div id="Foo"></div>');
      assert.strictEqual(await quirks.evaluate(() => document.compatMode), 'BackCompat');
      assert.deepStrictEqual(await runInjectAtom(quirks, 'find_elements', ['id', 'foo']), []);
      assert.strictEqual(await runInjectAtom(quirks, 'find_element_fragment', ['id', 'foo']), null);
      assert.strictEqual((await runInjectAtom(quirks, 'find_elements', ['id', 'Foo'])).length, 1);
    });

    it('works on a page which replaces CSS, Array.from and the event constructors', async function () {
      await page.evaluate(() => {
        const div = document.getElementById('somediv')!;
        div.className = 'q"u';
        div.setAttribute('name', 'q"u');
        const script = document.createElement('script');
        // like Prototype.js, whose `Array.from` ignores the map function
        script.textContent = `var CSS = {}; function Event() {} function MouseEvent() {}
          function KeyboardEvent() {} function InputEvent() {}
          Array.from = (items) => Array.prototype.slice.call(items);`;
        document.body.appendChild(script);
      });
      for (const [strategy, value] of [
        ['id', 'textinput'],
        ['name', 'q"u'],
        ['class name', 'q"u'],
      ]) {
        assert.ok(await runInjectAtom(page, 'find_element_fragment', [strategy, value]), strategy);
      }
      const input = await runInjectAtom(page, 'find_element_fragment', ['id', 'textinput']);
      await runInjectAtom(page, 'type', [input, ['ab']]);
      await runInjectAtom(page, 'click', [input]);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [input, 'value']), 'ab');
    });

    it('type leaves the value of range, date and color inputs on Backspace', async function () {
      for (const [type, value] of [
        ['range', '80'],
        ['date', '2027-01-02'],
        ['color', '#ff0000'],
      ]) {
        await page.setContent(`<input id="field" type="${type}" value="${value}">`);
        const input = await runInjectAtom(page, 'find_element_fragment', ['id', 'field']);
        await runInjectAtom(page, 'type', [input, ['\uE003']]);
        assert.strictEqual(await page.inputValue('#field'), value, type);
      }
    });

    it('searches a form whose controls shadow its query methods', async function () {
      await page.evaluate(() => {
        const input = document.getElementById('submitbtn')!;
        input.setAttribute('name', 'go');
        input.className = 'go';
        const form = document.getElementById('theform') as HTMLFormElement;
        // WebKit puts named controls over the form's own properties
        for (const name of ['querySelector', 'querySelectorAll', 'getElementsByTagName']) {
          form.appendChild(document.createElement('button')).name = name;
        }
        if (form.querySelector instanceof Function) {
          throw new Error('the form controls do not shadow its methods');
        }
      });
      const root = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#theform']);
      for (const [strategy, value] of [
        ['id', 'submitbtn'],
        ['name', 'go'],
        ['class name', 'go'],
        ['css selector', 'input'],
        ['tag name', 'input'],
      ]) {
        assert.ok(await runInjectAtom(page, 'find_element_fragment', [strategy, value, root]), strategy);
        assert.strictEqual((await runInjectAtom(page, 'find_elements', [strategy, value, root])).length, 1, strategy);
      }
    });

    it('id and name tell U+0000 and lone surrogates from U+FFFD', async function () {
      const div = (await page.$('#somediv'))!;
      const count = async (strategy: string, value: string) =>
        (await runInjectAtom(page, 'find_elements', [strategy, value])).length;
      for (const [actual, other] of [
        ['a\0', 'a\uFFFD'],
        ['a\uFFFD', 'a\0'],
        ['a\uD800', 'a\uFFFD'],
        ['a\uFFFD', 'a\uD800'],
        ['a\uFFFD', 'a\uDFFF'],
        ['a\u{1F600}', 'a\uD83D'],
      ]) {
        await div.evaluate((el, v) => {
          el.id = v;
          el.setAttribute('name', v);
        }, actual);
        for (const strategy of ['id', 'name']) {
          assert.strictEqual(await count(strategy, actual), 1, strategy);
          assert.strictEqual(await count(strategy, other), 0, strategy);
        }
      }
    });

    it('class name rejects a blank or compound name, whatever whitespace separates it', async function () {
      for (const name of ['  ', 'testclass other', 'testclass\tother']) {
        await assert.rejects(
          runInjectAtom(page, 'find_element_fragment', ['class name', name]),
          errors.InvalidSelectorError,
        );
      }
    });

    it('xpath finds an element by an XPath expression', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['xpath', '//*[@id="somediv"]']);
      assert.strictEqual(await runInjectAtom(page, 'get_text', [el]), 'This is in #somediv');
    });

    it('class name finds an element by its class attribute', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['class name', 'testclass']);
      assert.strictEqual(await runInjectAtom(page, 'get_text', [el]), 'This is in #somediv');
    });

    it('name finds an element by its name attribute', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['name', 'textinputname']);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'id']), 'textinput');
    });

    it('tag name finds an element by its tag', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['tag name', 'select']);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'id']), 'theselect');
    });

    it('link text and partial link text find an anchor by its visible text', async function () {
      const byFullText = await runInjectAtom(page, 'find_element_fragment', ['link text', 'Click Here']);
      const byPartialText = await runInjectAtom(page, 'find_element_fragment', ['partial link text', 'Click']);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [byFullText, 'id']), 'thelink');
      assert.strictEqual(byPartialText.ELEMENT, byFullText.ELEMENT);
    });

    it('relative locator filters candidates by spatial position', async function () {
      const target = {root: {'class name': 'rel-fixture'}, filters: [{kind: 'below', args: [{id: 'rel-top'}]}]};
      const found = await runInjectAtom(page, 'find_elements', ['relative', target]);
      assert.strictEqual(found.length, 1);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [found[0], 'id']), 'rel-bottom');
    });
  });

  describe('errors', function () {
    it('a failed atom throws the Appium error class matching its W3C error string', async function () {
      await assert.rejects(
        runInjectAtom(page, 'find_element_fragment', ['css selector', '#somediv', {ELEMENT: 'bogus-cache-key'}]),
        errors.StaleElementReferenceError,
      );
    });

    it('a successful result shaped like an error (a plain `error` property) is not mistaken for a failure', async function () {
      const raw = await runAtom(page, 'execute_script', ['return {error: "not a real WebDriver error"};', []]);
      const result = convertJavascriptEvaluationResult(raw);
      assert.deepStrictEqual(result, {error: 'not a real WebDriver error'});
    });
  });

  describe('element state and text', function () {
    it('get_text returns the visible text of an element', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#somediv']);
      assert.strictEqual(await runInjectAtom(page, 'get_text', [el]), 'This is in #somediv');
    });

    it('get_text reads slots in a shadow root, and <content>/<shadow> as plain elements', async function () {
      await page.$eval('#somediv', (host) => {
        host.innerHTML = '<span slot="a">assigned</span>';
        host.attachShadow({mode: 'open'}).innerHTML =
          '<p><slot name="a">unused</slot></p><p><slot name="b">fallback</slot></p>' +
          '<p><content>content</content></p><p><shadow>shadow</shadow></p>';
      });
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#somediv']);
      assert.strictEqual(await runInjectAtom(page, 'get_text', [el]), 'assigned\nfallback\ncontent\nshadow');
    });

    it('is_displayed is true for a visible element and false for display:none', async function () {
      const visible = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#somediv']);
      const hidden = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#hiddendiv']);
      assert.strictEqual(await runInjectAtom(page, 'is_displayed', [visible]), true);
      assert.strictEqual(await runInjectAtom(page, 'is_displayed', [hidden]), false);
    });

    it('is_enabled reflects the disabled attribute', async function () {
      const enabled = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#somediv']);
      const disabled = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#disabledbtn']);
      assert.strictEqual(await runInjectAtom(page, 'is_enabled', [enabled]), true);
      assert.strictEqual(await runInjectAtom(page, 'is_enabled', [disabled]), false);
    });

    it('is_selected reflects an option/checkbox selection state', async function () {
      const opt = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#opt2']);
      assert.strictEqual(await runInjectAtom(page, 'is_selected', [opt]), true);
    });

    it('get_size returns numeric element dimensions', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#somediv']);
      const size = await runInjectAtom(page, 'get_size', [el]);
      assert.strictEqual(typeof size.width, 'number');
      assert.strictEqual(typeof size.height, 'number');
    });

    it('get_top_left_coordinates returns numeric x/y coordinates', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#somediv']);
      const coords = await runInjectAtom(page, 'get_top_left_coordinates', [el]);
      assert.strictEqual(typeof coords.x, 'number');
      assert.strictEqual(typeof coords.y, 'number');
    });

    it('get_value_of_css_property returns a computed style value', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#somediv']);
      assert.strictEqual(await runInjectAtom(page, 'get_value_of_css_property', [el, 'display']), 'block');
    });

    it('get_attribute_value and get_attribute (fragment) return the requested attribute', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#somediv']);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'id']), 'somediv');
      assert.strictEqual(
        await runFragmentAtom(page, 'get_attribute', [`document.getElementById('somediv')`, `'id'`]),
        'somediv',
      );
    });

    it('get_effective_style (fragment) returns a computed style value', async function () {
      assert.strictEqual(
        await runFragmentAtom(page, 'get_effective_style', [`document.getElementById('somediv')`, `'display'`]),
        'block',
      );
    });

    it('is_editable / is_focusable / is_interactable (fragment) reflect a normal text input', async function () {
      const elSrc = `document.getElementById('textinput')`;
      assert.strictEqual(await runFragmentAtom(page, 'is_editable', [elSrc]), true);
      assert.strictEqual(await runFragmentAtom(page, 'is_focusable', [elSrc]), true);
      assert.strictEqual(await runFragmentAtom(page, 'is_interactable', [elSrc]), true);
    });
  });

  describe('interaction', function () {
    it('type enters text, get_attribute_value reads it back, clear resets it', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#textinput']);
      await runInjectAtom(page, 'type', [el, 'hello world']);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'value']), 'hello world');
      await runInjectAtom(page, 'clear', [el]);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'value']), '');
    });

    it('type dispatches standard KeyboardEvent.key/.code values, not just legacy keyCode', async function () {
      // Widgets that read the modern KeyboardEvent API (e.g. a masked/segmented input's own
      // per-keystroke validation) see nothing usable from keyCode/charCode alone (appium/appium#16697).
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#textinput']);
      await page.$eval('#textinput', (input) => {
        (window as any).__seenKeys = [];
        input.addEventListener('keydown', (e: any) => (window as any).__seenKeys.push([e.key, e.code]));
      });
      const backspace = String.fromCharCode(0xe003);
      await runInjectAtom(page, 'type', [el, `7${backspace}`]);
      assert.deepStrictEqual(await page.evaluate('window.__seenKeys'), [
        ['7', 'Digit7'],
        ['Backspace', 'Backspace'],
      ]);
    });

    /** A host with an open shadow root of `html`, and the element of `id` in it. */
    async function findInShadowRoot(html: string, id: string): Promise<unknown> {
      await page.$eval('#somediv', (host, content) => (host.attachShadow({mode: 'open'}).innerHTML = content), html);
      const root = await runInjectAtom(page, 'execute_script', [
        'return document.getElementById("somediv").shadowRoot;',
        [],
        true,
      ]);
      return await runInjectAtom(page, 'find_element_fragment', ['id', id, root]);
    }

    it('type writes forwards into a contenteditable inside a shadow root', async function () {
      const el = await findInShadowRoot('<div id="inner" contenteditable>xy</div>', 'inner');
      await runInjectAtom(page, 'type', [el, 'abc']);
      assert.strictEqual(await page.locator('#inner').textContent(), 'xyabc');
    });

    it('type fires KeyboardEvent and InputEvent instances which leave a shadow root', async function () {
      await page.evaluate(() => {
        const keys: unknown[] = ((window as any).__keys = []);
        const inputs: unknown[] = ((window as any).__inputs = []);
        for (const type of ['keydown', 'keypress', 'keyup']) {
          document.addEventListener(type, (e: any) =>
            keys.push([e.type, e instanceof KeyboardEvent, e.key, e.keyCode, e.charCode]),
          );
        }
        document.addEventListener('input', (e: any) => inputs.push([e instanceof InputEvent, e.inputType, e.data]));
      });
      const el = await findInShadowRoot('<textarea id="inner"></textarea>', 'inner');
      const [backspace, enter, home, del] = [0xe003, 0xe007, 0xe011, 0xe017].map((c) => String.fromCharCode(c));

      await runInjectAtom(page, 'type', [el, 'a']);
      assert.deepStrictEqual(await page.evaluate('window.__keys'), [
        ['keydown', true, 'a', 65, 0],
        ['keypress', true, 'a', 97, 97],
        ['keyup', true, 'a', 65, 0],
      ]);

      await runInjectAtom(page, 'type', [el, `${backspace}b${home}${del}${enter}`]);
      await runInjectAtom(page, 'type', [el, 'c']);
      await runInjectAtom(page, 'clear', [el]);
      assert.deepStrictEqual(await page.evaluate('window.__inputs'), [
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
      await page.evaluate(() => {
        const locations: unknown[] = ((window as any).__locations = []);
        document.addEventListener('keydown', (e) => locations.push([e.code, e.location]));
      });
      const el = await runInjectAtom(page, 'find_element_fragment', ['id', 'textinput']);
      const keys = [0xe008, 0xe01a, 0xe012].map((c) => String.fromCharCode(c)).join('');
      await runInjectAtom(page, 'type', [el, keys]);
      assert.deepStrictEqual(await page.evaluate('window.__locations'), [
        ['ShiftLeft', 1],
        ['Numpad0', 3],
        ['ArrowLeft', 0],
      ]);
    });

    it('type fires a plain input event on a date input, which leaves a shadow root', async function () {
      await page.evaluate(() => {
        const inputs: boolean[] = ((window as any).__inputs = []);
        document.addEventListener('input', (e) => inputs.push(e instanceof InputEvent));
      });
      const el = await findInShadowRoot('<input id="date" type="date">', 'date');
      await runInjectAtom(page, 'type', [el, '2020-01-02']);
      assert.deepStrictEqual(await page.evaluate('window.__inputs'), [false]);
    });

    it('clear fires input on a contenteditable only if there is content to remove', async function () {
      await page.$eval('#somediv', (div) => {
        div.innerHTML = '<img>';
        div.setAttribute('contenteditable', 'true');
        const inputs: unknown[] = ((window as any).__inputs = []);
        div.addEventListener('input', (e: any) => inputs.push([e instanceof InputEvent, e.inputType, e.data]));
      });
      const el = await runInjectAtom(page, 'find_element_fragment', ['id', 'somediv']);
      await runInjectAtom(page, 'clear', [el]);
      await runInjectAtom(page, 'clear', [el]);
      assert.deepStrictEqual(await page.evaluate('window.__inputs'), [[true, 'deleteContentBackward', null]]);
    });

    describe('type into a contenteditable', function () {
      /** `onBeforeInput` runs in the page, for every event which gets recorded. */
      async function typeAndRecord(keys: string, onBeforeInput?: (e: any, div: any) => void): Promise<unknown> {
        await page.$eval(
          '#somediv',
          (div, source) => {
            const handler = source ? window.eval(`(${source})`) : undefined;
            div.textContent = 'ab';
            div.setAttribute('contenteditable', 'true');
            const events: unknown[] = ((window as any).__events = []);
            for (const type of ['beforeinput', 'textInput', 'input']) {
              div.addEventListener(type, (e: any) => {
                events.push([e.type, e.inputType]);
                handler?.(e, div);
              });
            }
          },
          onBeforeInput?.toString(),
        );
        const el = await runInjectAtom(page, 'find_element_fragment', ['id', 'somediv']);
        await runInjectAtom(page, 'type', [el, keys]);
        return await page.evaluate('window.__events');
      }

      const text = () => page.textContent('#somediv');
      const selected = () => page.evaluate(() => String(getSelection()));
      const [backspace, shift, end, home, left, right, del] = [
        0xe003, 0xe008, 0xe010, 0xe011, 0xe012, 0xe014, 0xe017,
      ].map((c) => String.fromCharCode(c));
      const cancel = (e: any) => e.preventDefault();

      it('edits text next to non-editable content', async function () {
        await page.$eval('#somediv', (div) => {
          div.innerHTML = 'hi <span contenteditable="false">@bob</span>!?';
          div.setAttribute('contenteditable', 'true');
        });
        const el = await runInjectAtom(page, 'find_element_fragment', ['id', 'somediv']);
        await runInjectAtom(page, 'type', [el, `${backspace}${shift}${left}${shift}q`]);
        assert.strictEqual(await text(), 'hi @bobq');
      });

      it('names a forward deletion the same before and after it', async function () {
        const events = (await typeAndRecord(`${home}${del}`)) as [string, string?][];
        assert.deepStrictEqual(
          events.filter(([type]) => type !== 'textInput'),
          [
            ['beforeinput', 'deleteContentForward'],
            ['input', 'deleteContentForward'],
          ],
        );
      });

      it('fires nothing more if beforeinput is cancelled', async function () {
        const events = await typeAndRecord(`z${home}${del}`, cancel);
        assert.deepStrictEqual(events, [
          ['beforeinput', 'insertText'],
          ['beforeinput', 'deleteContentForward'],
        ]);
        assert.strictEqual(await text(), 'ab');
      });

      it('keeps the caret position when the page applies a cancelled edit itself', async function () {
        await typeAndRecord(`c${shift}${left}`, (e, div) => {
          e.preventDefault();
          div.textContent += e.data;
          getSelection()!.collapse(div.firstChild, div.textContent.length);
        });
        assert.strictEqual(await selected(), 'c');
      });

      it('keeps the direction of a selection when an insertion is cancelled', async function () {
        // releasing all modifiers is the second SHIFT
        await typeAndRecord(`${home}${shift}${right}x${right}${shift}`, cancel);
        assert.strictEqual(await selected(), 'ab');
      });

      for (const [label, key] of [
        ['Backspace', backspace],
        ['Delete', del],
      ]) {
        it(`keeps the direction of a selection when ${label} is cancelled`, async function () {
          const shiftLeft = `${shift}${left}${shift}`;
          await typeAndRecord(`${shiftLeft}${key}${shiftLeft}`, cancel);
          assert.strictEqual(await selected(), 'ab');
        });
      }

      for (const [label, keys, expected] of [
        ['Backspace', `${backspace}x`, 'abx'],
        ['Delete', `${home}${del}x`, 'xab'],
      ]) {
        it(`leaves no range selected after a cancelled ${label}`, async function () {
          await typeAndRecord(keys, (e) => {
            if (e.inputType?.startsWith('delete')) {
              e.preventDefault();
            }
          });
          assert.strictEqual(await text(), expected);
        });
      }

      it('fires only beforeinput on Backspace at the start', async function () {
        // which is where an editor deletes e.g. an image itself
        assert.deepStrictEqual(await typeAndRecord(`${home}${backspace}`), [['beforeinput', 'deleteContentBackward']]);
        assert.strictEqual(await text(), 'ab');
      });

      for (const [label, html, keys, expected] of [
        ['Backspace across paragraphs', '<p>ab</p><p>c</p>', `${backspace}x`, '<p>ab</p><p>x</p>'],
        ['Backspace across formatting', '<b>ab</b><i>c</i>', `${backspace}x`, '<b>ab</b><i>x</i>'],
        ['focusing an editor of an image', '<img>', 'x', '<img>x'],
        ['End in an editor of an image', '<img>', `${home}${end}x`, '<img>x'],
      ]) {
        it(`types at the end of what is left after ${label}`, async function () {
          await page.$eval(
            '#somediv',
            (div, content) => {
              div.innerHTML = content;
              div.setAttribute('contenteditable', 'true');
            },
            html,
          );
          const el = await runInjectAtom(page, 'find_element_fragment', ['id', 'somediv']);
          await runInjectAtom(page, 'type', [el, keys]);
          assert.strictEqual(await page.innerHTML('#somediv'), expected);
        });
      }

      it('types on after Backspace in an emptied element', async function () {
        await typeAndRecord(`${backspace.repeat(3)}x`);
        assert.strictEqual(await text(), 'x');
      });

      for (const [label, key] of [
        ['Backspace', backspace],
        ['Delete', del],
        ['a character', 'x'],
      ]) {
        it(`keeps the anchor and focus of a selection when ${label} is cancelled`, async function () {
          await page.$eval('#somediv', (div) => {
            div.textContent = 'abcd';
            div.setAttribute('contenteditable', 'true');
            (div as HTMLElement).focus();
            getSelection()!.setBaseAndExtent(div.firstChild!, 3, div.firstChild!, 1);
            div.addEventListener('beforeinput', (e) => {
              const sel = getSelection()!;
              (window as any).__seen = [sel.anchorOffset, sel.focusOffset];
              e.preventDefault();
            });
          });
          const el = await runInjectAtom(page, 'find_element_fragment', ['id', 'somediv']);
          await runInjectAtom(page, 'type', [el, key]);
          assert.deepStrictEqual(
            await page.evaluate('[window.__seen, [getSelection().anchorOffset, getSelection().focusOffset]]'),
            [
              [3, 1],
              [3, 1],
            ],
          );
        });
      }

      it('works on a page which replaces InputEvent', async function () {
        await addScript('function InputEvent() {}');
        await typeAndRecord('z');
        assert.strictEqual(await text(), 'abz');
      });
    });

    for (const [label, keys] of [
      ['a string', 'a😀b'],
      ['an array which splits the pair', 'a😀b'.split('')],
    ] as const) {
      for (const target of ['input', 'textarea', 'div contenteditable']) {
        it(`type keeps a surrogate pair together in ${target}, given ${label}`, async function () {
          await page.$eval(
            '#somediv',
            (host, tag) => {
              host.innerHTML = `<${tag} id="emoji"></${tag.split(' ')[0]}>`;
              const events: unknown[] = ((window as any).__events = []);
              for (const type of ['keydown', 'keypress', 'input']) {
                host.addEventListener(type, (e: any) => events.push([type, e.data ?? e.key, e.charCode]));
              }
            },
            target,
          );
          const el = await runInjectAtom(page, 'find_element_fragment', ['id', 'emoji']);
          await runInjectAtom(page, 'type', [el, keys]);
          assert.deepStrictEqual(
            await page.evaluate('window.__events'),
            ['a', '😀', 'b'].flatMap((ch) => [
              ['keydown', ch, 0],
              ['keypress', ch, ch.codePointAt(0)],
              ['input', ch, undefined],
            ]),
          );
          assert.strictEqual(await page.$eval('#emoji', (e: any) => e.value ?? e.textContent), 'a😀b');
        });
      }
    }

    it('type resolves a WebDriver special key (Backspace) via the PUA Key map', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#textinput']);
      // WebDriver Key.BACK_SPACE (see webdriver/key.ts), built via fromCharCode to avoid embedding
      // a raw Unicode Private-Use-Area character in source.
      const backspace = String.fromCharCode(0xe003);
      await runInjectAtom(page, 'type', [el, `abc${backspace}`]);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'value']), 'ab');
    });

    it('type sends the full decimal string into a number input without dropping characters (#18765)', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#numberinput']);
      await runInjectAtom(page, 'type', [el, '0.25']);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'value']), '0.25');
    });

    it('type sends a leading-dot decimal into a number input', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#numberinput']);
      await runInjectAtom(page, 'type', [el, '.25']);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'value']), '.25');
    });

    it('type sends scientific notation into a number input', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#numberinput']);
      await runInjectAtom(page, 'type', [el, '1e-3']);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'value']), '1e-3');
    });

    it('type appends to a number input that already has a value, matching sendKeys semantics (#16697)', async function () {
      // Same sequence reported in #16697 ("00" then "7"): appending, not replacing, is the
      // spec-conformant `sendKeys` behavior here, since `sendKeys` never implies a prior clear.
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#numberinput']);
      await runInjectAtom(page, 'type', [el, '00']);
      await runInjectAtom(page, 'type', [el, '7']);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'value']), '007');
    });

    it('type dispatches one keyup per character into a number input, not a single batched event (#16697)', async function () {
      // A plain digit run never hits the #18765 intermediate-invalid-value problem, so it should
      // stay on the per-character loop instead of the number fast path — custom number-input
      // widgets (e.g. a masked/segmented duration input) rely on per-keystroke events like this.
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#numberinput']);
      await page.$eval('#numberinput', (input) => {
        (window as any).__keyupCount = 0;
        input.addEventListener('keyup', () => (window as any).__keyupCount++);
      });
      await runInjectAtom(page, 'type', [el, '777']);
      assert.strictEqual(await page.evaluate('window.__keyupCount'), 3);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'value']), '777');
    });

    it('type accepts a raw JS number for values, not just a string', async function () {
      // xcuitest-driver's setValue()/sendKeys() accept a plain number and, under the default
      // sendKeyStrategy, forward it to this atom unconverted (only the 'oneByOne' strategy and the
      // native path stringify it first) — a bare number used to throw "keys is not iterable" here.
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#numberinput']);
      await runInjectAtom(page, 'type', [el, 123]);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'value']), '123');
    });

    it('type falls back to per-key handling for a number input when a special key breaks the fast path', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#numberinput']);
      // '\n' converts to a Key.ENTER object (see webdriver/element.ts), so `values` here is
      // ['1', '2', Key.ENTER] — an array mixing strings and a Key, not a plain numeric string.
      await runInjectAtom(page, 'type', [el, '12\n']);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'value']), '12');
    });

    it('type sets a date input without crashing on the touchstart/touchend simulation', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#dateinput']);
      await runInjectAtom(page, 'type', [el, '2024-01-31']);
      assert.strictEqual(await runInjectAtom(page, 'get_attribute_value', [el, 'value']), '2024-01-31');
    });

    it('click toggles a checkbox', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#checkbox']);
      assert.strictEqual(await runInjectAtom(page, 'is_selected', [el]), false);
      await runInjectAtom(page, 'click', [el]);
      assert.strictEqual(await runInjectAtom(page, 'is_selected', [el]), true);
    });

    it('type fires input and change on a date input', async function () {
      await recordEvents('#dateinput', ['input', 'change']);
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#dateinput']);
      await runInjectAtom(page, 'type', [el, '2024-01-31']);
      assert.deepStrictEqual(await recordedEvents(), ['input', 'change']);
    });

    describe('click events', function () {
      const types = ['pointerdown', 'mousedown', 'focus', 'pointerup', 'mouseup', 'click'];

      /** Runs `apply(target)` in the page when the target of `selector` gets `type`. */
      async function onEvent(selector: string, type: string, apply: (el: any, e: any) => void): Promise<void> {
        await page.$eval(
          selector,
          (el, [eventType, source]) => {
            const handler = window.eval(`(${source})`);
            el.addEventListener(eventType, (e) => handler(el, e));
          },
          [type, apply.toString()] as const,
        );
      }

      async function click(selector: string): Promise<string[]> {
        const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', selector]);
        await runInjectAtom(page, 'click', [el]);
        return await recordedEvents();
      }

      async function clickAndRecord(selector: string): Promise<string[]> {
        await recordEvents(selector, types);
        return await click(selector);
      }

      it('fires pointer events around the mouse events', async function () {
        await page.$eval('#textinput', (input) => {
          (window as any).__pointers = [];
          for (const type of ['pointerdown', 'pointerup']) {
            input.addEventListener(type, (e: any) => {
              (window as any).__pointers.push([e instanceof PointerEvent, e.pointerType, e.button, e.buttons]);
            });
          }
        });
        assert.deepStrictEqual(await clickAndRecord('#textinput'), types);
        assert.deepStrictEqual(await page.evaluate('window.__pointers'), [
          [true, 'mouse', 0, 1],
          [true, 'mouse', 0, 0],
        ]);
      });

      it('fires mouse events which reach listeners outside a shadow root', async function () {
        await page.$eval('#somediv', (host) => {
          host.attachShadow({mode: 'open'}).innerHTML = '<button id="inner">inner</button>';
        });
        const mouseTypes = ['mouseover', 'mousemove', 'mousedown', 'mouseup', 'click'];
        await recordEvents('html', mouseTypes);
        const root = await runInjectAtom(page, 'execute_script', [
          'return document.getElementById("somediv").shadowRoot;',
          [],
          true,
        ]);
        const el = await runInjectAtom(page, 'find_element_fragment', ['id', 'inner', root]);
        await runInjectAtom(page, 'click', [el]);
        assert.deepStrictEqual(await recordedEvents(), mouseTypes);
      });

      it('skips the mouse events and the focus, but clicks, if pointerdown is cancelled', async function () {
        await onEvent('#textinput', 'pointerdown', (_el, e) => e.preventDefault());
        assert.deepStrictEqual(await clickAndRecord('#textinput'), ['pointerdown', 'pointerup', 'click']);
      });

      it('fires mouseup and click if a pointerup handler disables pointer events', async function () {
        await onEvent('#textinput', 'pointerup', (el) => (el.style.pointerEvents = 'none'));
        assert.deepStrictEqual(await clickAndRecord('#textinput'), types);
      });

      for (const [change, apply, gets] of [
        // WebKit does not focus an element which cannot take the focus
        ['hides', (el: any) => (el.style.display = 'none'), types.filter((type) => type !== 'focus')],
        ['turns off pointer events of', (el: any) => (el.style.pointerEvents = 'none'), types],
        ['disables', (el: any) => (el.disabled = true), types.filter((type) => type !== 'focus')],
      ] as const) {
        it(`still clicks if a pointerdown handler ${change} the element`, async function () {
          await recordEvents('#textinput', types);
          await onEvent('#textinput', 'pointerdown', apply);
          assert.deepStrictEqual(await click('#textinput'), gets);
        });
      }

      for (const [change, apply] of [
        ['hides', (el: any) => (el.style.display = 'none')],
        ['disables', (el: any) => (el.disabled = true)],
      ] as const) {
        it(`fires pointerup, but no mouseup or click, if a mousedown handler ${change} the element`, async function () {
          await recordEvents('#textinput', types);
          await onEvent('#textinput', 'mousedown', apply);
          assert.deepStrictEqual(await click('#textinput'), ['pointerdown', 'mousedown', 'pointerup']);
        });
      }

      it('fires no pointer events on a select', async function () {
        const events = await clickAndRecord('#theselect');
        assert.ok(!events.some((type) => type.startsWith('pointer')), `${events}`);
      });
    });

    describe('form submission', function () {
      const enter = String.fromCharCode(0xe007);

      /** Puts a form of `controls` in the page, and records its events. */
      async function addForm(controls: string): Promise<void> {
        await page.$eval(
          '#somediv',
          (div, html) => {
            div.innerHTML = `<form id="f">${html}</form>`;
            const events: string[] = ((window as any).__events = []);
            div.addEventListener('click', (e) => events.push(`click:${(e.target as Element).id}`));
            div.addEventListener('submit', (e: any) => {
              const native = e instanceof SubmitEvent && e.isTrusted ? '' : 'synthetic ';
              events.push(`${native}submit:${e.submitter?.id ?? null}`);
              e.preventDefault();
            });
            // does not bubble
            div.addEventListener('invalid', (e) => events.push(`invalid:${(e.target as Element).id}`), true);
          },
          controls,
        );
      }

      async function run(atom: 'type' | 'submit', ...args: unknown[]): Promise<unknown> {
        const el = await runInjectAtom(page, 'find_element_fragment', ['id', 'a']);
        await runInjectAtom(page, atom, [el, ...args]);
        return await page.evaluate('window.__events');
      }

      for (const [behavior, controls, expected] of [
        ['clicks the default button', '<input id="a"><input><button id="go">go</button>', ['click:go', 'submit:go']],
        [
          'does nothing if the default button is disabled',
          '<input id="a"><input type="submit" disabled><button>other</button>',
          [],
        ],
        [
          'skips validation for a default button with formnovalidate',
          '<input id="a" required><input id="go" type="submit" formnovalidate>',
          ['click:go', 'submit:go'],
        ],
        [
          'finds a default button outside the form',
          '<input id="a"></form><button form="f" id="go">go</button>',
          ['click:go', 'submit:go'],
        ],
        ['submits the form which owns the input', '</form><input id="a" form="f">', ['submit:null']],
        [
          'activates a focused submit button rather than the default one',
          '<input type="submit"><input type="submit" id="a">',
          ['click:a', 'submit:a'],
        ],
        ['does not submit from a button input', '<input type="button" id="a"><input type="submit">', []],
        [
          'submits a form without a button from its only text field',
          '<input id="a"><input type="checkbox">',
          ['submit:null'],
        ],
        ['does not submit a form without a button and two text fields', '<input id="a"><input type="number">', []],
        ['does not submit a form without a button from a checkbox', '<input type="checkbox" id="a"><input>', []],
        ['submits a form with a control named requestSubmit', '<input id="a" name="requestSubmit">', ['submit:null']],
        [
          'does not call a requestSubmit of the page',
          '<input id="a" name="requestSubmit"><input type="hidden" name="requestSubmit">',
          ['submit:null'],
        ],
        ['clicks an image default button', '<input id="a"><input type="image" id="go">', ['click:go', 'submit:go']],
        [
          'does nothing if a fieldset disables the default button',
          '<input id="a"><fieldset disabled><button>go</button></fieldset>',
          [],
        ],
        ['activates a submit button outside any form', '</form><input type="submit" id="a">', ['click:a']],
      ] as const) {
        it(`type on Enter ${behavior}`, async function () {
          await addForm(controls);
          assert.deepStrictEqual(await run('type', enter), expected);
        });
      }

      it('type does not submit an invalid form on Enter, and types on in the invalid field', async function () {
        await addForm('<input id="a"><input id="b" required><input id="go" type="submit">');
        assert.deepStrictEqual(await run('type', `${enter}x`), ['click:go', 'invalid:b']);
        assert.strictEqual(await page.inputValue('#b'), 'x');
      });

      for (const modifier of [0xe009, 0xe00a, 0xe03d]) {
        it(`type on Enter does not submit with modifier U+${modifier.toString(16)}`, async function () {
          await addForm('<input id="a"><button>go</button>');
          assert.deepStrictEqual(await run('type', `${String.fromCharCode(modifier)}${enter}`), []);
        });
      }

      it('type on Enter clicks the default button of a form in a shadow root', async function () {
        await page.evaluate(() => ((window as any).__events = []));
        const el = await findInShadowRoot('<form><input id="inner"><input><button>go</button></form>', 'inner');
        await page.$eval('#somediv', (host) => {
          host.shadowRoot!.querySelector('form')!.addEventListener('submit', (e) => {
            (window as any).__events.push('submit');
            e.preventDefault();
          });
        });
        await runInjectAtom(page, 'type', [el, enter]);
        assert.deepStrictEqual(await page.evaluate('window.__events'), ['submit']);
      });

      for (const [change, removes, expected] of [
        ['removes the disabled default button', true, []],
        ['enables and clicks the default button', false, ['click:save', 'submit:save']],
      ] as const) {
        it(`type on Enter does not click later if the page ${change}`, async function () {
          await addForm('<input id="a"><button id="save" disabled>save</button><button id="del">delete</button>');
          await page.$eval(
            '#a',
            (input, remove) => {
              const save = document.querySelector('#save') as HTMLButtonElement;
              input.addEventListener('keyup', () => {
                if (remove) {
                  save.remove();
                } else {
                  save.disabled = false;
                  save.click();
                }
              });
            },
            removes,
          );
          await run('type', enter);
          // lets any deferred work of the atom run
          await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
          assert.deepStrictEqual(await page.evaluate('window.__events'), expected);
        });
      }

      for (const [behavior, controls, text, expected] of [
        [
          'does not submit a typed value shorter than minlength',
          '<input id="a" minlength="3"><input><button id="go">go</button>',
          'ab',
          ['click:go', 'invalid:a'],
        ],
        ['does not submit it without a button', '<input id="a" minlength="3">', 'ab', ['invalid:a']],
        [
          'submits a typed value of minlength',
          '<input id="a" minlength="3"><button id="go">go</button>',
          'abc',
          ['click:go', 'submit:go'],
        ],
        [
          'skips minlength for a default button with formnovalidate',
          '<input id="a" minlength="3"><button id="go" formnovalidate>go</button>',
          'ab',
          ['click:go', 'submit:go'],
        ],
        [
          'ignores minlength of a value which was not typed',
          '<input id="a"><input value="x" minlength="3"><button id="go">go</button>',
          '',
          ['click:go', 'submit:go'],
        ],
      ] as const) {
        it(`type on Enter ${behavior}`, async function () {
          await addForm(controls);
          assert.deepStrictEqual(await run('type', `${text}${enter}`), expected);
        });
      }

      it('type on Enter checks minlength of a value typed by an earlier call', async function () {
        await addForm('<input id="a"><textarea id="b" minlength="3"></textarea><button id="go">go</button>');
        const textarea = await runInjectAtom(page, 'find_element_fragment', ['id', 'b']);
        await runInjectAtom(page, 'type', [textarea, 'ab']);
        assert.deepStrictEqual(await run('type', enter), ['click:go', 'invalid:b']);
        // the error of the atom does not stay
        assert.strictEqual(await page.$eval('#b', (b) => (b as HTMLTextAreaElement).validationMessage), '');
      });

      it('type on Enter checks minlength of a value left by Backspace without a caret', async function () {
        await addForm('<input id="a" type="email" minlength="10"><button id="go">go</button>');
        const backspace = String.fromCharCode(0xe003);
        assert.deepStrictEqual(await run('type', `ab@cd.ef${backspace}${enter}`), ['click:go', 'invalid:a']);
      });

      it('type on Enter ignores minlength of a value which the page set after typing', async function () {
        await addForm('<input id="a" minlength="3"><button id="go">go</button>');
        await page.$eval('#a', (input) => {
          input.addEventListener('input', () => ((input as HTMLInputElement).value = 'x'), {once: true});
        });
        assert.deepStrictEqual(await run('type', `a${enter}`), ['click:go', 'submit:go']);
      });

      it('submit does not validate the form', async function () {
        await addForm('<input id="a" required>');
        assert.deepStrictEqual(await run('submit'), ['synthetic submit:null']);
      });
    });

    it('submit does not throw for a form element', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#theform']);
      await assert.doesNotReject(runInjectAtom(page, 'submit', [el]));
    });

    it('active_element and default_content return well-formed handles', async function () {
      const active = await runInjectAtom(page, 'active_element');
      assert.strictEqual(typeof active.ELEMENT, 'string');
      assert.strictEqual(active[W3C_ELEMENT_KEY], active.ELEMENT);
      assert.strictEqual(typeof (await runInjectAtom(page, 'default_content')).WINDOW, 'string');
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
        await addScript(declaration);
        const find = async (selector: string) =>
          await runInjectAtom(page, 'find_element_fragment', ['css selector', selector]);

        const div = await find('#somediv');
        const input = await find('#textinput');
        const checkbox = await find('#checkbox');
        assert.strictEqual((await find('#somediv')).ELEMENT, div.ELEMENT);
        assert.strictEqual(await runInjectAtom(page, 'get_text', [div]), 'This is in #somediv');
        await runInjectAtom(page, 'click', [checkbox]);
        assert.strictEqual(await page.isChecked('#checkbox'), true);
        await runInjectAtom(page, 'type', [input, 'Hi!']);
        assert.strictEqual(await page.inputValue('#textinput'), 'Hi!');
        const rawDiv = `document.getElementById('somediv')`;
        assert.strictEqual(await runFragmentAtom(page, 'get_attribute', [rawDiv, `'id'`]), 'somediv');
        assert.strictEqual(await runInjectAtom(page, 'is_displayed', [div]), true);
        await page.$eval('#somediv', (el) => el.remove());
        await assert.rejects(runInjectAtom(page, 'get_text', [div]), errors.StaleElementReferenceError);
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
        await addScript(declaration);
        const find = async (selector: string) =>
          await runInjectAtom(page, 'find_element_fragment', ['css selector', selector]);
        const size = () => page.evaluate(() => (document as any).$wdc2_.size);
        const addParagraphs = `return Array.from({length: 250}, () => document.body.appendChild(document.createElement('p')));`;

        // each round adds one element which stays
        for (let i = 1; i <= 3; i++) {
          await runInjectAtom(page, 'execute_script', [addParagraphs, []]);
          await page.evaluate((n) => {
            document.querySelectorAll('p').forEach((p) => p.remove());
            document.body.insertAdjacentHTML('beforeend', `<b id="live${n}">live</b>`);
          }, i);
          await find(`#live${i}`);
          assert.strictEqual(await size(), i);
        }

        const link = await find('#thelink');
        await page.$eval('#thelink', (el) => el.remove());
        await assert.rejects(runInjectAtom(page, 'get_text', [link]), errors.StaleElementReferenceError);
        assert.strictEqual(await size(), 3);
      });
    }
  });

  describe('a page which has replaced WeakMap', function () {
    it('does not keep elements as keys of its Map', async function () {
      await addScript('window.WeakMap = Map;');
      const find = async () => await runInjectAtom(page, 'find_element_fragment', ['css selector', '#somediv']);

      const {ELEMENT} = await find();
      assert.strictEqual((await find()).ELEMENT, ELEMENT);
      assert.strictEqual(await page.evaluate(() => (document as any).$wdc2_.ids), undefined);
    });
  });

  describe('frames', function () {
    it('frame_by_id_or_name, frame_by_index and get_frame_window resolve the iframe', async function () {
      assert.strictEqual(typeof (await runInjectAtom(page, 'frame_by_id_or_name', ['frame-one'])).WINDOW, 'string');
      assert.strictEqual(typeof (await runInjectAtom(page, 'frame_by_index', [0])).WINDOW, 'string');

      const frameEl = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#frame1']);
      assert.strictEqual(typeof (await runInjectAtom(page, 'get_frame_window', [frameEl])).WINDOW, 'string');
    });
  });

  describe('storage', function () {
    it('local storage: set/get/keys/size/key/remove/clear round-trip', async function () {
      assert.strictEqual(await runInjectAtom(page, 'get_local_storage_size'), 0);
      await runInjectAtom(page, 'set_local_storage_item', ['foo', 'bar']);
      assert.strictEqual(await runInjectAtom(page, 'get_local_storage_item', ['foo']), 'bar');
      assert.deepStrictEqual(await runInjectAtom(page, 'get_local_storage_keys'), ['foo']);
      assert.strictEqual(await runInjectAtom(page, 'get_local_storage_size'), 1);
      assert.strictEqual(await runFragmentAtom(page, 'get_local_storage_key', ['0']), 'foo');
      assert.strictEqual(await runInjectAtom(page, 'remove_local_storage_item', ['foo']), 'bar');
      assert.strictEqual(await runInjectAtom(page, 'get_local_storage_size'), 0);
      await runInjectAtom(page, 'set_local_storage_item', ['baz', 'qux']);
      await runInjectAtom(page, 'clear_local_storage');
      assert.strictEqual(await runInjectAtom(page, 'get_local_storage_size'), 0);
    });

    for (const [kind, thrown, expected] of [
      ['a DOMException', 'new window.DOMException("full", "InvalidStateError")', errors.UnknownError],
      ['a primitive', '"full"', errors.UnknownError],
      ['null', 'null', errors.UnknownError],
    ] as const) {
      it(`gives an unknown error when the storage throws ${kind}`, async function () {
        await page.evaluate(`Storage.prototype.getItem = function () { throw ${thrown}; };`);
        const raw = await runAtom(page, 'get_local_storage_item', ['foo']);
        assert.throws(() => convertJavascriptEvaluationResult(raw), expected);
      });
    }

    it('session storage: set/get/keys/size/key/remove/clear round-trip', async function () {
      assert.strictEqual(await runInjectAtom(page, 'get_session_storage_size'), 0);
      await runInjectAtom(page, 'set_session_storage_item', ['foo', 'bar']);
      assert.strictEqual(await runInjectAtom(page, 'get_session_storage_item', ['foo']), 'bar');
      assert.deepStrictEqual(await runInjectAtom(page, 'get_session_storage_keys'), ['foo']);
      assert.strictEqual(await runInjectAtom(page, 'get_session_storage_size'), 1);
      assert.strictEqual(await runFragmentAtom(page, 'get_session_storage_key', ['0']), 'foo');
      assert.strictEqual(await runInjectAtom(page, 'remove_session_storage_item', ['foo']), 'bar');
      assert.strictEqual(await runInjectAtom(page, 'get_session_storage_size'), 0);
      await runInjectAtom(page, 'set_session_storage_item', ['baz', 'qux']);
      await runInjectAtom(page, 'clear_session_storage');
      assert.strictEqual(await runInjectAtom(page, 'get_session_storage_size'), 0);
    });
  });

  describe('script execution', function () {
    it('execute_script runs arbitrary JS and returns the result', async function () {
      const raw = await runAtom(page, 'execute_script', ['return 1 + 1;', []]);
      assert.strictEqual(convertJavascriptEvaluationResult(raw), 2);
    });

    describe('execute_script with a script that returns a promise', function () {
      // as executeAtom calls it: stringify, default window, timeout
      async function runPromiseScript(script: string, timeout?: number): Promise<any> {
        // not runAtom: awaiting it would hide whether it is a promise
        const {isPromise, value} = await page.evaluate(
          async (atom) => {
            const raw = window.eval(atom);
            return {isPromise: typeof raw?.then === 'function', value: await raw};
          },
          await getScriptForAtom('execute_script', [script, [], true, undefined, timeout]),
        );
        assert.ok(isPromise, 'the atom returns a promise');
        return convertJavascriptEvaluationResult(value);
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
          const raw = await runAtom(page, 'execute_script', [script, [], true]);
          assert.throws(() => convertJavascriptEvaluationResult(raw), errors.JavaScriptError);
        });
      }

      it('keeps the code of an error of the atoms', async function () {
        const args = [[{[W3C_ELEMENT_KEY]: 'not-in-the-cache'}]];
        const raw = await runAtom(page, 'execute_script', ['return arguments[0];', ...args, true]);
        assert.throws(() => convertJavascriptEvaluationResult(raw), errors.StaleElementReferenceError);
      });

      for (const [script, expected] of [
        ['throw new RangeError("bad");', /RangeError: bad/],
        ['throw new TypeError("");', /TypeError/],
        ['throw {reason: "x"};', /"reason":"x"/],
        ['throw Object.create(null);', /The script threw an error/],
      ] as const) {
        it(`reports a readable message for \`${script}\``, async function () {
          const raw = await runAtom(page, 'execute_script', [script, [], true]);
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
          const raw = await page.evaluate(
            async ([atom, type]) => {
              const result = window.eval(atom);
              window.dispatchEvent(new Event(type));
              return await result;
            },
            [await getScriptForAtom('execute_script', ['return new Promise(() => {});', [], true]), event] as const,
          );
          assert.throws(
            () => convertJavascriptEvaluationResult(raw),
            (err: Error) => {
              assert.ok(err instanceof errors.UnknownError);
              assert.match(err.message, /page unload/);
              return true;
            },
          );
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
          const raw = await page.evaluate(
            async (script) =>
              await Promise.race([
                (async () => window.eval(script))(),
                new Promise((resolve) => setTimeout(() => resolve('still waiting'), 1000)),
              ]),
            atom,
          );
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
        const {isNative, value} = await page.evaluate(
          async (atom) => {
            const NativePromise: any = window.Promise;
            const nativeThen = NativePromise.prototype.then;
            class ZoneAwarePromise {
              p: any;
              constructor(executor: any) {
                this.p = Reflect.construct(NativePromise, [executor]);
              }
              then(a: any, b: any): any {
                return new ZoneAwarePromise((res: any, rej: any) =>
                  nativeThen.call(nativeThen.call(this.p, a, b), res, rej),
                );
              }
              static resolve(v: any) {
                return new ZoneAwarePromise((r: any) => r(v));
              }
            }
            NativePromise.prototype.then = function (this: any, a: any, b: any) {
              return new ZoneAwarePromise((res: any, rej: any) =>
                nativeThen.call(nativeThen.call(this, a, b), res, rej),
              );
            };
            (window as any).Promise = ZoneAwarePromise;
            try {
              const raw = window.eval(atom);
              return {isNative: raw instanceof NativePromise, value: await raw};
            } finally {
              window.Promise = NativePromise;
              NativePromise.prototype.then = nativeThen;
            }
          },
          await getScriptForAtom('execute_script', ['return Promise.resolve(5);', [], true]),
        );
        assert.ok(isNative, 'the atom returns a native promise');
        assert.strictEqual(convertJavascriptEvaluationResult(value), 5);
      });

      it('limits the timeout to one hour', async function () {
        await page.evaluate(() => {
          const pageSetTimeout = window.setTimeout;
          const delays: unknown[] = [];
          (window as any).__delays = delays;
          (window as any).setTimeout = (fn: () => void, delay?: number) => {
            delays.push(delay);
            return pageSetTimeout.call(window, fn, delay);
          };
        });
        const script = 'return new Promise((r) => setTimeout(() => r(9), 20));';
        assert.strictEqual(await runPromiseScript(script, 2 * 60 * 60 * 1000), 9);
        const delays = await page.evaluate<number[]>('window.__delays');
        assert.deepStrictEqual(
          delays.toSorted((a, b) => a - b),
          [20, 60 * 60 * 1000],
        );
      });

      it('executeAtom gives the settled value with the real atom, as WebKit answers', async function () {
        // WebKit: evaluate gives primitives by value, objects by objectId
        const objects = await page.evaluateHandle(() => new Map<string, unknown>());
        let objectCount = 0;
        const send = async (method: string, opts: any) => {
          if (method === 'Runtime.evaluate') {
            const objectId = `object-${objectCount}`;
            const byValue = await objects.evaluate(
              (map, [expression, id, returnByValue]) => {
                const value = window.eval(expression);
                if (returnByValue || typeof value !== 'object') {
                  return {value};
                }
                map.set(id, value);
                return null;
              },
              [opts.expression, objectId, opts.returnByValue] as const,
            );
            if (byValue) {
              return byValue.value;
            }
            objectCount++;
            return {result: {type: 'object', className: 'Promise', objectId}};
          }
          assert.strictEqual(method, 'Runtime.awaitPromise');
          return await objects.evaluate((map, id) => map.get(id), opts.promiseObjectId);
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
        assert.strictEqual(objectCount, 1);
        await assert.rejects(run('return Promise.reject(new Error("boom"));'), errors.JavaScriptError);
        await assert.rejects(run('return new Promise(() => {});', 20), errors.ScriptTimeoutError);
      });

      it('returns a value that is not a thenable synchronously', async function () {
        // the type is checked in the page, as `evaluate` resolves a promise before returning it
        const {type, value} = await page.evaluate(
          (atom) => {
            const raw = window.eval(atom);
            return {type: typeof raw, value: raw};
          },
          await getScriptForAtom('execute_script', ['return {then: 1};', [], true]),
        );
        assert.strictEqual(type, 'string');
        assert.deepStrictEqual(convertJavascriptEvaluationResult(value), {then: 1});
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
      await page.evaluate(script);
      assert.strictEqual(convertJavascriptEvaluationResult(await page.evaluate(`window.${promiseName}`)), 123);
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
        await page.evaluate(await getScriptForAtom('execute_async_script', [script, [], 1000], [], callback));
        const response = await page.evaluate('window.atomsSpecAsyncError');
        assert.throws(() => convertJavascriptEvaluationResult(response), errors.JavaScriptError);
      });
    }

    it('keeps the code of an error of the atoms', async function () {
      const callback = 'function (res) { window.atomsSpecAsyncError = res; }';
      const args = ['arguments[arguments.length - 1](1);', [{[W3C_ELEMENT_KEY]: 'not-in-the-cache'}], 1000];
      await page.evaluate(await getScriptForAtom('execute_async_script', args, [], callback));
      const response = await page.evaluate('window.atomsSpecAsyncError');
      assert.throws(() => convertJavascriptEvaluationResult(response), errors.StaleElementReferenceError);
    });

    for (const event of ['unload', 'pagehide']) {
      it(`gives an error on ${event} before the callback is called`, async function () {
        const callback = 'function (res) { window.atomsSpecAsyncError = res; }';
        await page.evaluate(await getScriptForAtom('execute_async_script', ['', [], 1000], [], callback));
        // read in the same task: a deferred response would be lost with a real unload
        const response = await page.evaluate((type) => {
          window.dispatchEvent(new Event(type));
          return (window as any).atomsSpecAsyncError;
        }, event);
        assert.throws(
          () => convertJavascriptEvaluationResult(response),
          (err: Error) => err instanceof errors.UnknownError && /page unload/.test(err.message),
        );
      });
    }

    it('sends one response when the callback is called synchronously and onDone throws', async function () {
      const atom = (await getAtom('execute_async_script')).toString('utf8');
      await page.evaluate(() => {
        (window as any).atomsSpecCalls = 0;
        (window as any).atomsSpecOnDone = () => {
          (window as any).atomsSpecCalls++;
          throw new Error('onDone failed');
        };
      });
      await page.evaluate(`(${atom})('arguments[0](1);', [], 1000, window.atomsSpecOnDone, true)`);
      assert.strictEqual(await page.evaluate('window.atomsSpecCalls'), 1);
    });
  });

  describe('automation atoms', function () {
    // Automation.evaluateJavaScriptFunction relays only the message of a thrown error
    it('embeds the W3C state of a thrown BotError in the message of a plain Error', async function () {
      const message = await page.evaluate(
        (source) => {
          const atom = window.eval(`(${source})`);
          try {
            atom(document.getElementById('somediv'));
          } catch (err) {
            return (err as Error).message;
          }
        },
        await getAutomationAtomScript('clear'),
      );
      assert.deepStrictEqual(JSON.parse(message!), {
        state: 'invalid element state',
        message: 'Element must be user-editable in order to clear it.',
      });
    });
  });

  describe('html5 storage/geolocation', function () {
    it('get_location resolves the position via navigator.geolocation', async function () {
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'geolocation', {
          value: {
            getCurrentPosition: (success: (pos: any) => void) =>
              success({coords: {latitude: 1, longitude: 2}, timestamp: 0}),
          },
        });
      });
      const src = (await getAtom('get_location')).toString('utf8');
      await page.evaluate(`(${src})(function (pos) { window.__atomsSpecLocation = pos; })`);
      assert.strictEqual(await page.evaluate('window.__atomsSpecLocation.coords.latitude'), 1);
    });
  });

  describe('element cache', function () {
    it('get_element_from_cache resolves a previously found element by its cache key', async function () {
      const el = await runInjectAtom(page, 'find_element_fragment', ['css selector', '#somediv']);
      const script = await fragmentScript('get_element_from_cache', [JSON.stringify(el.ELEMENT)]);
      assert.ok(await page.evaluate(`${script} === document.getElementById('somediv')`));
    });
  });
});
