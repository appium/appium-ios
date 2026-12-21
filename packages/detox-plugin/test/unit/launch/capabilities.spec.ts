import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  extractDetoxCaps,
  mergeProcessArguments,
  parseDetoxOptions,
  parseProcessArguments,
} from '../../../lib/launch/capabilities.js';

describe('parseDetoxOptions', () => {
  it('applies defaults for true', () => {
    assert.deepEqual(parseDetoxOptions(true), {connectTimeout: 30000, port: 0});
  });

  it('accepts every documented option', () => {
    const opts = parseDetoxOptions({
      connectTimeout: 5000,
      port: 8099,
      syncSettings: {maxTimerWait: 1500, blacklistURLs: ['.*foo'], disabled: false},
    });
    assert.equal(opts.port, 8099);
    assert.deepEqual(opts.syncSettings, {maxTimerWait: 1500, blacklistURLs: ['.*foo'], disabled: false});
  });

  it('does not let clients choose the framework to inject', () => {
    assert.throws(() => parseDetoxOptions({frameworkPath: '/tmp/evil.dylib'}), /Unknown.*frameworkPath/);
  });

  it('rejects unknown, mistyped and out-of-range values', () => {
    for (const bad of [
      false,
      'yes',
      1,
      [],
      {connectTimout: 1},
      {port: 70000},
      {connectTimeout: 0},
      {frameworkPath: '/x/Detox.framework'},
    ]) {
      assert.throws(() => parseDetoxOptions(bad), /InvalidArgument|invalid|must be|Unknown/i, JSON.stringify(bad));
    }
    assert.throws(() => parseDetoxOptions({syncSettings: {maxTimerWait: -1}}), /syncSettings/);
    assert.throws(() => parseDetoxOptions({syncSettings: {nope: 1}}), /Unknown/);
    assert.throws(() => parseDetoxOptions({syncSettings: {blacklistURLs: [1]}}), /blacklistURLs/);
  });
});

describe('extractDetoxCaps', () => {
  it('returns no options and untouched caps when the capability is absent', () => {
    const w3c = {alwaysMatch: {platformName: 'iOS', 'appium:udid': 'U1'}};
    const res = extractDetoxCaps(w3c);
    assert.equal(res.options, undefined);
    assert.deepEqual(res.udids, ['U1']);
    assert.deepEqual(res.caps, w3c);
  });

  it('finds and strips the capability in alwaysMatch', () => {
    const w3c = {alwaysMatch: {platformName: 'iOS', 'appium:detox': true}};
    const res = extractDetoxCaps(w3c);
    assert.deepEqual(res.options, {connectTimeout: 30000, port: 0});
    assert.equal(res.source, 'alwaysMatch');
    assert.equal('appium:detox' in res.caps.alwaysMatch!, false);
    assert.ok('appium:detox' in w3c.alwaysMatch, 'input is not mutated');
  });

  it('finds the capability inside appium:options', () => {
    const res = extractDetoxCaps({alwaysMatch: {'appium:options': {detox: {port: 9000}, udid: 'U2'}}});
    assert.equal(res.options?.port, 9000);
    assert.deepEqual(res.udids, ['U2']);
    assert.equal(res.caps.alwaysMatch?.['appium:udid'], 'U2');
    assert.equal('appium:options' in res.caps.alwaysMatch!, false);
  });

  it('finds the capability in the only firstMatch entry and reports its index', () => {
    const res = extractDetoxCaps({alwaysMatch: {}, firstMatch: [{'appium:detox': {port: 1}}]});
    assert.equal(res.source, 0);
    assert.equal(res.options?.port, 1);
    assert.equal('appium:detox' in res.caps.firstMatch![0], false);
  });

  it('reports the udid of every capability set', () => {
    const res = extractDetoxCaps({
      alwaysMatch: {'appium:detox': true},
      firstMatch: [{'appium:udid': 'SIM'}, {'appium:udid': 'REAL'}],
    });
    assert.deepEqual(res.udids, ['SIM', 'REAL']);
  });

  it('refuses the capability in one of several firstMatch entries', () => {
    assert.throws(
      () => extractDetoxCaps({alwaysMatch: {}, firstMatch: [{}, {'appium:detox': true}]}),
      /must be in alwaysMatch/,
    );
  });

  it('validates the value', () => {
    assert.throws(() => extractDetoxCaps({alwaysMatch: {'appium:detox': {bogus: 1}}}), /Unknown/);
  });
});

