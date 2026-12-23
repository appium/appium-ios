import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {PlistUID, createBinaryPlist, parseBinaryPlist} from '../../../src/lib/plist/index.js';
import {
  describeNSError,
  extractCapabilityStrings,
  extractNSDictionary,
  extractNSKeyedArchiverObjects,
} from '../../../src/services/ios/dvt/utils.js';

describe('DVT utils', () => {
  describe('describeNSError', () => {
    it('should return the localized description', () => {
      const error = {NSCode: 1, NSDomain: 'TestDomain', NSUserInfo: {NSLocalizedDescription: 'Not allowed'}};

      assert.strictEqual(describeNSError(error), 'Not allowed');
    });

    for (const [description, userInfo] of [
      ['no user info', null],
      ['an empty description', {NSLocalizedDescription: ''}],
      ['a blank description', {NSLocalizedDescription: ' \t'}],
      ['a description that is not a string', {NSLocalizedDescription: {key: 'value'}}],
    ] as const) {
      it(`should return the domain and the code if it has ${description}`, () => {
        assert.match(describeNSError({NSCode: 42, NSDomain: 'TestDomain', NSUserInfo: userInfo}), /TestDomain.*42/);
      });
    }

    for (const [description, error] of [
      ['no domain', {NSCode: 42}],
      ['no code', {NSDomain: 'TestDomain'}],
      ['a null code', {NSCode: null, NSDomain: 'TestDomain'}],
    ] as const) {
      it(`should print the user info if it has ${description}`, () => {
        assert.match(describeNSError({...error, NSUserInfo: {reason: 'Busy'}}), /Busy/);
      });
    }

    it('should include the details of an underlying error', () => {
      const underlying = {NSCode: 2, NSDomain: 'RootDomain', NSUserInfo: {NSLocalizedDescription: 'The root cause'}};
      const error = {NSCode: 1, NSDomain: 'TestDomain', NSUserInfo: {NSUnderlyingError: underlying}};

      assert.match(describeNSError(error), /TestDomain.*The root cause/);
    });

    it('should leave out other user info, which can repeat shared objects', () => {
      let shared: Record<string, unknown> = {last: true};
      for (let level = 0; level < 5; level++) {
        shared = Object.fromEntries(Array.from({length: 8}, (_, key) => [`key${key}`, shared]));
      }

      assert.strictEqual(
        describeNSError({NSCode: 1, NSDomain: 'TestDomain', NSUserInfo: shared}),
        'TestDomain error 1',
      );
      // Without a domain and code the user info is printed, but not what is nested in it
      assert.doesNotMatch(describeNSError({NSUserInfo: {shared}}), /key0/);
    });

    it('should stop at a limit if the underlying errors form a cycle', () => {
      const userInfo: Record<string, unknown> = {};
      const error = {NSCode: 1, NSDomain: 'TestDomain', NSUserInfo: userInfo};
      userInfo.NSUnderlyingError = error;

      assert.strictEqual(describeNSError(error).match(/TestDomain/g)?.length, 5);
    });
  });

  describe('extractNSDictionary', () => {
    it('should resolve UID keys and values from a binary plist archive', () => {
      const archive = parseBinaryPlist(
        createBinaryPlist({
          $version: 100000,
          $archiver: 'NSKeyedArchiver',
          $top: {root: new PlistUID(1)},
          $objects: [
            '$null',
            {'NS.keys': [new PlistUID(2)], 'NS.objects': [new PlistUID(3)], $class: new PlistUID(4)},
            'com.apple.instruments.server.services.deviceinfo',
            1,
            {$classname: 'NSDictionary', $classes: ['NSDictionary', 'NSObject']},
          ],
        }),
      );
      const objects = extractNSKeyedArchiverObjects(archive) as any[];

      assert.deepStrictEqual(extractNSDictionary(objects[1], objects), {
        'com.apple.instruments.server.services.deviceinfo': 1,
      });
    });
  });
});

describe('DVT utils dictionary keys', () => {
  it('should store a __proto__ key from an NSDictionary as an own property', () => {
    const archive = parseBinaryPlist(
      createBinaryPlist({
        $version: 100000,
        $archiver: 'NSKeyedArchiver',
        $top: {root: new PlistUID(1)},
        $objects: [
          '$null',
          {'NS.keys': [new PlistUID(2)], 'NS.objects': [new PlistUID(3)], $class: new PlistUID(4)},
          '__proto__',
          {x: true},
          {$classname: 'NSDictionary', $classes: ['NSDictionary', 'NSObject']},
        ],
      }),
    );
    const objects = extractNSKeyedArchiverObjects(archive) as any[];
    const dict = extractNSDictionary(objects[1], objects);
    assert.strictEqual(Object.getPrototypeOf(dict), Object.prototype);
    assert.deepStrictEqual(Object.keys(dict), ['__proto__']);
    assert.deepStrictEqual(Object.getOwnPropertyDescriptor(dict, '__proto__')?.value, {x: true});
    assert.strictEqual((dict as Record<string, unknown>).x, undefined);
  });

  it('should keep a __proto__ capability string as an own key', () => {
    const capabilities = extractCapabilityStrings(['$null', '__proto__', 'com.apple.example']);
    assert.strictEqual(Object.getPrototypeOf(capabilities), Object.prototype);
    assert.deepStrictEqual(Object.keys(capabilities), ['__proto__', 'com.apple.example']);
  });
});
