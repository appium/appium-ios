import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {convertPlistToJson, getXcrunBinary, normalizeVersion} from '../../lib/helpers.js';

describe('helpers', function () {
  describe('normalizeVersion', function () {
    for (const [input, expected] of [
      ['17.5', '17.5'],
      ['17.5.1', '17.5'],
      ['17', '17.0'],
      ['iOS 18.2', '18.2'],
    ]) {
      it(`should turn '${input}' into '${expected}'`, function () {
        assert.strictEqual(normalizeVersion(input), expected);
      });
    }
    it('should throw if the version cannot be parsed', function () {
      assert.throws(() => normalizeVersion('baz'), /Unable to parse version 'baz'/);
    });
  });

  describe('getXcrunBinary', function () {
    it('should prefer XCRUN_BINARY and default to xcrun', function () {
      const saved = process.env.XCRUN_BINARY;
      try {
        delete process.env.XCRUN_BINARY;
        assert.strictEqual(getXcrunBinary(), 'xcrun');
        process.env.XCRUN_BINARY = '/custom/xcrun';
        assert.strictEqual(getXcrunBinary(), '/custom/xcrun');
      } finally {
        if (saved === undefined) {
          delete process.env.XCRUN_BINARY;
        } else {
          process.env.XCRUN_BINARY = saved;
        }
      }
    });
  });

  describe('convertPlistToJson', function () {
    it('should convert an XML plist', async function () {
      const plist =
        '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>a</key><string>b</string></dict></plist>';
      assert.deepStrictEqual(await convertPlistToJson(plist), {a: 'b'});
    });
    it('should convert an old-style plist', async function () {
      assert.deepStrictEqual(await convertPlistToJson('{ a = b; c = (1, 2); }'), {a: 'b', c: ['1', '2']});
    });
    it('should throw for an invalid plist', async function () {
      await assert.rejects(convertPlistToJson('<not a plist'), /Failed to convert plist to JSON/);
    });
  });
});
