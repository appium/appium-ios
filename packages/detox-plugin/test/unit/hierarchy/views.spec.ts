import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {Hierarchy, ancestorsOf, isScrollView} from '../../../lib/hierarchy/index.js';

describe('ancestorsOf', () => {
  it('lists the containers of a view, the nearest first', () => {
    const {views} = Hierarchy.parse(
      '<?xml version="1.0" encoding="utf-8"?>\n<ViewHierarchy>\n' +
        ' <A alpha="1.0" class="A" height="1" width="1" x="0" y="0">\n' +
        '  <B alpha="1.0" class="B" height="1" width="1" x="0" y="0">\n' +
        '   <C alpha="1.0" class="C" height="1" width="1" x="0" y="0" />\n' +
        '  </B>\n' +
        ' </A>\n</ViewHierarchy>',
    );
    assert.deepEqual(
      [...ancestorsOf(views[2])].map((view) => view.className),
      ['B', 'A'],
    );
    assert.deepEqual([...ancestorsOf(views[0])], []);
  });
});

describe('isScrollView', () => {
  it('knows scrollers by the end of the class name', () => {
    for (const name of ['UIScrollView', 'UITableView', 'MyApp.FeedCollectionView']) {
      assert.equal(isScrollView(name), true, name);
    }
  });

  it('does not know a scroller of another name', () => {
    for (const name of ['UITextView', 'MyApp.FeedList', 'UICollectionViewCell', 'UIView']) {
      assert.equal(isScrollView(name), false, name);
    }
  });
});
