import assert from 'node:assert/strict';
import {beforeEach, describe, it} from 'node:test';

import type {Page} from 'playwright-core';

import {loadAtomsModule} from '../helpers/atoms-module.js';
import {mountReactFixture} from '../helpers/react-fixture.js';
import {openPage} from '../helpers/webkit.js';

// Unlike atoms.spec.ts/atoms-src/*.spec.ts's raw HTML fixtures, these exercise atoms against DOM
// rendered by a real React component (type/clear/click/submit/locators/isEnabled/etc.). Storage
// and frame/script-execution atoms are out of scope — they don't touch component-rendered DOM.
//
// Guards a real bug: React overrides a controlled input's `value` setter to track JS writes, so a
// plain `element.value = x` looks like a no-op and `onChange` never fires. `setElementValue`
// (atoms/src/core/dom-core.ts) fixes this by writing through the prototype's setter instead.
describe('React DOM compatibility', function () {
  let page: Page;

  beforeEach(async function () {
    page = await openPage();
    await mountReactFixture(page, ['react', 'AtomFixture.tsx']);
  });

  const load = async (...modulePath: string[]) => await loadAtomsModule(page, modulePath);

  it('typing into a controlled text input updates React state, not just the DOM value', async function () {
    const element = await load('webdriver', 'element.ts');
    const values = await element.evaluate(({type}) => {
      const input = document.querySelector<HTMLInputElement>('#react-text-input')!;
      type(input, 'hello');
      return [input.value, document.querySelector('#react-text-echo')!.textContent];
    });
    // Regression guard: without setElementValue, the DOM updates but the framework never notices.
    assert.deepStrictEqual(values, ['hello', 'hello']);
  });

  it('clearing a controlled text input updates React state, not just the DOM value', async function () {
    const action = await load('core', 'action.ts');
    // Pre-filled from the first render (not via type(), which would confound this with the case above).
    const values = await action.evaluate(({clear}) => {
      const input = document.querySelector<HTMLInputElement>('#react-prefilled-input')!;
      const echo = document.querySelector('#react-prefilled-echo')!;
      const before = echo.textContent;
      clear(input);
      return [before, input.value, echo.textContent];
    });
    assert.deepStrictEqual(values, ['prefilled', '', '']);
  });

  it('clicking a controlled checkbox updates React state, not just the DOM checked property', async function () {
    const action = await load('core', 'action.ts');
    const dom = await load('core', 'dom.ts');
    const state = await page.evaluate(
      ([{click}, {isSelected, getVisibleText}]) => {
        const checkbox = document.querySelector<HTMLInputElement>('#react-checkbox')!;
        click(checkbox);
        return [
          checkbox.checked,
          getVisibleText(document.querySelector('#react-checkbox-echo')!),
          isSelected(checkbox),
        ];
      },
      [action, dom] as const,
    );
    assert.deepStrictEqual(state, [true, 'yes', true]);
  });

  it("a re-render toggles a button's disabled state, and isEnabled/get(disabled) see it", async function () {
    const action = await load('core', 'action.ts');
    const dom = await load('core', 'dom.ts');
    const attribute = await load('webdriver', 'attribute.ts');
    const states = await page.evaluate(
      ([{click}, {isEnabled}, {get}]) => {
        const button = document.querySelector('#react-toggle-btn')!;
        const state = () => [isEnabled(button), get(button, 'disabled')];
        const before = state();
        click(document.querySelector('#react-checkbox')!);
        return [before, state()];
      },
      [action, dom, attribute] as const,
    );
    assert.deepStrictEqual(states, [
      [false, 'true'],
      [true, null],
    ]);
  });

  it("clicking an <option> updates a controlled <select>'s React state", async function () {
    const action = await load('core', 'action.ts');
    const dom = await load('core', 'dom.ts');
    const values = await page.evaluate(
      ([{click}, {getVisibleText}]) => {
        click(document.querySelector('#react-select option[value="banana"]')!);
        return [
          document.querySelector<HTMLSelectElement>('#react-select')!.value,
          getVisibleText(document.querySelector('#react-select-echo')!),
        ];
      },
      [action, dom] as const,
    );
    assert.deepStrictEqual(values, ['banana', 'banana']);
  });

  it('clicking a radio button updates its controlled React group state', async function () {
    const action = await load('core', 'action.ts');
    const dom = await load('core', 'dom.ts');
    const states = await page.evaluate(
      ([{click}, {isSelected}]) => {
        const red = document.querySelector('#react-radio-red')!;
        const blue = document.querySelector('#react-radio-blue')!;
        const state = () => [isSelected(red), isSelected(blue)];
        const before = state();
        click(blue);
        return [before, state(), document.querySelector('#react-radio-echo')!.textContent];
      },
      [action, dom] as const,
    );
    assert.deepStrictEqual(states, [[true, false], [false, true], 'blue']);
  });

  it('follows focus into a field React moves it to mid-typing (appium/appium#16697)', async function () {
    const element = await load('webdriver', 'element.ts');
    const values = await element.evaluate(({type}) => {
      const otp0 = document.querySelector<HTMLInputElement>('#react-otp-0')!;
      otp0.focus();
      // the component moves the focus while handling the event, so no re-render is needed
      type(otp0, '12');
      return [otp0.value, document.querySelector<HTMLInputElement>('#react-otp-1')!.value];
    });
    assert.deepStrictEqual(values, ['1', '2']);
  });

  it('finds and matches elements by CSS locator against React-rendered DOM', async function () {
    const locators = await load('core', 'locators', 'index.ts');
    const matches = await locators.evaluate(({findElement, findElements}) => {
      const container = document.body;
      const radios = container.querySelectorAll("input[name='react-color']");
      const found = findElements({'css selector': "input[name='react-color']"}, container);
      return [
        findElement({'css selector': '#react-checkbox'}, container) === container.querySelector('#react-checkbox'),
        found.length === radios.length && radios.length > 0,
        found[0] === radios[0] && found[1] === radios[1],
      ];
    });
    assert.deepStrictEqual(matches, [true, true, true]);
  });

  it('reports the focused React-rendered element as the active element', async function () {
    const frame = await load('core', 'frame.ts');
    assert.ok(
      await frame.evaluate(({activeElement}) => {
        const otp0 = document.querySelector<HTMLInputElement>('#react-otp-0')!;
        otp0.focus();
        return activeElement() === otp0;
      }),
    );
  });

  it('sees an element React conditionally shows via a re-render, not a JS-level style write', async function () {
    const action = await load('core', 'action.ts');
    const dom = await load('core', 'dom.ts');
    const shown = await page.evaluate(
      ([{click}, {isShown}]) => {
        const conditional = document.querySelector('#react-conditional')!;
        const before = isShown(conditional);
        click(document.querySelector('#react-select option[value="banana"]')!);
        return [before, isShown(conditional)];
      },
      [action, dom] as const,
    );
    assert.deepStrictEqual(shown, [false, true]);
  });

  it('distinguishes editable/focusable/interactable React elements from a disabled one', async function () {
    const dom = await load('core', 'dom.ts');
    const states = await dom.evaluate(({isEditable, isFocusable, isInteractable}) =>
      ['#react-text-input', '#react-toggle-btn'].map((selector) => {
        const el = document.querySelector(selector)!;
        return [isEditable(el), isFocusable(el), isInteractable(el)];
      }),
    );
    // isFocusable is tag-based, not enabled-state-based — that's isInteractable's job.
    assert.deepStrictEqual(states, [
      [true, true, true],
      [false, true, false],
    ]);
  });

  it("reads a React element's inline style via getEffectiveStyle", async function () {
    const dom = await load('core', 'dom.ts');
    const color = await dom.evaluate(({getEffectiveStyle}) =>
      getEffectiveStyle(document.querySelector('#react-styled')!, 'color'),
    );
    assert.strictEqual(color, 'rgba(255, 0, 0, 1)');
  });

  it("reads a React element's size and location", async function () {
    const dom = await load('core', 'dom.ts');
    const element = await load('webdriver', 'element.ts');
    const {size, location, rect} = await page.evaluate(
      ([{getClientRect}, {getLocationInView}]) => {
        const input = document.querySelector('#react-text-input')!;
        const location = getLocationInView(input);
        const size = getClientRect(input);
        const {x, y, width, height} = input.getBoundingClientRect();
        return {size: [size.width, size.height], location: [location.x, location.y], rect: {x, y, width, height}};
      },
      [dom, element] as const,
    );
    assert.ok(rect.width > 0 && rect.height > 0);
    assert.deepStrictEqual(size, [rect.width, rect.height]);
    assert.deepStrictEqual(location, [rect.x, rect.y]);
  });

  it("submitting a React-rendered form fires the component's onSubmit handler", async function () {
    const action = await load('core', 'action.ts');
    const texts = await action.evaluate(async ({submit}) => {
      const echo = document.querySelector('#react-form-echo')!;
      const before = echo.textContent;
      submit(document.querySelector('#react-form-input')!);
      // Unlike click/change, React doesn't flush the resulting state update synchronously here, so
      // wait a tick — same as a real WebDriver caller, which always has a round-trip between commands.
      await new Promise((resolve) => setTimeout(resolve, 0));
      return [before, echo.textContent];
    });
    assert.deepStrictEqual(texts, ['not-submitted', 'submitted']);
  });
});
