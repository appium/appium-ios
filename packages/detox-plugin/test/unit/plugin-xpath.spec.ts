import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {errors} from 'appium/driver.js';
import {util} from 'appium/support.js';

import {Hierarchy} from '../../lib/hierarchy.js';
import {defaultReply, FakeApp} from './fake-app.js';
import {elementsReply, type FakeElement} from './fake-elements.js';
import {TestPlugin} from './test-plugin.js';

const noNext = async () => {
  throw new Error('next() must not be called');
};
const idOf = (el: any) => util.unwrapElement(el) as string;
const frame = (x: number, y: number, width: number, height: number) => ({x, y, width, height});

describe('DetoxXcuitestPlugin XPath', () => {
  let plugin: TestPlugin;
  let elements: FakeElement[];
  const driver: any = {implicitWaitMs: 0};

  // Rows in a table that is scrolled by 100 points: the XML has no scroll offsets, so its positions are 100 less
  beforeEach(async () => {
    plugin = new TestPlugin('detox-xcuitest');
    elements = [
      {identifier: 'list', type: 'UITableView', elementFrame: frame(0, 0, 400, 800), frame: frame(0, 0, 400, 800)},
      ...[1, 2].flatMap((n): FakeElement[] => [
        {
          identifier: `cell-${n}`,
          label: `Row ${n}`,
          type: 'UITableViewCell',
          within: 'list',
          elementFrame: frame(0, (n - 1) * 44, 400, 44),
          frame: frame(0, 100 + (n - 1) * 44, 400, 44),
        },
        {
          label: 'Delete',
          type: 'UIButton',
          within: `cell-${n}`,
          elementFrame: frame(300, 5, 60, 30),
          frame: frame(300, 105 + (n - 1) * 44, 60, 30),
        },
      ]),
      {
        identifier: 'hosted',
        type: 'Hosting<Content>',
        within: 'list',
        elementFrame: frame(0, 90, 50, 20),
        frame: frame(0, 190, 50, 20),
      },
    ];
    const args: any = {alwaysMatch: {'appium:detox': {connectTimeout: 500}}};
    await plugin.createSession(async () => ({value: ['sid', {}, 'W3C']}), driver, args);
    const app = FakeApp.fromArgs(
      args.alwaysMatch['appium:processArguments'].args,
      elementsReply(elements, defaultReply),
    );
    await app.connect();
    await plugin.setContext(noNext, driver, 'DETOX');
  });
  afterEach(async () => {
    await plugin.deleteSession(async () => null);
  });

  const all = async (xpath: string) => (await plugin.findElements(noNext, driver, 'xpath', xpath)).map(idOf);
  const screenY = async (id: string) =>
    JSON.parse((await plugin.getAttribute(noNext, driver, 'frame', id)) as string).y;

  it('passes xpath through outside the DETOX context', async () => {
    await plugin.setContext(async () => null, driver, 'NATIVE_APP');
    assert.equal(await plugin.findElement(async () => 'native', driver, 'xpath', '//a'), 'native');
  });

  it('finds the elements the expression selects, in document order, each one the right view', async () => {
    // The XML lists the rows in reverse: the second Delete button comes first
    const buttons = await all('//UIButton');
    assert.deepEqual(await Promise.all(buttons.map(screenY)), [149, 105]);
    const [one] = await all("//UIButton[../@label='Row 1']");
    assert.equal(await screenY(one), 105);
    assert.equal(buttons[1], one);
    assert.equal(idOf(await plugin.findElement(noNext, driver, 'xpath', '(//UIButton)[2]')), one);
  });

  it('finds inside an element, but not the element itself', async () => {
    const [row] = await all("//UITableViewCell[@label='Row 2']");
    const [inside] = (await plugin.findElementsFromElement(noNext, driver, 'xpath', './/UIButton', row)).map(idOf);
    assert.equal(await screenY(inside), 149);
    assert.deepEqual(
      await plugin.findElementsFromElement(noNext, driver, 'xpath', '//UIButton', row).then((l) => l.length),
      2,
    );
    assert.deepEqual(await plugin.findElementsFromElement(noNext, driver, 'xpath', 'self::*', row), []);
    await assert.rejects(
      plugin.findElementFromElement(noNext, driver, 'xpath', './UILabel', row),
      errors.NoSuchElementError,
    );
  });

  it('refuses a parent that is gone', async () => {
    const [row] = await all("//UITableViewCell[@label='Row 2']");
    elements.splice(
      elements.findIndex((el) => el.identifier === 'cell-2'),
      1,
    );
    await assert.rejects(
      plugin.findElementsFromElement(noNext, driver, 'xpath', './/UIButton', row),
      errors.StaleElementReferenceError,
    );
  });

  it('reads Swift generics in class names', async () => {
    assert.equal((await all("//*[@class='Hosting<Content>']")).length, 1);
    assert.equal((await all('//Hosting_Content_')).length, 1);
  });

  it('returns the page source as the XML that XPath runs on', async () => {
    const source = await plugin.getPageSource(noNext);
    assert.ok(source.includes('<Hosting_Content_ class="Hosting&lt;Content&gt;"'));
    const classes = Hierarchy.parse(source).views.map((view) => view.className);
    assert.equal(classes.length, elements.length);
    assert.ok(classes.includes('Hosting<Content>'));
  });

  it('reports no match as an empty list and no such element', async () => {
    assert.deepEqual(await all('//UISwitch'), []);
    await assert.rejects(plugin.findElement(noNext, driver, 'xpath', '//UISwitch'), errors.NoSuchElementError);
  });

  it('rejects malformed expressions and ones that do not select elements', async () => {
    await assert.rejects(plugin.findElement(noNext, driver, 'xpath', '//['), errors.InvalidSelectorError);
    await assert.rejects(
      plugin.findElements(noNext, driver, 'xpath', '//UIButton/@label'),
      errors.InvalidSelectorError,
    );
    await assert.rejects(
      plugin.findElements(noNext, driver, 'xpath', 'count(//UIButton)'),
      errors.InvalidSelectorError,
    );
  });

  it('refuses views it cannot tell apart', async () => {
    elements.push(
      {identifier: 'twin', type: 'UIStackView', elementFrame: frame(0, 0, 10, 10), frame: frame(0, 500, 10, 10)},
      {identifier: 'twin', type: 'UIStackView', elementFrame: frame(0, 0, 10, 10), frame: frame(0, 500, 10, 10)},
    );
    await assert.rejects(all('//UIStackView'), errors.UnsupportedOperationError);
  });
});
