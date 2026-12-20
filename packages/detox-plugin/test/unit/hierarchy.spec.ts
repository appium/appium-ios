import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {errors} from 'appium/driver.js';

import {Hierarchy, pairViews, toXml} from '../../lib/hierarchy.js';

describe('toXml', () => {
  it('makes Swift generics valid in names and attribute values', () => {
    const xml = '<A><B<C<D>> class="B<C<D>>" label="a & b &amp; c" /></B<C<D>>></A>'.replace('</B<C<D>>', '</B<C<D>>');
    assert.equal(toXml(xml), '<A><B_C_D__ class="B&lt;C&lt;D&gt;&gt;" label="a &amp; b &amp; c" /></B_C_D__></A>');
  });

  it('keeps declarations and plain markup as they are', () => {
    const xml = '<?xml version="1.0" encoding="utf-8"?>\n<a x="1">\n <b/>\n</a>';
    assert.equal(toXml(xml), xml);
  });
});

describe('Hierarchy', () => {
  const xml = `<?xml version="1.0"?>
<ViewHierarchy>
 <UIWindow class="UIWindow" width="400" height="800">
  <UIView class="UIView" id="a" label="A" x="10" y="20" width="100" height="50">
   <UIButton class="UIButton" x="5" y="5" width="30" height="30" />
  </UIView>
 </UIWindow>
</ViewHierarchy>`;

  it('lists the views with the position of each in the coordinates of the root', () => {
    const {views} = Hierarchy.parse(xml);
    assert.deepEqual(
      views.map((view) => [view.className, view.id, view.label, view.origin.x, view.origin.y]),
      [
        ['UIWindow', '', '', 0, 0],
        ['UIView', 'a', 'A', 10, 20],
        ['UIButton', '', '', 15, 25],
      ],
    );
  });

  it('selects from a context view without returning it, and never the root', () => {
    const hierarchy = Hierarchy.parse(xml);
    assert.deepEqual(
      hierarchy.select('//*').map((view) => view.className),
      ['UIWindow', 'UIView', 'UIButton'],
    );
    const [view] = hierarchy.select('//UIView');
    assert.deepEqual(
      hierarchy.select('descendant-or-self::*', view).map((v) => v.className),
      ['UIButton'],
    );
  });

  it('fails on XML it cannot parse', () => {
    assert.throws(() => Hierarchy.parse('<a><b></a>'), errors.UnknownError);
    assert.throws(() => Hierarchy.parse(''), errors.UnknownError);
  });
});

describe('pairViews', () => {
  const [first, second] = Hierarchy.parse(
    '<r><v class="V" x="0" y="0" width="1" height="1"/><v class="V" x="0" y="50" width="1" height="1"/></r>',
  ).views;
  const at = (x: number, y: number) => ({x, y, width: 1, height: 1});

  it('pairs views that one shift puts onto Detox positions, whatever the order', () => {
    const pairs = pairViews([first, second], [at(0, 250), at(0, 200)]);
    assert.deepEqual([pairs?.get(first), pairs?.get(second)], [1, 0]);
  });

  it('gives up when no shift fits or several do', () => {
    assert.equal(pairViews([first, second], [at(0, 200), at(0, 400)]), undefined);
    assert.equal(pairViews([first, first], [at(0, 0), at(0, 0)]), undefined);
    assert.equal(pairViews([first], []), undefined);
  });
});
