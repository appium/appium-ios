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
      ['a description that is not a string', {NSLocalizedDescription: {key: 'value'}}],
    ] as const) {
      it(`should return the whole error if it has ${description}`, () => {
        assert.match(describeNSError({NSCode: 42, NSDomain: 'TestDomain', NSUserInfo: userInfo}), /42.*TestDomain/s);
      });
    }

    it('should include the details of an underlying error', () => {
      const underlying = {NSCode: 2, NSDomain: 'RootDomain', NSUserInfo: {NSLocalizedDescription: 'The root cause'}};
      const error = {NSCode: 1, NSDomain: 'TestDomain', NSUserInfo: {NSUnderlyingError: underlying}};

      assert.match(describeNSError(error), /The root cause/);
    });

    it('should not expand shared references without a limit', () => {
      // Each level refers to the next one twice, so printing all of them would repeat the last one 1024 times
      let userInfo: Record<string, unknown> = {last: true};
      for (let level = 0; level < 10; level++) {
        userInfo = {first: userInfo, second: userInfo};
      }

      const description = describeNSError({NSCode: 1, NSDomain: 'TestDomain', NSUserInfo: userInfo});

      assert.match(description, /TestDomain/);
      assert.doesNotMatch(description, /last/);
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