describe('mergeProcessArguments', () => {
  const extra = {args: ['-detoxServer', 'ws://x'], env: {DYLD_INSERT_LIBRARIES: '/fw'}};

  it('creates processArguments when missing', () => {
    const res = mergeProcessArguments({alwaysMatch: {}}, 'alwaysMatch', extra);
    assert.deepEqual(res.alwaysMatch?.['appium:processArguments'], extra);
  });

  it('keeps and extends the existing arguments and env', () => {
    const base = {alwaysMatch: {'appium:processArguments': {args: ['-a'], env: {A: '1'}}}};
    const res = mergeProcessArguments(base, 'alwaysMatch', extra);
    assert.deepEqual(res.alwaysMatch?.['appium:processArguments'], {
      args: ['-a', '-detoxServer', 'ws://x'],
      env: {A: '1', DYLD_INSERT_LIBRARIES: '/fw'},
    });
    assert.deepEqual(base.alwaysMatch['appium:processArguments'], {args: ['-a'], env: {A: '1'}});
  });

  it('adds default arguments only when the caller did not pass the flag', () => {
    const defaultArgs = {'-detoxDisableHierarchyDump': 'YES'};
    const argsOf = (caps: any) => caps.alwaysMatch['appium:processArguments'].args;
    const added = mergeProcessArguments({alwaysMatch: {}}, 'alwaysMatch', {args: ['-x'], defaultArgs});
    assert.deepEqual(argsOf(added), ['-x', '-detoxDisableHierarchyDump', 'YES']);
    const base = {alwaysMatch: {'appium:processArguments': {args: ['-detoxDisableHierarchyDump', 'NO']}}};
    const kept = mergeProcessArguments(base, 'alwaysMatch', {args: ['-x'], defaultArgs});
    assert.deepEqual(argsOf(kept), ['-detoxDisableHierarchyDump', 'NO', '-x']);
  });

  it('writes into the firstMatch entry that requested Detox', () => {
    const res = mergeProcessArguments({alwaysMatch: {}, firstMatch: [{}, {}]}, 1, extra);
    assert.deepEqual(res.firstMatch?.[1]['appium:processArguments'], extra);
    assert.equal('appium:processArguments' in res.firstMatch![0], false);
  });

  it('refuses a firstMatch request when alwaysMatch already has processArguments', () => {
    assert.throws(
      () => mergeProcessArguments({alwaysMatch: {'appium:processArguments': {}}, firstMatch: [{}]}, 0, extra),
      /alwaysMatch/,
    );
  });

  it('parses a JSON-string processArguments', () => {
    const base = {alwaysMatch: {'appium:processArguments': '{"args":["-a"],"env":{"A":"1"}}'}};
    const res = mergeProcessArguments(base, 'alwaysMatch', extra);
    assert.deepEqual(res.alwaysMatch?.['appium:processArguments'], {
      args: ['-a', '-detoxServer', 'ws://x'],
      env: {A: '1', DYLD_INSERT_LIBRARIES: '/fw'},
    });
  });

  it('merges into every firstMatch candidate when alwaysMatch requests Detox and a candidate has its own arguments', () => {
    const base = {alwaysMatch: {}, firstMatch: [{'appium:processArguments': {args: ['-a']}}, {}]};
    const res = mergeProcessArguments(base, 'alwaysMatch', extra);
    assert.equal('appium:processArguments' in (res.alwaysMatch ?? {}), false);
    const [first, second] = res.firstMatch ?? [];
    assert.deepEqual((first['appium:processArguments'] as any).args, ['-a', '-detoxServer', 'ws://x']);
    assert.deepEqual(second['appium:processArguments'], extra);
  });
});

describe('parseProcessArguments', () => {
  it('accepts undefined, objects and JSON object strings', () => {
    assert.deepEqual(parseProcessArguments(undefined), {});
    assert.deepEqual(parseProcessArguments({args: ['-a']}), {args: ['-a']});
    assert.deepEqual(parseProcessArguments('{"env":{"A":"1"}}'), {env: {A: '1'}});
  });

  it('rejects malformed values', () => {
    assert.throws(() => parseProcessArguments('{nope'), /not valid JSON/);
    assert.throws(() => parseProcessArguments('[]'), /must be an object/);
    assert.throws(() => parseProcessArguments(5), /must be an object/);
    assert.throws(() => parseProcessArguments({args: 'x'}), /array of strings/);
    assert.throws(() => parseProcessArguments({env: []}), /env/);
  });
});
