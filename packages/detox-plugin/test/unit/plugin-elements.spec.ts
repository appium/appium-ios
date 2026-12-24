import assert from 'node:assert/strict';
import {lstat, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {errors} from 'appium/driver.js';
import {util} from 'appium/support.js';

import {defaultReply, FakeApp} from './fake-app.js';
import {elementsReply, FAKE_PNG, type FakeElement} from './fake-elements.js';
import {TestPlugin} from './test-plugin.js';

const noNext = async () => {
  throw new Error('next() must not be called');
};
const idOf = (el: any) => util.unwrapElement(el) as string;

describe('DetoxXcuitestPlugin elements', () => {
  let plugin: TestPlugin;
  let elements: FakeElement[];
  let app: FakeApp;
  let dataDir: string;
  const driver: any = {implicitWaitMs: 0};

  beforeEach(async () => {
    plugin = new TestPlugin('detox-xcuitest');
    dataDir = plugin.dataDir = await mkdtemp(path.join(tmpdir(), 'detox-data-'));
    elements = [
      {identifier: 'title', label: 'Welcome', type: 'UILabel', text: 'Welcome', visible: true},
      {identifier: 'input', label: 'Name', type: 'UITextField', text: 'ab', enabled: true, visible: true},
      {identifier: 'row', label: 'Row 1', type: 'UITableViewCell'},
      {identifier: 'row', label: 'Row 2', type: 'UITableViewCell'},
      {identifier: 'off', label: 'Off', type: 'UIButton', enabled: false, visible: false},
    ];
    const args: any = {alwaysMatch: {'appium:detox': {connectTimeout: 500}}};
    await plugin.createSession(async () => ({value: ['sid', {}, 'W3C']}), driver, args);
    app = FakeApp.fromArgs(
      args.alwaysMatch['appium:processArguments'].args,
      elementsReply(elements, defaultReply, dataDir),
    );
    await app.connect();
    await plugin.setContext(noNext, driver, 'DETOX');
  });
  afterEach(async () => {
    await plugin.deleteSession(async () => null);
    await rm(dataDir, {recursive: true, force: true});
  });

  const find = async (using: string, value: string) => idOf(await plugin.findElement(noNext, driver, using, value));

  it('passes element commands through outside the DETOX context', async () => {
    await plugin.setContext(async () => null, driver, 'NATIVE_APP');
    assert.equal(await plugin.findElement(async () => 'native', driver, 'id', 'x'), 'native');
    assert.deepEqual(await plugin.findElements(async () => ['native'], driver, 'id', 'x'), ['native']);
    assert.equal(await plugin.click(async () => 'native', driver, 'native-id'), 'native');
    assert.equal(await plugin.getText(async () => 'native', driver, 'native-id'), 'native');
    assert.equal(await plugin.findElementFromElement(async () => 'native', driver, 'id', 'x', 'native-id'), 'native');
    assert.deepEqual(await plugin.findElementsFromElement(async () => ['native'], driver, 'id', 'x', 'p'), ['native']);
  });

  it('finds an element by accessibility id, name and class name', async () => {
    assert.match(await find('accessibility id', 'title'), /^detox-/);
    assert.equal(await plugin.getText(noNext, driver, await find('name', 'Welcome')), 'Welcome');
    assert.equal(await plugin.getText(noNext, driver, await find('class name', 'UILabel')), 'Welcome');
  });

  it('returns the first of several matches, and all of them from findElements', async () => {
    assert.equal(await plugin.getText(noNext, driver, await find('id', 'row')), 'Row 1');
    const rows = (await plugin.findElements(noNext, driver, 'id', 'row')).map(idOf);
    assert.equal(rows.length, 2);
    assert.deepEqual(await Promise.all(rows.map((id) => plugin.getText(noNext, driver, id))), ['Row 1', 'Row 2']);
  });

  it('answers no such element, or an empty list, when nothing matches', async () => {
    await assert.rejects(plugin.findElement(noNext, driver, 'id', 'missing'), errors.NoSuchElementError);
    assert.deepEqual(await plugin.findElements(noNext, driver, 'id', 'missing'), []);
  });

  it('waits for an element to appear within the implicit wait', async () => {
    const waiting = {implicitWaitMs: 2000};
    const found = plugin.findElement(noNext, waiting as any, 'id', 'late');
    setTimeout(() => elements.push({identifier: 'late', label: 'Late'}), 300);
    assert.match(idOf(await found), /^detox-/);
    const start = performance.now();
    await assert.rejects(
      plugin.findElement(noNext, {implicitWaitMs: 400} as any, 'id', 'never'),
      errors.NoSuchElementError,
    );
    assert.ok(performance.now() - start >= 350);
  });

  it('refuses unsupported locators', async () => {
    await assert.rejects(plugin.findElement(noNext, driver, 'css selector', 'a'), errors.InvalidSelectorError);
    const parent = await find('id', 'title');
    await assert.rejects(
      plugin.findElementFromElement(noNext, driver, 'css selector', 'a', parent),
      errors.InvalidSelectorError,
    );
  });

  describe('inside an element', () => {
    beforeEach(() => {
      elements.push(
        {identifier: 'form', type: 'UIView'},
        {identifier: 'name', label: 'Inner name', type: 'UITextField', within: 'form'},
        {identifier: 'group', type: 'UIView', within: 'form'},
        {identifier: 'deep', label: 'Deep', type: 'UILabel', within: 'group'},
        {identifier: 'deep', label: 'Deep 2', type: 'UILabel', within: 'group'},
      );
    });

    it('finds the descendants of the element, at any depth, and nothing outside it', async () => {
      const form = await find('id', 'form');
      const name = idOf(await plugin.findElementFromElement(noNext, driver, 'id', 'name', form));
      assert.equal(await plugin.getText(noNext, driver, name), 'Inner name');
      const deep = (await plugin.findElementsFromElement(noNext, driver, 'id', 'deep', form)).map(idOf);
      assert.equal(deep.length, 2);
      assert.deepEqual(await Promise.all(deep.map((id) => plugin.getText(noNext, driver, id))), ['Deep', 'Deep 2']);
      // Neither the element itself nor views outside of it
      assert.deepEqual(await plugin.findElementsFromElement(noNext, driver, 'id', 'form', form), []);
      assert.deepEqual(await plugin.findElementsFromElement(noNext, driver, 'id', 'title', form), []);
      await assert.rejects(
        plugin.findElementFromElement(noNext, driver, 'id', 'title', form),
        errors.NoSuchElementError,
      );
    });

    it('searches inside an element found inside another one', async () => {
      const form = await find('id', 'form');
      const group = idOf(await plugin.findElementFromElement(noNext, driver, 'id', 'group', form));
      const deep = await plugin.findElementsFromElement(noNext, driver, 'id', 'deep', group);
      assert.equal(deep.length, 2);
      assert.deepEqual(await plugin.findElementsFromElement(noNext, driver, 'id', 'name', group), []);
    });

    it('waits for a descendant to appear within the implicit wait', async () => {
      const form = await find('id', 'form');
      const found = plugin.findElementFromElement(noNext, {implicitWaitMs: 2000} as any, 'id', 'late', form);
      setTimeout(() => elements.push({identifier: 'late', type: 'UILabel', within: 'form'}), 300);
      assert.match(idOf(await found), /^detox-/);
    });

    it('reports a parent that goes while waiting as stale', async () => {
      const form = await find('id', 'form');
      const found = plugin.findElementFromElement(noNext, {implicitWaitMs: 1000} as any, 'id', 'late', form);
      setTimeout(() => elements.splice(0, elements.length), 300);
      await assert.rejects(found, errors.StaleElementReferenceError);
    });

    it('refuses a parent that gains a look-alike with the child while waiting', async () => {
      const form = await find('id', 'form');
      const waiting = {implicitWaitMs: 2000} as any;
      const one = plugin.findElementFromElement(noNext, waiting, 'id', 'late', form);
      const many = plugin.findElementsFromElement(noNext, waiting, 'id', 'late', form);
      setTimeout(() => elements.push({identifier: 'form', type: 'UIView'}, {identifier: 'late', within: 'form'}), 300);
      await assert.rejects(one, errors.UnsupportedOperationError);
      await assert.rejects(many, errors.UnsupportedOperationError);
    });

    it('refuses to search inside an element whose locator matches several views', async () => {
      const row = idOf((await plugin.findElements(noNext, driver, 'id', 'row'))[1]);
      await assert.rejects(
        plugin.findElementFromElement(noNext, driver, 'id', 'name', row),
        errors.UnsupportedOperationError,
      );
      await assert.rejects(
        plugin.findElementsFromElement(noNext, driver, 'id', 'name', row),
        errors.UnsupportedOperationError,
      );
    });

    it('reports a parent that is gone as stale and an unknown parent as no such element', async () => {
      const form = await find('id', 'form');
      elements.splice(
        elements.findIndex((el) => el.identifier === 'form'),
        1,
      );
      await assert.rejects(
        plugin.findElementsFromElement(noNext, driver, 'id', 'name', form),
        errors.StaleElementReferenceError,
      );
      await assert.rejects(
        plugin.findElementFromElement(noNext, driver, 'id', 'name', 'nope'),
        errors.NoSuchElementError,
      );
    });
  });

  it('taps, types and clears, targeting the matched index', async () => {
    const second = idOf((await plugin.findElements(noNext, driver, 'id', 'row'))[1]);
    await plugin.click(noNext, driver, second);
    const tap = app.received.filter((m) => m.params?.action === 'tap').at(-1);
    assert.equal(tap.params.atIndex, 1);

    const input = await find('id', 'input');
    await plugin.setValue(noNext, driver, 'cd', input);
    assert.equal(await plugin.getText(noNext, driver, input), 'abcd');
    await plugin.clear(noNext, driver, input);
    assert.equal(await plugin.getText(noNext, driver, input), '');
  });

  it('refuses to type into or clear an element that takes no text, without tapping it', async () => {
    // A name that merely looks like a text input must not fool the check
    elements.push({identifier: 'submit', type: 'ChooseTextInput', kinds: ['UIButton'], enabled: true, visible: true});
    const submit = await find('id', 'submit');
    await assert.rejects(plugin.clear(noNext, driver, submit), errors.InvalidElementStateError);
    await assert.rejects(plugin.setValue(noNext, driver, 'x', submit), errors.InvalidElementStateError);
    assert.equal(elements.at(-1)?.taps ?? 0, 0);
  });

  it('accepts a subclass of a text input, whatever its name and placeholder', async () => {
    elements.push({identifier: 'amount', type: 'AmountEntry', kinds: ['UITextField'], enabled: true, visible: true});
    const amount = await find('id', 'amount');
    await plugin.setValue(noNext, driver, '5', amount);
    assert.equal(elements.at(-1)?.text, '5');
    await plugin.clear(noNext, driver, amount);
    assert.equal(elements.at(-1)?.text, '');
  });

  it('tells the text input from another element with the same locator', async () => {
    elements.push(
      {identifier: 'dup', type: 'UIButton', enabled: true, visible: true},
      {identifier: 'dup', type: 'UITextField', enabled: true, visible: true},
    );
    const [button, field] = (await plugin.findElements(noNext, driver, 'id', 'dup')).map(idOf);
    await assert.rejects(plugin.clear(noNext, driver, button), errors.InvalidElementStateError);
    await plugin.setValue(noNext, driver, 'x', field);
    assert.equal(elements.at(-1)?.text, 'x');
    // The index counts the text inputs only
    assert.equal(app.received.filter((m) => m.params?.action === 'typeText').at(-1).params.atIndex, 0);
    assert.equal(elements.at(-2)?.taps ?? 0, 0);
  });

  it('only lets the action match text inputs, so a view swapped in after the check is never tapped', async () => {
    const field: FakeElement = {identifier: 'swap', type: 'UITextField', enabled: true, visible: true};
    const button: FakeElement = {identifier: 'other', type: 'UIButton', enabled: true, visible: true};
    elements.push(field, button);
    const target = await find('id', 'swap');
    // The locator moves from the validated field to the button once the check is done
    const invoke = plugin._invoke.bind(plugin);
    plugin._invoke = async (params, opts) => {
      const res = await invoke(params, opts);
      if (params.predicate?.type === 'and') {
        [field.identifier, button.identifier] = ['other', 'swap'];
      }
      return res;
    };
    await assert.rejects(plugin.clear(noNext, driver, target), errors.StaleElementReferenceError);
    assert.equal(button.taps ?? 0, 0);
    const request = app.received.filter((m) => m.params?.action === 'clearText').at(-1);
    assert.equal(request.params.predicate.type, 'and');
  });

  it('translates WebDriver key codes before typing', async () => {
    const input = await find('id', 'input');
    await plugin.setValue(noNext, driver, 'ab\uE003', input);
    assert.equal(await plugin.getText(noNext, driver, input), 'aba');
    await plugin.clear(noNext, driver, input);
    await plugin.setValue(noNext, driver, 'ab\uE017', input);
    await plugin.setValue(noNext, driver, ['c', '\uE006', '\uE007'], input);
    const typed = app.received.filter((m) => m.params?.action === 'typeText').map((m) => m.params.params);
    assert.deepEqual(typed, [['ab\b'], ['ab\b'], ['c\n\n']]);
    assert.equal(await plugin.getText(noNext, driver, input), 'ac\n\n');
    await plugin.setValue(noNext, driver, 12, input);
    assert.deepEqual(app.received.filter((m) => m.params?.action === 'typeText').at(-1).params.params, ['12']);
  });

  it('reads attributes as strings', async () => {
    const input = await find('id', 'input');
    assert.equal(await plugin.getAttribute(noNext, driver, 'label', input), 'Name');
    assert.equal(await plugin.getAttribute(noNext, driver, 'name', input), 'input');
    assert.equal(await plugin.getAttribute(noNext, driver, 'enabled', input), 'true');
    assert.equal(await plugin.getAttribute(noNext, driver, 'nope', input), null);
    assert.equal(await plugin.getAttribute(noNext, driver, 'constructor', input), null);
    assert.equal(await plugin.getAttribute(noNext, driver, 'toString', input), null);
  });

  it('reports displayed and enabled state', async () => {
    assert.equal(await plugin.elementDisplayed(noNext, driver, await find('id', 'title')), true);
    const off = await find('id', 'off');
    assert.equal(await plugin.elementDisplayed(noNext, driver, off), false);
    assert.equal(await plugin.elementEnabled(noNext, driver, off), false);
    assert.equal(await plugin.elementEnabled(noNext, driver, await find('id', 'title')), true);
  });

  it('keeps empty text instead of falling back to the label', async () => {
    elements.push({identifier: 'empty', label: 'Save', text: ''});
    assert.equal(await plugin.getText(noNext, driver, await find('id', 'empty')), '');
  });

  it('reads the frame as the element rect, the class as the name, and a property like an attribute', async () => {
    elements.push({
      identifier: 'box',
      type: 'UIButton',
      frame: {x: 20.5, y: 209, width: 59.25, height: 20},
      elementFrame: {x: 20.5, y: 5, width: 59.25, height: 20},
    });
    const box = await find('id', 'box');
    assert.deepEqual(await plugin.getElementRect(noNext, driver, box), {x: 20.5, y: 209, width: 59.25, height: 20});
    assert.equal(await plugin.getName(noNext, driver, box), 'UIButton');
    assert.equal(await plugin.getProperty(noNext, driver, 'label', await find('id', 'input')), 'Name');
    assert.equal(await plugin.getProperty(noNext, driver, 'nope', box), null);
    // No frame reported
    await assert.rejects(plugin.getElementRect(noNext, driver, await find('id', 'title')), errors.UnknownError);
  });

  it('reports the state of a switch, or a subclass of one, as selected', async () => {
    elements.push(
      {identifier: 'on', type: 'UISwitch', value: '1'},
      {identifier: 'off-switch', type: 'RCTSwitch', kinds: ['UISwitch'], value: '0'},
    );
    assert.equal(await plugin.elementSelected(noNext, driver, await find('id', 'on')), true);
    assert.equal(await plugin.elementSelected(noNext, driver, await find('id', 'off-switch')), false);
    await assert.rejects(
      plugin.elementSelected(noNext, driver, await find('id', 'title')),
      errors.UnsupportedOperationError,
    );
  });

  it('does not take a custom switch value for a state', async () => {
    elements.push({identifier: 'custom', type: 'UISwitch', value: 'On'});
    await assert.rejects(plugin.elementSelected(noNext, driver, await find('id', 'custom')), errors.UnknownError);
  });

  it('reports a switch that disappears while it is checked as stale', async () => {
    elements.push({identifier: 'gone', type: 'UISwitch', value: '1'});
    const id = await find('id', 'gone');
    const invoke = plugin._invoke.bind(plugin);
    let calls = 0;
    plugin._invoke = async (...args) => {
      const answer = await invoke(...args);
      if (++calls === 1) {
        elements.pop();
      }
      return answer;
    };
    await assert.rejects(plugin.elementSelected(noNext, driver, id), errors.StaleElementReferenceError);
  });

  it('reports a switch replaced by another view at the same locator as stale', async () => {
    elements.push({identifier: 'swapped', type: 'UISwitch', value: '1', layer: 'switch'});
    const id = await find('id', 'swapped');
    const invoke = plugin._invoke.bind(plugin);
    let calls = 0;
    plugin._invoke = async (...args) => {
      const answer = await invoke(...args);
      if (++calls === 1) {
        elements.pop();
        elements.push({identifier: 'swapped', type: 'UIButton', layer: 'button'});
      }
      return answer;
    };
    await assert.rejects(plugin.elementSelected(noNext, driver, id), errors.StaleElementReferenceError);
  });

  it('reads the switch it was asked about when its locator matches several views', async () => {
    elements.push(
      {identifier: 'dup', type: 'UIButton'},
      {identifier: 'dup', type: 'UISwitch', value: '1'},
      {identifier: 'dup', type: 'UISwitch', value: '0'},
    );
    const [, second, third] = (await plugin.findElements(noNext, driver, 'id', 'dup')).map(idOf);
    assert.equal(await plugin.elementSelected(noNext, driver, second), true);
    assert.equal(await plugin.elementSelected(noNext, driver, third), false);
  });

  it('passes the element state commands through outside DETOX', async () => {
    await plugin.setContext(async () => null, driver, 'NATIVE_APP');
    for (const call of [
      plugin.getElementRect(async () => 'native', driver, 'x'),
      plugin.elementSelected(async () => 'native', driver, 'x'),
      plugin.getName(async () => 'native', driver, 'x'),
      plugin.getProperty(async () => 'native', driver, 'n', 'x'),
      plugin.getElementScreenshot(async () => 'native', driver, 'x'),
    ]) {
      assert.equal(await call, 'native');
    }
  });

  describe('element screenshot', () => {
    it('returns the PNG the app saved as base64 and removes the file', async () => {
      const shot = await plugin.getElementScreenshot(noNext, driver, await find('id', 'title'));
      assert.equal(shot, FAKE_PNG.toString('base64'));
      const saved = app.received.at(-1).params;
      assert.equal(saved.action, 'takeScreenshot');
      assert.equal(saved.params, undefined);
      await assert.rejects(readFile(elements[0].savedTo!), {code: 'ENOENT'});
    });

    it('fails with unknown error when the file is missing or no path is reported', async () => {
      elements.push({identifier: 'ghost', screenshot: 'missing'}, {identifier: 'mute', screenshot: 'no-path'});
      await assert.rejects(plugin.getElementScreenshot(noNext, driver, await find('id', 'ghost')), errors.UnknownError);
      await assert.rejects(plugin.getElementScreenshot(noNext, driver, await find('id', 'mute')), errors.UnknownError);
    });

    it('reports the read failure when the file cannot be removed either', async () => {
      elements.push({identifier: 'dir', screenshot: 'directory'});
      await assert.rejects(plugin.getElementScreenshot(noNext, driver, await find('id', 'dir')), (err: Error) => {
        assert.ok(err instanceof errors.UnknownError);
        assert.match(err.message, /Could not read the element screenshot/);
        return true;
      });
    });

    it('refuses a file outside the data container, or a link to one, and leaves both intact', async () => {
      elements.push({identifier: 'out', screenshot: 'outside'}, {identifier: 'link', screenshot: 'symlink'});
      for (const identifier of ['out', 'link']) {
        await assert.rejects(
          plugin.getElementScreenshot(noNext, driver, await find('id', identifier)),
          (err: Error) => err instanceof errors.UnknownError && /outside the app's data container/.test(err.message),
        );
        const outside = elements.find((el) => el.identifier === identifier)!.savedTo!;
        assert.equal((await readFile(outside)).toString('base64'), FAKE_PNG.toString('base64'));
        if (identifier === 'link') {
          const link = path.join(dataDir, `fake-detox-${elements.findIndex((el) => el.identifier === 'link')}.png`);
          assert.ok((await lstat(link)).isSymbolicLink());
        }
        await rm(path.dirname(outside), {recursive: true});
      }
    });

    it('reports an element that is gone as stale and an unknown id as no such element', async () => {
      const id = await find('id', 'title');
      elements.splice(0, 1);
      await assert.rejects(plugin.getElementScreenshot(noNext, driver, id), errors.StaleElementReferenceError);
      await assert.rejects(plugin.getElementScreenshot(noNext, driver, 'nope'), errors.NoSuchElementError);
    });
  });

  it('does not report an app failure as not displayed', async () => {
    const id = await find('id', 'title');
    app.disconnect();
    await assert.rejects(plugin.elementDisplayed(noNext, driver, id), errors.UnknownError);
  });

  it('asks Detox for the first match only when finding a single element', async () => {
    const lastMatchesRequest = () => app.received.filter((m) => m.params?.action === 'getAttributes').at(-1);
    await find('id', 'row');
    assert.equal(lastMatchesRequest().params.atIndex, 0);
    await plugin.findElements(noNext, driver, 'id', 'row');
    assert.equal('atIndex' in lastMatchesRequest().params, false);
  });

  it('reports an element stale when its index is past the end of the remaining matches', async () => {
    const [first, last] = (await plugin.findElements(noNext, driver, 'id', 'row')).map(idOf);
    elements.splice(
      elements.findIndex((el) => el.label === 'Row 2'),
      1,
    );
    await assert.rejects(plugin.click(noNext, driver, last), errors.StaleElementReferenceError);
    await assert.rejects(plugin.getText(noNext, driver, last), errors.StaleElementReferenceError);
    assert.equal(await plugin.getText(noNext, driver, first), 'Row 1');
  });

  it('does not take a label for a visibility failure when the element is gone', async () => {
    elements.push({identifier: 'pay', label: 'Payment is not visible', visible: true});
    const id = await find('name', 'Payment is not visible');
    assert.equal(await plugin.elementDisplayed(noNext, driver, id), true);
    elements.pop();
    await assert.rejects(plugin.elementDisplayed(noNext, driver, id), errors.StaleElementReferenceError);
  });

  it('treats a class the app does not have as no match, waiting for it like any other', async () => {
    assert.deepEqual(await plugin.findElements(noNext, driver, 'class name', 'NoSuchFixtureClass'), []);
    await assert.rejects(
      plugin.findElement(noNext, driver, 'class name', 'NoSuchFixtureClass'),
      errors.NoSuchElementError,
    );
  });

  it('maps failures to W3C errors', async () => {
    await assert.rejects(plugin.click(noNext, driver, await find('id', 'off')), errors.ElementNotInteractableError);
    const title = await find('id', 'title');
    elements.shift();
    await assert.rejects(plugin.click(noNext, driver, title), errors.StaleElementReferenceError);
    await assert.rejects(plugin.elementDisplayed(noNext, driver, title), errors.StaleElementReferenceError);
    await assert.rejects(plugin.click(noNext, driver, 'unknown-id'), errors.NoSuchElementError);
  });

  it('forgets the elements when the session ends', async () => {
    const id = await find('id', 'input');
    await plugin.deleteSession(async () => null);
    assert.equal(plugin._elements.get(id), undefined);
  });
});
