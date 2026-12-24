import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';

import {DOMParser} from '@xmldom/xmldom';
import {errors} from 'appium/driver.js';
import {util} from 'appium/support.js';
import fontoxpath from 'fontoxpath';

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
    assert.ok(source.includes('<Hosting_Content_ '));
    assert.ok(source.includes('class="Hosting&lt;Content&gt;"'));
    // Any XML parser reads it, and the class is the original text again
    const xml = new DOMParser({
      onError: (level, message) => {
        throw new Error(`${level}: ${message}`);
      },
    }).parseFromString(source, 'text/xml');
    assert.equal(xml.getElementsByTagName('Hosting_Content_')[0].getAttribute('class'), 'Hosting<Content>');
    assert.equal(xml.getElementsByTagName('*').length, elements.length + 1);
  });

  it('returns the page source as the app wrote it when that cannot be read', async () => {
    const raw = '<ViewHierarchy> not a hierarchy';
    await plugin.deleteSession(async () => null);
    plugin = new TestPlugin('detox-xcuitest');
    const args: any = {alwaysMatch: {'appium:detox': {connectTimeout: 500}}};
    await plugin.createSession(async () => ({value: ['sid', {}, 'W3C']}), driver, args);
    const reply = async (msg: any) =>
      msg.type === 'generateViewHierarchyXml'
        ? {type: 'generateViewHierarchyXmlResult', params: {viewHierarchy: raw}}
        : defaultReply(msg);
    await FakeApp.fromArgs(args.alwaysMatch['appium:processArguments'].args, reply).connect();
    await plugin.setContext(noNext, driver, 'DETOX');
    assert.equal(await plugin.getPageSource(noNext), raw);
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

  it('supports the functions of XPath 3.1', async () => {
    assert.equal(
      (await all("//UITableViewCell[contains(@label, 'Row') and xs:integer(string-length(@id)) > 1]")).length,
      2,
    );
  });

  it('waits for look-alikes that cannot be told apart yet to settle', async () => {
    const twin = {type: 'UIStackView', elementFrame: frame(0, 0, 10, 10), frame: frame(0, 500, 10, 10)};
    elements.push({identifier: 'twin', ...twin}, {identifier: 'twin', ...twin});
    setTimeout(() => elements.pop(), 300);
    try {
      driver.implicitWaitMs = 3000;
      assert.equal((await all('//UIStackView')).length, 1);
    } finally {
      driver.implicitWaitMs = 0;
    }
  });

  it('tells a gone parent from one that the hierarchy does not show as Detox does', async () => {
    elements.push({
      identifier: 'tilted',
      type: 'UIView',
      within: 'list',
      elementFrame: frame(0, 300, 50, 20),
      frame: frame(0, 400, 50, 20),
      xmlFrame: frame(0, 300, 40, 20),
    });
    const tilted = await plugin.findElement(noNext, driver, 'id', 'tilted');
    await assert.rejects(
      plugin.findElementsFromElement(noNext, driver, 'xpath', './/*', idOf(tilted)),
      errors.UnsupportedOperationError,
    );
  });

  describe('against how Detox matches', () => {
    let app: FakeApp;
    const matchers = () =>
      app.received.filter((msg) => msg.type === 'invoke').map((msg) => JSON.stringify(msg.params.predicate));
    beforeEach(async () => {
      // Replace the app by one that records what it is asked
      await plugin.deleteSession(async () => null);
      plugin = new TestPlugin('detox-xcuitest');
      const args: any = {alwaysMatch: {'appium:detox': {connectTimeout: 500}}};
      await plugin.createSession(async () => ({value: ['sid', {}, 'W3C']}), driver, args);
      app = FakeApp.fromArgs(args.alwaysMatch['appium:processArguments'].args, elementsReply(elements, defaultReply));
      await app.connect();
      await plugin.setContext(noNext, driver, 'DETOX');
    });

    it('matches a view by its id alone, so a label that Detox cannot match does not hide it', async () => {
      elements.push({
        within: 'list',
        identifier: 'save',
        label: 'Save',
        type: 'RCTView',
        elementFrame: frame(0, 300, 50, 20),
        frame: frame(0, 300, 50, 20),
      });
      assert.equal((await all("//*[@id='save']")).length, 1);
      assert.ok(matchers().every((matcher) => !matcher.includes('label')));
    });

    it('finds the views of a Swift app, which the XML names without the module, by id', async () => {
      elements.push({
        within: 'list',
        identifier: 'checkout',
        type: 'MyApp.CheckoutButton',
        xmlClass: 'CheckoutButton',
        elementFrame: frame(0, 300, 50, 20),
        frame: frame(0, 300, 50, 20),
      });
      const [button] = await all("//*[@id='checkout']");
      assert.ok(button);
      assert.deepEqual(await plugin.findElementsFromElement(noNext, driver, 'xpath', './/*', button), []);
      // Without an id the class would have to be named with its module, which the XML does not do
      elements.push({
        type: 'MyApp.Plain',
        xmlClass: 'Plain',
        elementFrame: frame(0, 400, 5, 5),
        frame: frame(0, 400, 5, 5),
      });
      assert.deepEqual(await all('//Plain'), []);
    });

    it('finds a view by id although Detox names its class by the mangled Swift name', async () => {
      elements.push({
        within: 'list',
        identifier: 'generic',
        type: '_TtGC5MyApp3GenSi_',
        xmlClass: 'Gen<Int>',
        elementFrame: frame(0, 300, 50, 20),
        frame: frame(0, 300, 50, 20),
      });
      const [view] = await all("//*[@id='generic']");
      assert.deepEqual(await plugin.findElementsFromElement(noNext, driver, 'xpath', './/*', view), []);
    });

    it('finds a view by its unique id although Objective-C names its class differently', async () => {
      elements.push({
        within: 'list',
        identifier: 'screen',
        type: 'RNSScreenView',
        xmlClass: 'ScreenView',
        elementFrame: frame(0, 300, 50, 20),
        frame: frame(0, 300, 50, 20),
      });
      assert.equal((await all("//*[@id='screen']")).length, 1);
    });

    it('narrows the match of a view without an id to what is inside a view with a unique id', async () => {
      assert.equal((await all('//UIButton')).length, 2);
      assert.ok(matchers().some((matcher) => matcher.includes('"type":"ancestor"') && matcher.includes('cell-1')));
    });

    it('leaves out a view that is different in the XML and keeps the others', async () => {
      elements.push(
        {within: 'list', type: 'UISlider', elementFrame: frame(0, 500, 90, 10), frame: frame(0, 500, 90, 10)},
        {
          type: 'UISlider',
          elementFrame: frame(0, 600, 90, 10),
          frame: frame(0, 600, 90, 10),
          xmlFrame: frame(0, 600, 80, 10),
        },
      );
      assert.deepEqual(await all('//UISlider').then((ids) => ids.length), 1);
      elements.pop();
      elements.pop();
      elements.push({
        type: 'UISwitch',
        elementFrame: frame(0, 1, 5, 5),
        frame: frame(0, 1, 5, 5),
        xmlFrame: frame(0, 1, 9, 5),
      });
      assert.deepEqual(await all('//UISwitch'), []);
    });

    it('reports look-alikes that Detox has more of than the XML, after the wait', async () => {
      elements.push(
        {within: 'list', type: 'UIStepper', elementFrame: frame(0, 700, 5, 5), frame: frame(0, 700, 5, 5)},
        {
          within: 'list',
          type: 'UIStepper',
          elementFrame: frame(0, 700, 5, 5),
          frame: frame(0, 700, 5, 5),
          hidden: true,
        },
      );
      await assert.rejects(all('//UIStepper'), /the hierarchy has 1, Detox 2/);
    });

    it('searches inside a view found within a scroll view, whatever the offsets of the others', async () => {
      // Two scroll views with the same content: the second one is scrolled by 40 points, which the XML does not tell
      const content = (scroll: string, shown: number) => [
        {
          key: `${scroll}-panel`,
          type: 'UIPanel',
          within: scroll,
          elementFrame: frame(0, 0, 50, 50),
          frame: frame(0, shown, 50, 50),
        },
        {
          type: 'UILabel',
          text: scroll,
          within: `${scroll}-panel`,
          elementFrame: frame(0, 0, 20, 10),
          frame: frame(0, shown, 20, 10),
        },
      ];
      elements.push(
        {
          within: 'list',
          identifier: 'row1',
          type: 'UIScrollView',
          elementFrame: frame(0, 0, 100, 100),
          frame: frame(0, 0, 100, 100),
        },
        ...content('row1', 0),
        {
          within: 'list',
          identifier: 'row3',
          type: 'UIScrollView',
          elementFrame: frame(0, 100, 100, 100),
          frame: frame(0, 100, 100, 100),
        },
        ...content('row3', 60),
      );
      const [panel] = await all("//*[@id='row3']/UIPanel");
      const [label] = (await plugin.findElementsFromElement(noNext, driver, 'xpath', './/UILabel', panel)).map(idOf);
      assert.equal(await plugin.getText(noNext, driver, label), 'row3');
      assert.equal(await screenY(label), 60);
    });

    it('keeps a repeated id to the scroll view it is in, whatever the offsets of the others', async () => {
      // The positions of the XML, shifted by one scroll offset, fit the two screen positions the wrong way round
      elements.push(
        {
          within: 'list',
          identifier: 'row3',
          type: 'UIScrollView',
          elementFrame: frame(0, 100, 100, 100),
          frame: frame(0, 100, 100, 100),
        },
        {
          within: 'row3',
          identifier: 'repeated',
          type: 'UIPanel',
          elementFrame: frame(0, 90, 50, 20),
          frame: frame(0, 190, 50, 20),
        },
        {
          within: 'list',
          identifier: 'row4',
          type: 'UIScrollView',
          elementFrame: frame(0, 140, 100, 100),
          frame: frame(0, 140, 100, 100),
        },
        {
          within: 'row4',
          identifier: 'repeated',
          type: 'UIPanel',
          elementFrame: frame(0, 90, 50, 20),
          frame: frame(0, 150, 50, 20),
        },
      );
      const [third] = await all("//*[@id='row3']/*[@id='repeated']");
      const [fourth] = await all("//*[@id='row4']/*[@id='repeated']");
      assert.equal(await screenY(third), 190);
      assert.equal(await screenY(fourth), 150);
    });

    it('does not pair look-alikes across scroll views that have no unique id', async () => {
      // One shift of -40 fits the XML positions the wrong way round, but the scroll views are scrolled on their own
      const scroll = (key: string, y: number, shown: number, child: string): FakeElement[] => [
        {
          key,
          within: 'list',
          type: 'UIScrollView',
          elementFrame: frame(10, y, 300, 160),
          frame: frame(10, y, 300, 160),
        },
        {
          key: `${key}-panel`,
          within: key,
          identifier: 'repeated',
          type: 'UIPanel',
          elementFrame: frame(0, 90, 200, 60),
          frame: frame(10, y + 90 - shown, 200, 60),
        },
        {
          within: `${key}-panel`,
          identifier: child,
          type: 'UILabel',
          elementFrame: frame(0, 0, 20, 10),
          frame: frame(10, y + 90 - shown, 20, 10),
        },
      ];
      elements.push(...scroll('s1', 340, 0, 'child3'), ...scroll('s2', 380, 80, 'child4'));
      await assert.rejects(all("//UIPanel[UILabel[@id='child3']]"), /look the same/);
      await assert.rejects(all("//UIPanel[UILabel[@id='child4']]"), /look the same/);
    });

    it('tells views whose position has a fraction apart as the XML does, with whole numbers', async () => {
      const row = (key: string, y: number, x: number): FakeElement[] => [
        {key, within: 'group', type: 'UIView', elementFrame: frame(10, y, 300, 80), frame: frame(10, y, 300, 80)},
        {within: key, type: 'UIPanel', elementFrame: frame(x, 0, 200, 60), frame: frame(10 + x, y, 200, 60)},
      ];
      elements.push(
        {
          identifier: 'group',
          within: 'list',
          type: 'UIView',
          elementFrame: frame(0, 0, 400, 400),
          frame: frame(0, 0, 400, 400),
        },
        ...row('r1', 240, 0),
        ...row('r2', 330, 1.33),
      );
      assert.equal((await all('//UIPanel')).length, 2);
      assert.equal((await all('//UIPanel[@x="0"]')).length, 1);
      assert.equal((await all('//UIPanel[@x="1"]')).length, 1);
    });

    it('tells views of nearly the same size apart as the XML does, with whole numbers', async () => {
      elements.push(
        {within: 'list', type: 'UIPanel', elementFrame: frame(0, 500, 200, 60), frame: frame(0, 500, 200, 60)},
        {within: 'list', type: 'UIPanel', elementFrame: frame(0, 590, 201.33, 60), frame: frame(0, 590, 201.33, 60)},
      );
      assert.equal((await all('//UIPanel')).length, 2);
      assert.equal((await all('//UIPanel[@width="200"]')).length, 1);
    });

    it('returns a page source that XPath reads as it does here', async () => {
      const expression = '//UITableViewCell[node()[1][self::UIButton]]/UIButton';
      const xml = new DOMParser().parseFromString(await plugin.getPageSource(noNext), 'text/xml');
      assert.equal(fontoxpath.evaluateXPathToNumber(`count(${expression})`, xml as unknown as Node), 2);
      assert.equal((await all(expression)).length, 2);
    });

    it('pairs many look-alikes at once', async () => {
      for (let i = 0; i < 200; i++) {
        elements.push(
          {
            identifier: `c${i}`,
            type: 'UIView',
            within: 'list',
            elementFrame: frame(0, 1000 + i * 10, 9, 9),
            frame: frame(0, 3000 + i * 10, 9, 9),
          },
          {
            type: 'UIPickerView',
            within: `c${i}`,
            elementFrame: frame(1, 1, 5, 5),
            frame: frame(1, 3001 + i * 10, 5, 5),
          },
        );
      }
      const ids = await all('//UIPickerView');
      assert.equal(ids.length, 200);
      // The XML lists rows in reverse: the first one found is the last row
      assert.equal(await screenY(ids[0]), 3001 + 199 * 10);
      assert.equal(await screenY(ids[199]), 3001);
    });
  });
});
