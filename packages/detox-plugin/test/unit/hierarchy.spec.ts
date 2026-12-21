import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {DOMParser} from '@xmldom/xmldom';
import {errors} from 'appium/driver.js';
import fontoxpath from 'fontoxpath';

import {viewPredicate} from '../../lib/elements.js';
import {Hierarchy, keyOf, pairViews, sameKey, type Frame, type ViewKey} from '../../lib/hierarchy.js';

/** Hierarchy text as Detox writes it: the children of the root, one tag per line, values not escaped. */
const detox = (...tags: string[]) =>
  `<?xml version="1.0" encoding="utf-8"?>\n<ViewHierarchy>\n${tags.join('\n')}\n</ViewHierarchy>`;
const frame = (x: number, y: number, width = 1, height = 1): Frame => ({x, y, width, height});
const key = (className: string, id = '', label = '', at = frame(0, 0)): ViewKey => ({className, id, label, frame: at});

describe('Hierarchy', () => {
  it('lists the views with the position of each in the coordinates of the root', () => {
    const {views} = Hierarchy.parse(
      detox(
        ' <UIWindow alpha="1.0" class="UIWindow" height="800" width="400">',
        '  <UIView alpha="1.0" class="UIView" height="50" id="a" label="A" width="100" x="10" y="20">',
        '   <UIButton alpha="1.0" class="UIButton" height="30" width="30" x="5" y="5" />',
        '  </UIView>',
        ' </UIWindow>',
      ),
    );
    assert.deepEqual(
      views.map((view) => [view.className, view.id, view.label, view.origin.x, view.origin.y]),
      [
        ['UIWindow', '', '', 0, 0],
        ['UIView', 'a', 'A', 10, 20],
        ['UIButton', '', '', 15, 25],
      ],
    );
  });

  it('reads Swift types as names, whatever they contain', async () => {
    const names = ['_UIHostingView<ModifiedContent<AnyView, RootModifier>>', '(Int, String)', 'Hosting<Content>'];
    const hierarchy = Hierarchy.parse(
      detox(...names.map((name) => ` <${name} alpha="1.0" class="${name}" height="1" width="1" x="0" y="0" />`)),
    );
    assert.deepEqual(
      hierarchy.views.map((view) => view.className),
      names,
    );
    assert.deepEqual(
      (await hierarchy.select(`//*[@class='${names[0]}']`)).map((view) => view.className),
      [names[0]],
    );
    // The XML it writes is well-formed whatever the names were
    assert.doesNotThrow(() =>
      new DOMParser({
        onError: (level, message) => {
          throw new Error(`${level}: ${message}`);
        },
      }).parseFromString(hierarchy.toXml(), 'text/xml'),
    );
  });

  it('keeps values as they are written, whatever they contain', async () => {
    const labels = ['15" screen', 'a &nbsp; b &amp; c', 'two\nlines\tand a tab', '<b>bold</b> & more'];
    const hierarchy = Hierarchy.parse(
      detox(
        ...labels.map(
          (label) => ` <UILabel alpha="1.0" class="UILabel" height="1" label="${label}" width="1" x="0" y="0" />`,
        ),
      ),
    );
    assert.deepEqual(
      hierarchy.views.map((view) => view.label),
      labels,
    );
    assert.equal((await hierarchy.select(`//UILabel[@label='${labels[2]}']`)).length, 1);
    // ... also after the XML it writes is read by a parser
    const xml = new DOMParser().parseFromString(hierarchy.toXml(), 'text/xml');
    assert.deepEqual(
      Array.from(xml.getElementsByTagName('UILabel')).map((el) => el.getAttribute('label')),
      labels,
    );
  });

  it('writes XML 1.0 that a strict parser reads when the app has characters it forbids', async () => {
    const hierarchy = Hierarchy.parse(
      detox(
        ' <UILabel alpha="1.0" class="UILabel" height="1" label="abc\fdef" text="abc\fdef" width="1" x="0" y="0" />',
      ),
    );
    const xml = new DOMParser({
      onError: (level, message) => {
        // The parser only remarks on the replacement character
        if (level !== 'warning') {
          throw new Error(`${level}: ${message}`);
        }
      },
    }).parseFromString(hierarchy.toXml(), 'text/xml');
    assert.equal(xml.getElementsByTagName('UILabel')[0].getAttribute('label'), 'abc\uFFFDdef');
    assert.equal((await hierarchy.select("//UILabel[@label='abc\uFFFDdef']")).length, 1);
    // The label Detox reports is still the same view
    assert.ok(sameKey(hierarchy.views[0], {...hierarchy.views[0], label: 'abc\fdef'}));
  });

  it('writes the same nodes as the ones XPath runs on', async () => {
    const hierarchy = Hierarchy.parse(
      detox(
        ' <UIView alpha="1.0" class="UIView" height="5" width="5" x="0" y="0">',
        '  <UILabel alpha="1.0" class="UILabel" height="1" width="1" x="0" y="0" />',
        ' </UIView>',
      ),
    );
    const expression = '//UIView[node()[1][self::UILabel]]/UILabel';
    const written = new DOMParser().parseFromString(hierarchy.toXml(), 'text/xml');
    assert.equal((await hierarchy.select(expression)).length, 1);
    assert.equal(fontoxpath.evaluateXPathToNumber(`count(${expression})`, written as unknown as Node), 1);
  });

  it('does not let a value add views', () => {
    const forged = 'x" /><UIButton class="UIButton" id="delete" width="1" height="1" x="0" y="0" /><a b="';
    const hierarchy = Hierarchy.parse(
      detox(` <UILabel alpha="1.0" class="UILabel" height="1" label="${forged}" text="hi" width="1" x="0" y="0" />`),
    );
    assert.deepEqual(
      hierarchy.views.map((view) => view.className),
      ['UILabel'],
    );
  });

  it('keeps the page of a web view as text', async () => {
    const html = '<html><!-- a > <b c="d --><p>]]></p></html>';
    const hierarchy = Hierarchy.parse(
      detox(
        ' <WKWebView alpha="1.0" class="WKWebView" height="9" width="9" x="0" y="0">',
        `  \t<![CDATA[${html}]]>`,
        ' </WKWebView>',
        ' <UIButton alpha="1.0" class="UIButton" height="1" id="after" width="1" x="0" y="0" />',
      ),
    );
    assert.deepEqual(
      hierarchy.views.map((view) => view.className),
      ['WKWebView', 'UIButton'],
    );
    assert.equal((await hierarchy.select('//WKWebView'))[0].element.textContent, html);
  });

  it('selects from a context view without returning it, and never the root', async () => {
    const hierarchy = Hierarchy.parse(
      detox(
        ' <UIView alpha="1.0" class="UIView" height="5" width="5" x="0" y="0">',
        '  <UIButton alpha="1.0" class="UIButton" height="1" width="1" x="0" y="0" />',
        ' </UIView>',
      ),
    );
    assert.deepEqual(
      (await hierarchy.select('//*')).map((view) => view.className),
      ['UIView', 'UIButton'],
    );
    const [view] = await hierarchy.select('//UIView');
    assert.deepEqual(
      (await hierarchy.select('descendant-or-self::*', view)).map((v) => v.className),
      ['UIButton'],
    );
  });

  it('refuses expressions that are malformed, select other nodes or build huge sequences', async () => {
    const hierarchy = Hierarchy.parse(detox(' <UIView alpha="1.0" class="UIView" height="5" width="5" x="0" y="0" />'));
    for (const expression of ['//[', '//UIView/@class', 'count(//*)', '1 to 100000000', '(//*)!(1 to 3)']) {
      await assert.rejects(hierarchy.select(expression), errors.InvalidSelectorError, expression);
    }
    await assert.rejects(hierarchy.select('(//UIView, //UIView, //UIView)'), /more nodes/);
  });

  it('fails on text that is not Detox hierarchy', () => {
    for (const text of ['', '<a><b></a>', '<ViewHierarchy>\n <UIView height="1"\n</ViewHierarchy>']) {
      assert.throws(() => Hierarchy.parse(text), errors.UnknownError);
    }
  });

  it('tells the views of a Swift app from Detox despite the module, and matches them by id when it can', () => {
    assert.ok(sameKey(key('CheckoutButton'), key('MyApp.CheckoutButton')));
    assert.ok(sameKey(key('Box<Item>'), key('MyApp.Box<Item>')));
    assert.ok(!sameKey(key('CheckoutButton'), key('MyApp.OtherButton')));
    assert.ok(!sameKey(key('A', '', '', frame(0, 0)), key('A', '', '', frame(5, 0))));
    // Detox's sizes are cut to whole numbers as the XML's are: 201.33 is 201, not 200
    assert.deepEqual(
      keyOf({className: 'A', elementFrame: {x: 0, y: 0, width: 201.33, height: 60.9}})?.frame,
      frame(0, 0, 201, 60),
    );
    assert.ok(!sameKey(key('A', '', '', frame(0, 0, 200, 60)), key('A', '', '', frame(0, 0, 201, 60))));
    assert.deepEqual(viewPredicate('A', 'save'), {type: 'id', value: 'save', isRegex: false});
    assert.deepEqual(viewPredicate('A', ''), {type: 'type', value: 'A'});
    assert.deepEqual(viewPredicate('A', 'save', 'card'), {
      type: 'and',
      predicates: [
        {type: 'id', value: 'save', isRegex: false},
        {type: 'ancestor', predicate: {type: 'id', value: 'card', isRegex: false}},
      ],
    });
    assert.deepEqual(viewPredicate('A', '', 'card'), {
      type: 'and',
      predicates: [
        {type: 'type', value: 'A'},
        {type: 'ancestor', predicate: {type: 'id', value: 'card', isRegex: false}},
      ],
    });
  });
});

