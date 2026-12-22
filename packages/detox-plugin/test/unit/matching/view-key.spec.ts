import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {Hierarchy, type Frame, type ViewKey} from '../../../lib/hierarchy/index.js';
import {pairViews} from '../../../lib/matching/pairing.js';
import {keyOf, sameKey} from '../../../lib/matching/view-key.js';

const detox = (...tags: string[]) =>
  `<?xml version="1.0" encoding="utf-8"?>\n<ViewHierarchy>\n${tags.join('\n')}\n</ViewHierarchy>`;
const frame = (x: number, y: number, width = 1, height = 1): Frame => ({x, y, width, height});
const key = (className: string, id = '', label = '', at = frame(0, 0)): ViewKey => ({
  className,
  id,
  label,
  frame: at,
});

describe('sameKey', () => {
  it('tells the views of a Swift app from Detox despite the module', () => {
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
  });

  it('cuts the position of Detox to whole numbers as the XML has it', () => {
    assert.deepEqual(
      keyOf({className: 'A', elementFrame: {x: 1.33, y: 2.9, width: 5, height: 5}})?.frame,
      frame(1, 2, 5, 5),
    );
    assert.ok(
      sameKey(
        key('A', '', '', frame(0, 0)),
        keyOf({className: 'A', elementFrame: {x: 1.33, y: 0, width: 1, height: 1}}) as ViewKey,
      ),
    );
  });

  it('cannot compare a mangled Swift class name, so it takes it for any class', () => {
    assert.ok(sameKey(key('Gen<Int>'), key('_TtGC5MyApp3GenSi_')));
    assert.ok(sameKey(key('_TtC5MyApp6Nested'), key('Nested')));
    // 8 bytes: Swift counts UTF-8 bytes, not UTF-16 units
    assert.ok(sameKey(key('Überlay'), key('_TtC5MyApp8Überlay')));
    assert.ok(!sameKey(key('Gen<Int>', 'a'), key('_TtGC5MyApp3GenSi_', 'b')));
    assert.ok(!sameKey(key('UIImageView'), key('_TtC5MyApp7Overlay')));
    assert.ok(sameKey(key('UIImageView'), key('_TtC5MyApp7Overlay'), true));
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

  it('does not trust a shift for views in scroll views of their own', () => {
    const scrolls = (inner: string) =>
      Hierarchy.parse(
        detox(
          ' <UIScrollView alpha="1.0" class="UIScrollView" height="160" width="300" x="10" y="340">',
          `  ${inner.replace('@Y', '90')}`,
          ' </UIScrollView>',
          ' <UIScrollView alpha="1.0" class="UIScrollView" height="160" width="300" x="10" y="380">',
          `  ${inner.replace('@Y', '90')}`,
          ' </UIScrollView>',
        ),
      ).views.filter((view) => view.className === 'P');
    const panels = scrolls('<P alpha="1.0" class="P" height="60" width="200" x="0" y="@Y" />');
    // One shift of -40 fits, but the scroll views are scrolled on their own; no shift is a position as it is
    assert.equal(pairViews(panels, [frame(10, 430, 200, 60), frame(10, 390, 200, 60)]), undefined);
    assert.deepEqual(
      [...(pairViews(panels, [frame(10, 430, 200, 60), frame(10, 470, 200, 60)])?.values() ?? [])],
      [0, 1],
    );
  });

  it('takes a shift within the rounding of a deep tree for no shift', () => {
    const scrolls = Hierarchy.parse(
      detox(
        ' <UIScrollView alpha="1.0" class="UIScrollView" height="160" width="300" x="10" y="340">',
        '  <P alpha="1.0" class="P" height="60" width="200" x="0" y="90" />',
        ' </UIScrollView>',
        ' <UIScrollView alpha="1.0" class="UIScrollView" height="160" width="300" x="10" y="380">',
        '  <P alpha="1.0" class="P" height="60" width="200" x="0" y="90" />',
        ' </UIScrollView>',
      ),
    ).views.filter((view) => view.className === 'P');
    // The frames are 5 off from the XML, which is the error of the offsets cut on the way, not a scroll
    const pairs = pairViews(scrolls, [frame(10, 435, 200, 60), frame(10, 475, 200, 60)]);
    assert.deepEqual([...(pairs?.values() ?? [])], [0, 1]);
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
