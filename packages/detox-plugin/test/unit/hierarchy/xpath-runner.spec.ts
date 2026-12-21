import assert from 'node:assert/strict';
import {after, describe, it} from 'node:test';

import {errors} from 'appium/driver.js';

import {Hierarchy, XPathRunner} from '../../../lib/hierarchy/index.js';

const hierarchy = Hierarchy.parse(
  '<?xml version="1.0" encoding="utf-8"?>\n<ViewHierarchy>\n <UIView alpha="1.0" class="UIView" height="5" width="5" x="0" y="0" />\n</ViewHierarchy>',
);

describe('XPathRunner', () => {
  const runners: XPathRunner[] = [];
  const runner = (limits: {timeoutMs: number; heapMb: number}) => {
    const created = new XPathRunner(limits);
    runners.push(created);
    return created;
  };
  after(() => runners.forEach((created) => created.close()));

  it('stops an expression that takes too long and goes on with the next one', async () => {
    const xpath = runner({timeoutMs: 500, heapMb: 256});
    await assert.rejects(
      xpath.select(hierarchy, "//*[replace('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!', '^(a+)+$', 'b') = 'q']"),
      /takes longer than 500 ms/,
    );
    assert.equal((await xpath.select(hierarchy, '//UIView')).length, 1);
  });

  it('stops an expression that needs too much memory without harm to the process', async () => {
    const xpath = runner({timeoutMs: 20_000, heapMb: 64});
    await assert.rejects(xpath.select(hierarchy, '//*[reverse(1 to 200000000)[1] = 0]'), errors.InvalidSelectorError);
    assert.equal((await xpath.select(hierarchy, '//UIView')).length, 1);
  });

  it('reports an expression that is too deeply nested to be read', async () => {
    const xpath = runner({timeoutMs: 20_000, heapMb: 256});
    const nested = `//*[${'false() or '.repeat(20000)}true()]`;
    await assert.rejects(xpath.select(hierarchy, nested), errors.InvalidSelectorError);
    assert.equal((await xpath.select(hierarchy, '//UIView')).length, 1);
  });

  it('runs expressions one after the other', async () => {
    const xpath = runner({timeoutMs: 20_000, heapMb: 256});
    const counts = await Promise.all(
      ['//UIView', '//*', '//UILabel'].map(async (e) => (await xpath.select(hierarchy, e)).length),
    );
    assert.deepEqual(counts, [1, 1, 0]);
  });

  it('refuses the expressions that wait when it is closed, and starts again afterwards', async () => {
    const xpath = runner({timeoutMs: 20_000, heapMb: 256});
    const pending = [xpath.select(hierarchy, '//UIView'), xpath.select(hierarchy, '//UIView')];
    xpath.close();
    for (const result of await Promise.allSettled(pending)) {
      assert.equal(result.status, 'rejected');
    }
    assert.equal((await xpath.select(hierarchy, '//UIView')).length, 1);
  });

  it('does not let a message grow with what the expression builds', async () => {
    const xpath = runner({timeoutMs: 20_000, heapMb: 256});
    const big = "string-join((1 to 3000000) ! 'xxxxxxxxxx')";
    const error = await xpath.select(hierarchy, `//*[xs:integer(${big}) = 1]`).catch((e) => e);
    assert.ok(error instanceof errors.InvalidSelectorError);
    assert.ok(error.message.length < 3000, `${error.message.length} characters`);
  });
});