describe('pairViews', () => {
  const [first, second] = Hierarchy.parse(
    detox(
      ' <V alpha="1.0" class="V" height="1" width="1" x="0" y="0" />',
      ' <V alpha="1.0" class="V" height="1" width="1" x="0" y="50" />',
    ),
  ).views;

  it('pairs views that one shift puts onto Detox positions, whatever the order', () => {
    const pairs = pairViews([first, second], [frame(0, 250), frame(0, 200)]);
    assert.deepEqual([pairs?.get(first), pairs?.get(second)], [1, 0]);
  });

  it('gives up when no shift fits or several do', () => {
    assert.equal(pairViews([first, second], [frame(0, 200), frame(0, 400)]), undefined);
    assert.equal(pairViews([first, first], [frame(0, 0), frame(0, 0)]), undefined);
    assert.equal(pairViews([first], []), undefined);
  });

  it('gives up when the shift leaves two views with the same two positions', () => {
    const rows = Hierarchy.parse(
      detox(
        ' <V alpha="1.0" class="V" height="1" width="1" x="0" y="100" />',
        ' <V alpha="1.0" class="V" height="1" width="1" x="0" y="200" />',
        ' <V alpha="1.0" class="V" height="1" width="1" x="0" y="200" />',
      ),
    ).views;
    // The first view fixes the shift, but which of the other two is which is a guess
    assert.equal(pairViews(rows, [frame(0, 100), frame(0, 200), frame(0, 200)]), undefined);
  });

  it('pairs many look-alikes', () => {
    const rows = Array.from(
      {length: 600},
      (_, i) => ` <V alpha="1.0" class="V" height="1" width="1" x="0" y="${i * 10}" />`,
    );
    const {views} = Hierarchy.parse(detox(...rows));
    const pairs = pairViews(views, views.map((view) => frame(view.origin.x + 7, view.origin.y + 100)).reverse());
    assert.equal(pairs?.get(views[0]), 599);
  });
});
