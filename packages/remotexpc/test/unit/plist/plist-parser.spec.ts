import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {createBinaryPlist} from '../../../src/lib/plist/binary-plist-creator.js';
import {parseBinaryPlist} from '../../../src/lib/plist/binary-plist-parser.js';
import {createPlist as createXmlPlist} from '../../../src/lib/plist/plist-creator.js';
import {parsePlist as parseXmlPlist} from '../../../src/lib/plist/plist-parser.js';
import {
  findFirstReplacementCharacter,
  fixMultipleXmlDeclarations,
  hasUnicodeReplacementCharacter,
  isValidXml,
  trimBeforeXmlDeclaration,
} from '../../../src/lib/plist/utils.js';
import type {PlistArray, PlistDictionary} from '../../../src/lib/types.js';

describe('Plist Parser', function () {
  describe('XML Cleaning Logic', function () {
    it('should detect Unicode replacement characters', function () {
      const validXml =
        '<?xml version="1.0" encoding="UTF-8"?><plist><dict><key>test</key><string>value</string></dict></plist>';
      const invalidXml =
        '<?xml version="1.0" encoding="UTF-8"?><plist><dict><key>test</key><string>val�ue</string></dict></plist>';

      assert.strictEqual(hasUnicodeReplacementCharacter(validXml), false);
      assert.strictEqual(hasUnicodeReplacementCharacter(invalidXml), true);
    });

    it('should find the position of the first replacement character', function () {
      const xml =
        '<?xml version="1.0" encoding="UTF-8"?><plist><dict><key>test</key><string>val�ue</string></dict></plist>';
      const position = findFirstReplacementCharacter(xml);

      assert.strictEqual(position, xml.indexOf('�'));
      assert.ok(position > 0);
    });

    it('should handle the case where there is no tag before the replacement character', function () {
      const xml =
        '�<?xml version="1.0" encoding="UTF-8"?><plist><dict><key>test</key><string>value</string></dict></plist>';

      const result = parseXmlPlist(xml);

      assert.strictEqual(result.test, 'value');
    });

    it('should handle the case where there is no tag after the replacement character', function () {
      const xml =
        '<?xml version="1.0" encoding="UTF-8"?><plist><dict><key>test</key><string>value</string></dict></plist>�';

      const result = parseXmlPlist(xml);

      assert.strictEqual(result.test, 'value');
    });
  });

  describe('XML Preprocessing Functions', function () {
    it('should trim content before XML declaration', function () {
      const xml = 'garbage data<?xml version="1.0" encoding="UTF-8"?><plist></plist>';
      const trimmed = trimBeforeXmlDeclaration(xml);

      assert.strictEqual(trimmed, '<?xml version="1.0" encoding="UTF-8"?><plist></plist>');
    });

    it('should fix multiple XML declarations', function () {
      const xml = '<?xml version="1.0" encoding="UTF-8"?><some-tag><?xml version="1.1"?><plist></plist>';
      const fixed = fixMultipleXmlDeclarations(xml);

      assert.ok(fixed.includes('<?xml version="1.0" encoding="UTF-8"?>'));
      assert.ok(fixed.includes('<some-tag>'));
      assert.ok(fixed.includes('<plist></plist>'));
      assert.ok(!fixed.includes('<?xml version="1.1"?>'));
    });

    it('should validate XML content', function () {
      assert.strictEqual(isValidXml('<?xml version="1.0"?><plist></plist>'), true);
      assert.strictEqual(isValidXml(''), false);
      assert.strictEqual(isValidXml('  '), false);
      assert.strictEqual(isValidXml('not xml'), false);
    });
  });

  describe('Error Handling', function () {
    it('should handle completely invalid XML', function () {
      try {
        parseXmlPlist('not xml at all');
        assert.fail('Should have thrown an error for invalid XML');
      } catch (error) {
        assert.ok(error !== null && error !== undefined);
      }
    });

    it('should handle XML without a plist element', function () {
      try {
        parseXmlPlist('<?xml version="1.0"?><not-a-plist></not-a-plist>');
        assert.fail('Should have thrown an error for missing plist element');
      } catch (error) {
        assert.ok(error !== null && error !== undefined);
      }
    });

    it('should handle XML with malformed tags', function () {
      try {
        parseXmlPlist('<?xml version="1.0"?><plist><dict><key>test</key><string>value</string></dict>');
        assert.fail('Should have thrown an error for malformed tags');
      } catch (error) {
        assert.ok(error !== null && error !== undefined);
      }
    });
  });

  describe('Complex XML Structures', function () {
    it('should parse nested dictionaries correctly', function () {
      const xml = `
        <?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0">
        <dict>
          <key>level1</key>
          <dict>
            <key>level2</key>
            <dict>
              <key>level3</key>
              <string>deep value</string>
            </dict>
          </dict>
        </dict>
        </plist>
      `;

      const result = parseXmlPlist(xml);
      assert.ok('level1' in result);

      // Type assertions for nested properties
      const level1 = result.level1 as PlistDictionary;
      assert.ok('level2' in level1);

      const level2 = level1.level2 as PlistDictionary;
      assert.strictEqual(level2.level3, 'deep value');

      // Nested keys must not leak into ancestor dicts
      assert.deepStrictEqual(Object.keys(result), ['level1']);
      assert.deepStrictEqual(Object.keys(level1), ['level2']);
      assert.deepStrictEqual(Object.keys(level2), ['level3']);
    });

    it('should not let a nested key overwrite an outer key with the same name', function () {
      const xml = `
        <?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0">
        <dict>
          <key>Result</key>
          <string>ok</string>
          <key>Nested</key>
          <dict>
            <key>Result</key>
            <integer>1</integer>
            <key>Inner</key>
            <string>x</string>
          </dict>
          <key>Name</key>
          <string>dev</string>
        </dict>
        </plist>
      `;

      const result = parseXmlPlist(xml);
      assert.strictEqual(result.Result, 'ok');
      assert.strictEqual(result.Name, 'dev');
      assert.ok(!('Inner' in result));

      const nested = result.Nested as PlistDictionary;
      assert.strictEqual(nested.Result, 1);
      assert.strictEqual(nested.Inner, 'x');
    });

    it('should not leak keys from dicts nested inside arrays', function () {
      const xml = `
        <?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0">
        <dict>
          <key>Status</key>
          <string>Complete</string>
          <key>Items</key>
          <array>
            <dict>
              <key>Status</key>
              <string>Pending</string>
              <key>Id</key>
              <integer>7</integer>
            </dict>
          </array>
        </dict>
        </plist>
      `;

      const result = parseXmlPlist(xml);
      assert.strictEqual(result.Status, 'Complete');
      assert.deepStrictEqual(Object.keys(result), ['Status', 'Items']);

      const items = result.Items as PlistArray;
      const item = items[0] as PlistDictionary;
      assert.strictEqual(item.Status, 'Pending');
      assert.strictEqual(item.Id, 7);
    });

    it('should parse mixed arrays and dictionaries', function () {
      const xml = `
        <?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0">
        <dict>
          <key>mixedArray</key>
          <array>
            <string>text</string>
            <integer>123</integer>
            <dict>
              <key>nestedKey</key>
              <string>nestedValue</string>
            </dict>
          </array>
        </dict>
        </plist>
      `;

      const result = parseXmlPlist(xml);
      assert.ok(Array.isArray(result.mixedArray));

      // Type assertion for array
      const mixedArray = result.mixedArray as PlistArray;
      assert.strictEqual(mixedArray.length, 3);
      assert.strictEqual(mixedArray[0], 'text');
      assert.strictEqual(mixedArray[1], 123);

      // Type assertion for nested object in array
      const nestedObj = mixedArray[2] as PlistDictionary;
      assert.strictEqual(nestedObj.nestedKey, 'nestedValue');
    });

    it('should handle XML with comments', function () {
      const xml = `
        <?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0">
        <dict>
          <!-- This is a comment -->
          <key>commentedKey</key>
          <string>value</string>
        </dict>
        </plist>
      `;

      const result = parseXmlPlist(xml);
      assert.strictEqual(result.commentedKey, 'value');
    });

    it('should handle XML with CDATA sections', function () {
      const xml = `
        <?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0">
        <dict>
          <key>cdataKey</key>
          <string><![CDATA[<html>This is HTML content</html>]]></string>
        </dict>
        </plist>
      `;

      const result = parseXmlPlist(xml);
      assert.strictEqual(result.cdataKey, '<html>This is HTML content</html>');
    });
  });

  describe('Special Data Types', function () {
    it('should parse date values correctly', function () {
      const xml = `
        <?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0">
        <dict>
          <key>dateKey</key>
          <date>2023-05-21T12:34:56Z</date>
        </dict>
        </plist>
      `;

      const result = parseXmlPlist(xml);
      assert.ok('dateKey' in result);

      // Type assertion for date
      const dateValue = result.dateKey as Date;
      assert.ok(dateValue instanceof Date);
      assert.strictEqual(dateValue.toISOString(), '2023-05-21T12:34:56.000Z');
    });

    it('should parse data values correctly', function () {
      const xml = `
        <?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0">
        <dict>
          <key>dataKey</key>
          <data>SGVsbG8gV29ybGQ=</data>
        </dict>
        </plist>
      `;

      const result = parseXmlPlist(xml);
      assert.ok('dataKey' in result);

      // Type assertion for buffer
      const dataValue = result.dataKey as Buffer;
      assert.strictEqual(Buffer.isBuffer(dataValue), true);
      assert.strictEqual(dataValue.toString(), 'Hello World');
    });

    it('should handle empty elements correctly', function () {
      const xml = `
        <?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0">
        <dict>
          <key>emptyString</key>
          <string></string>
          <key>emptyArray</key>
          <array></array>
          <key>emptyDict</key>
          <dict></dict>
        </dict>
        </plist>
      `;

      const result = parseXmlPlist(xml);
      assert.strictEqual(result.emptyString, '');
      assert.ok(Array.isArray(result.emptyArray));
      assert.strictEqual(result.emptyArray.length, 0);
      assert.ok(typeof result.emptyDict === 'object' && result.emptyDict !== null && !Array.isArray(result.emptyDict));

      // Type assertion for empty dictionary
      const emptyDict = result.emptyDict as PlistDictionary;
      assert.strictEqual(Object.keys(emptyDict).length, 0);
    });
  });

  describe('Integers', function () {
    function parseInteger(text: string): PlistDictionary[string] {
      return parseXmlPlist(`<plist version="1.0"><dict><key>value</key><integer>${text}</integer></dict></plist>`)
        .value;
    }

    it('should parse integers a number holds exactly as numbers', function () {
      for (const [text, value] of [
        ['0', 0],
        ['42', 42],
        ['-42', -42],
        ['+5', 5],
        [' 7 ', 7],
        ['9007199254740991', Number.MAX_SAFE_INTEGER],
        ['-9007199254740991', Number.MIN_SAFE_INTEGER],
        ['9007199254740992', 2 ** 53],
        ['9223372036854775808', 2 ** 63],
        ['-9223372036854775808', -(2 ** 63)],
      ] as const) {
        assert.strictEqual(parseInteger(text), value, text);
      }
    });

    it('should parse integers a number cannot hold exactly as bigints', function () {
      for (const [text, value] of [
        ['9007199254740993', 2n ** 53n + 1n],
        ['-9007199254740993', -(2n ** 53n) - 1n],
        ['9223372036854775807', 2n ** 63n - 1n],
        ['-9223372036854775807', -(2n ** 63n) + 1n],
        ['18446744073709551615', 2n ** 64n - 1n],
      ] as const) {
        assert.strictEqual(parseInteger(text), value, text);
      }
    });

    it('should parse integers the way the binary parser does', function () {
      const obj = {small: 42, safe: Number.MAX_SAFE_INTEGER, past53: 2n ** 53n + 1n, nearMin: -(2n ** 63n) + 1n};
      assert.deepStrictEqual(parseXmlPlist(createXmlPlist(obj)), parseBinaryPlist(createBinaryPlist(obj)));
      assert.deepStrictEqual(parseXmlPlist(createXmlPlist(obj)), obj);
    });

    it('should parse hexadecimal integers', function () {
      for (const [text, value] of [
        ['0x1F', 31],
        ['0XfF', 255],
        ['-0x10', -16],
        ['0xFFFFFFFFFFFFFFFF', 2n ** 64n - 1n],
      ] as const) {
        assert.strictEqual(parseInteger(text), value, text);
      }
    });

    it('should parse integers too large for a number as bigints', function () {
      for (const [text, value] of [
        ['1' + '0'.repeat(309), 10n ** 309n],
        ['-1' + '0'.repeat(309), -(10n ** 309n)],
        ['0x' + 'f'.repeat(262), 16n ** 262n - 1n],
      ] as const) {
        assert.strictEqual(parseInteger(text), value, text.slice(0, 12));
      }
    });

    it('should parse any other text with parseInt, as before', function () {
      for (const [text, value] of [
        ['12abc', 12],
        ['3.7', 3],
        ['1e3', 1],
        ['0x', 0],
      ] as const) {
        assert.strictEqual(parseInteger(text), value, text);
      }
      assert.ok(Number.isNaN(parseInteger('abc')));
    });
  });
});

describe('XML Plist Dictionary Keys', function () {
  it('should store a __proto__ key as an own property instead of changing the prototype', function () {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>__proto__</key><dict><key>x</key><true/></dict></dict></plist>';
    const parsed = parseXmlPlist(xml) as PlistDictionary;
    assert.strictEqual(Object.getPrototypeOf(parsed), Object.prototype);
    assert.deepStrictEqual(Object.keys(parsed), ['__proto__']);
    assert.deepStrictEqual(Object.getOwnPropertyDescriptor(parsed, '__proto__')?.value, {x: true});
    assert.strictEqual((parsed as Record<string, unknown>).x, undefined);
  });
});
