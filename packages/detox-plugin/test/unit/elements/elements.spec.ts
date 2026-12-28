import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  actionInvocation,
  countMatches,
  ElementRegistry,
  expectationInvocation,
  locatorToPredicate,
  matchesInvocation,
} from '../../../lib/elements/index.js';

describe('locatorToPredicate', () => {
  it('maps the supported strategies', () => {
    assert.deepEqual(locatorToPredicate('id', 'a'), {type: 'id', value: 'a', isRegex: false});
    assert.deepEqual(locatorToPredicate('accessibility id', 'a'), {type: 'id', value: 'a', isRegex: false});
    assert.deepEqual(locatorToPredicate('name', 'Save'), {type: 'label', value: 'Save', isRegex: false});
    assert.deepEqual(locatorToPredicate('class name', 'UIButton'), {type: 'type', value: 'UIButton'});
  });

  it('rejects the others, naming what is supported', () => {
    assert.throws(
      () => locatorToPredicate('css selector', 'a'),
      /'css selector' is not supported.*accessibility id.*xpath/,
    );
  });
});

describe('ElementRegistry', () => {
  it('issues one id per matcher and index, resolving until cleared', () => {
    const registry = new ElementRegistry();
    const ref = {predicate: {type: 'id', value: 'a'}, index: 0};
    const a = registry.add(ref);
    assert.equal(registry.add({predicate: {type: 'id', value: 'a'}, index: 0}), a);
    assert.notEqual(registry.add({...ref, index: 1}), a);
    assert.notEqual(registry.add({predicate: {type: 'id', value: 'b'}, index: 0}), a);
    assert.equal(registry.get(a), ref);
    assert.equal(registry.get('unknown'), undefined);
    registry.clear();
    assert.equal(registry.get(a), undefined);
  });

  const byId = (value: string, index = 0) => ({predicate: {type: 'id', value}, index});

  it('forgets the least recently used element once the limit is reached', () => {
    const registry = new ElementRegistry({maxElements: 2});
    const a = registry.add(byId('a'));
    const b = registry.add(byId('b'));
    registry.require(a); // b is now the least recently used
    registry.add(byId('c'));
    assert.ok(registry.get(a));
    assert.throws(() => registry.require(b), /was not found/);
  });

  it('gives a forgotten element a fresh id and keeps no trace of the old one', () => {
    const registry = new ElementRegistry({maxElements: 1});
    const a = registry.add(byId('a'));
    registry.add(byId('b'));
    const again = registry.add(byId('a'));
    assert.notEqual(again, a);
    assert.deepEqual(registry.get(again), byId('a'));
    assert.equal((registry as unknown as {ids: Map<string, string>}).ids.size, 1);
  });

  it('holds matchers in bounded size, not only in number', () => {
    const registry = new ElementRegistry({maxChars: 300, maxMatcherChars: 200});
    const first = registry.add(byId('x'.repeat(100)));
    registry.add(byId('y'.repeat(100)));
    registry.add(byId('z'.repeat(100)));
    assert.equal(registry.get(first), undefined);
    assert.ok((registry as unknown as {entries: {calculatedSize: number}}).entries.calculatedSize <= 300);
  });

  it('keeps the ids of one response together, without a warning', () => {
    const warnings: string[] = [];
    const registry = new ElementRegistry({maxElements: 3, warn: (message) => warnings.push(message)});
    const ids = registry.addAll([0, 1, 2].map((index) => byId('a', index)));
    assert.deepEqual(
      ids.map((id) => registry.get(id)?.index),
      [0, 1, 2],
    );
    assert.deepEqual(warnings, []);
  });

  it('returns only the first elements of a response that is too large, all of them usable', () => {
    const warnings: string[] = [];
    const registry = new ElementRegistry({maxElements: 3, warn: (message) => warnings.push(message)});
    const ids = registry.addAll([0, 1, 2, 3].map((index) => byId('a', index)));
    assert.deepEqual(
      ids.map((id) => registry.get(id)?.index),
      [0, 1, 2],
    );
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /more than the 3 elements.*first 3 are returned/);
  });

  it('returns only the first elements whose matchers fit together', () => {
    const warnings: string[] = [];
    const registry = new ElementRegistry({maxChars: 300, warn: (message) => warnings.push(message)});
    const ids = registry.addAll([0, 1, 2].map((index) => byId('x'.repeat(80), index)));
    assert.ok(ids.length > 0 && ids.length < 3);
    assert.ok(ids.every((id) => registry.get(id)));
    assert.equal(warnings.length, 1);
  });

  it('refuses a matcher that is too large to remember, instead of issuing an id that does not resolve', () => {
    const registry = new ElementRegistry({maxMatcherChars: 100});
    assert.throws(() => registry.add(byId('x'.repeat(200))), /too large/);
  });

  it('refuses a matcher larger than all the remembered matchers may be together', () => {
    const registry = new ElementRegistry({maxChars: 100});
    assert.throws(() => registry.add(byId('x'.repeat(200))), /too large/);
  });
});

describe('invocations', () => {
  const ref = {predicate: {type: 'id', value: 'a'}, index: 2};

  it('builds actions, with params only when given', () => {
    assert.deepEqual(actionInvocation(ref, 'tap'), {
      type: 'action',
      action: 'tap',
      predicate: ref.predicate,
      atIndex: 2,
    });
    assert.deepEqual(actionInvocation(ref, 'typeText', 'hi').params, ['hi']);
  });

  it('builds expectations and match queries', () => {
    assert.deepEqual(expectationInvocation(ref, 'toBeVisible'), {
      type: 'expectation',
      predicate: ref.predicate,
      atIndex: 2,
      expectation: 'toBeVisible',
    });
    assert.deepEqual(matchesInvocation(ref.predicate), {
      type: 'action',
      action: 'getAttributes',
      predicate: ref.predicate,
    });
  });

  it('counts matches in both answer shapes', () => {
    assert.equal(countMatches({identifier: 'a'}), 1);
    assert.equal(countMatches({elements: [{}, {}, {}]}), 3);
  });
});
