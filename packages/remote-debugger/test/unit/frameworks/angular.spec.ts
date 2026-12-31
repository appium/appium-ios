import assert from 'node:assert/strict';
import {beforeEach, describe, it} from 'node:test';

import type {Page} from 'playwright-core';

import {mountAngularFixture} from '../helpers/angular-fixture.js';
import {loadAtomsModule} from '../helpers/atoms-module.js';
import {openPage} from '../helpers/webkit.js';

// Unlike atoms.spec.ts/atoms-src/*.spec.ts's raw HTML fixtures, these exercise atoms against DOM
// rendered by a real (zoneless) Angular component (type/clear/click/submit/locators/isEnabled/
// etc.), mirroring frameworks/react.spec.ts's cases, plus two specific to Angular's `@if`/`@for`
// control-flow blocks, which create/destroy real DOM nodes rather than just toggling style.
//
// Angular runs zoneless here (no zone.js), so — unlike React, which flushes discrete DOM events
// synchronously — a re-render only happens once `window.tick()` is called. Every test calls it after the
// atom interaction it's checking, standing in for the round trip a real WebDriver client always
// has between commands.
declare global {
  interface Window {
    tick: () => void;
  }
}

describe('Angular DOM compatibility', function () {
  let page: Page;

  beforeEach(async function () {
    page = await openPage();
    await mountAngularFixture(page, ['angular', 'AtomFixture.ts']);
  });

  const load = async (...modulePath: string[]) => await loadAtomsModule(page, modulePath);

  it('typing into a bound text input updates Angular state, not just the DOM value', async function () {
    const element = await load('webdriver', 'element.ts');
    const values = await element.evaluate(({type}) => {
      const input = document.querySelector<HTMLInputElement>('#ng-text-input')!;
      type(input, 'hello');
      window.tick();
      return [input.value, document.querySelector('#ng-text-echo')!.textContent];
    });
    // Regression guard: without setElementValue, the DOM updates but the framework never notices.
    assert.deepStrictEqual(values, ['hello', 'hello']);
  });

  it('clearing a bound text input updates Angular state, not just the DOM value', async function () {
    const action = await load('core', 'action.ts');
    // Pre-filled from the first render (not via type(), which would confound this with the case above).
    const values = await action.evaluate(({clear}) => {
      const input = document.querySelector<HTMLInputElement>('#ng-prefilled-input')!;
      const echo = document.querySelector('#ng-prefilled-echo')!;
      const before = echo.textContent;
      clear(input);
      window.tick();
      return [before, input.value, echo.textContent];
    });
    assert.deepStrictEqual(values, ['prefilled', '', '']);
  });

  it('clicking a bound checkbox updates Angular state, not just the DOM checked property', async function () {
    const action = await load('core', 'action.ts');
    const dom = await load('core', 'dom.ts');
    const state = await page.evaluate(
      ([{click}, {isSelected, getVisibleText}]) => {
        const checkbox = document.querySelector<HTMLInputElement>('#ng-checkbox')!;
        click(checkbox);
        window.tick();
        return [checkbox.checked, getVisibleText(document.querySelector('#ng-checkbox-echo')!), isSelected(checkbox)];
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
        const button = document.querySelector('#ng-toggle-btn')!;
        const state = () => [isEnabled(button), get(button, 'disabled')];
        const before = state();
        click(document.querySelector('#ng-checkbox')!);
        window.tick();
        return [before, state()];
      },
      [action, dom, attribute] as const,
    );
    assert.deepStrictEqual(states, [
      [false, 'true'],
      [true, null],
    ]);
  });

  it("clicking an <option> updates a bound <select>'s Angular state", async function () {
    const action = await load('core', 'action.ts');
    const dom = await load('core', 'dom.ts');
    const values = await page.evaluate(
      ([{click}, {getVisibleText}]) => {
        click(document.querySelector('#ng-select option[value="banana"]')!);
        window.tick();
        return [
          document.querySelector<HTMLSelectElement>('#ng-select')!.value,
          getVisibleText(document.querySelector('#ng-select-echo')!),
        ];
      },
      [action, dom] as const,
    );
    assert.deepStrictEqual(values, ['banana', 'banana']);
  });

  it('clicking a radio button updates its bound Angular group state', async function () {
    const action = await load('core', 'action.ts');
    const dom = await load('core', 'dom.ts');
    const states = await page.evaluate(
      ([{click}, {isSelected}]) => {
        const red = document.querySelector('#ng-radio-red')!;
        const blue = document.querySelector('#ng-radio-blue')!;
        const state = () => [isSelected(red), isSelected(blue)];
        const before = state();
        click(blue);
        window.tick();
        return [before, state(), document.querySelector('#ng-radio-echo')!.textContent];
      },
      [action, dom] as const,
    );
    assert.deepStrictEqual(states, [[true, false], [false, true], 'blue']);
  });

  it('follows focus into a field Angular moves it to mid-typing (appium/appium#16697)', async function () {
    const element = await load('webdriver', 'element.ts');
    const values = await element.evaluate(({type}) => {
      const otp0 = document.querySelector<HTMLInputElement>('#ng-otp-0')!;
      otp0.focus();
      // the component moves the focus while handling the event, so no re-render is needed
      type(otp0, '12');
      return [otp0.value, document.querySelector<HTMLInputElement>('#ng-otp-1')!.value];
    });
    assert.deepStrictEqual(values, ['1', '2']);
  });

  it('finds and matches elements by CSS locator against Angular-rendered DOM', async function () {
    const locators = await load('core', 'locators', 'index.ts');
    const matches = await locators.evaluate(({findElement, findElements}) => {
      const container = document.body;
      const radios = container.querySelectorAll("input[name='ng-color']");
      const found = findElements({'css selector': "input[name='ng-color']"}, container);
      return [
        findElement({'css selector': '#ng-checkbox'}, container) === container.querySelector('#ng-checkbox'),
        found.length === radios.length && radios.length > 0,
        found[0] === radios[0] && found[1] === radios[1],
      ];
    });
    assert.deepStrictEqual(matches, [true, true, true]);
  });

  it('reports the focused Angular-rendered element as the active element', async function () {
    const frame = await load('core', 'frame.ts');
    assert.ok(
      await frame.evaluate(({activeElement}) => {
        const otp0 = document.querySelector<HTMLInputElement>('#ng-otp-0')!;
        otp0.focus();
        return activeElement() === otp0;
      }),
    );
  });

  it('sees an element Angular conditionally shows via a re-render, not a JS-level style write', async function () {
    const action = await load('core', 'action.ts');
    const dom = await load('core', 'dom.ts');
    const shown = await page.evaluate(
      ([{click}, {isShown}]) => {
        const conditional = document.querySelector('#ng-conditional')!;
        const before = isShown(conditional);
        click(document.querySelector('#ng-select option[value="banana"]')!);
        window.tick();
        return [before, isShown(conditional)];
      },
      [action, dom] as const,
    );
    assert.deepStrictEqual(shown, [false, true]);
  });

  it('distinguishes editable/focusable/interactable Angular elements from a disabled one', async function () {
    const dom = await load('core', 'dom.ts');
    const states = await dom.evaluate(({isEditable, isFocusable, isInteractable}) =>
      ['#ng-text-input', '#ng-toggle-btn'].map((selector) => {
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

  it("reads an Angular element's inline style via getEffectiveStyle", async function () {
    const dom = await load('core', 'dom.ts');
    const color = await dom.evaluate(({getEffectiveStyle}) =>
      getEffectiveStyle(document.querySelector('#ng-styled')!, 'color'),
    );
    assert.strictEqual(color, 'rgba(255, 0, 0, 1)');
  });

  it("reads an Angular element's size and location", async function () {
    const dom = await load('core', 'dom.ts');
    const element = await load('webdriver', 'element.ts');
    const {size, location, rect} = await page.evaluate(
      ([{getClientRect}, {getLocationInView}]) => {
        const input = document.querySelector('#ng-text-input')!;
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

  it("submitting an Angular-rendered form fires the component's (submit) handler", async function () {
    const action = await load('core', 'action.ts');
    const texts = await action.evaluate(({submit}) => {
      const echo = document.querySelector('#ng-form-echo')!;
      const before = echo.textContent;
      submit(document.querySelector('#ng-form-input')!);
      window.tick();
      return [before, echo.textContent];
    });
    assert.deepStrictEqual(texts, ['not-submitted', 'submitted']);
  });

  it('finds an element that an `@if` block just inserted, and loses it once the block removes it', async function () {
    const action = await load('core', 'action.ts');
    const dom = await load('core', 'dom.ts');
    const locators = await load('core', 'locators', 'index.ts');
    const result = await page.evaluate(
      ([{click}, {getVisibleText}, {findElement}]) => {
        const toggleBtn = document.querySelector('#ng-if-toggle-btn')!;
        const before = document.querySelector('#ng-if-panel');
        click(toggleBtn);
        window.tick();
        // Unlike react.spec.ts's style-toggled "conditional" case, `@if` destroys/creates a real DOM
        // node — the element found here didn't exist before this tick(), so it must be re-queried.
        const text = getVisibleText(findElement({'css selector': '#ng-if-content'}, document.body));
        click(toggleBtn);
        window.tick();
        return [before, text, document.querySelector('#ng-if-panel')];
      },
      [action, dom, locators] as const,
    );
    assert.deepStrictEqual(result, [null, 'Panel content', null]);
  });

  it('finds elements an `@for` block adds to a live list after a signal update', async function () {
    const action = await load('core', 'action.ts');
    const locators = await load('core', 'locators', 'index.ts');
    const dom = await load('core', 'dom.ts');
    const result = await page.evaluate(
      ([{click}, {findElements}, {getVisibleText}]) => {
        const list = document.querySelector('#ng-for-list')!;
        const items = () => findElements({'css selector': '.ng-for-item'}, list);
        const before = items().length;
        click(document.querySelector('#ng-for-add-btn')!);
        window.tick();
        const updated = items();
        return [before, updated.length, getVisibleText(updated[2])];
      },
      [action, locators, dom] as const,
    );
    assert.deepStrictEqual(result, [2, 3, 'tag-2']);
  });
});
