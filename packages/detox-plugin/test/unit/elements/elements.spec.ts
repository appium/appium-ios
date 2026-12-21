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
