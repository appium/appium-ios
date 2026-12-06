import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {XPC_TYPES, decodeMessage, encodeMessage} from '../../../src/lib/remote-xpc/xpc-protocol.js';
import type {XPCDictionary} from '../../../src/lib/types.js';

/** Wrapper header (24) + body header (8): where the top-level dictionary tag starts. */
const BODY_DICTIONARY_OFFSET = 32;

function encode(body: XPCDictionary): Buffer {
  return encodeMessage({flags: 1, id: 1n, body});
}

function decodeBody(payload: Buffer): XPCDictionary | null | undefined {
  return decodeMessage(payload).message.body;
}

/**
 * Cuts the last `n` bytes off a single-entry message and shrinks the wrapper body length and the
 * top-level dictionary length to match.
 */
function truncateBody(payload: Buffer, n: number): Buffer {
  const truncated = Buffer.from(payload.subarray(0, payload.length - n));
  truncated.writeBigUInt64LE(truncated.readBigUInt64LE(8) - BigInt(n), 8);
  assert.strictEqual(truncated.readUInt32LE(BODY_DICTIONARY_OFFSET), XPC_TYPES.dictionary);
  const declared = truncated.readUInt32LE(BODY_DICTIONARY_OFFSET + 4);
  truncated.writeUInt32LE(declared - n, BODY_DICTIONARY_OFFSET + 4);
  return truncated;
}

/** Truncates like `truncateBody`, checking that only the trailing value's alignment padding goes missing. */
function dropTrailingPadding(payload: Buffer, n: number): Buffer {
  assert.ok(
    payload.subarray(payload.length - n).every((b) => b === 0),
    'expected only padding to be dropped',
  );
  return truncateBody(payload, n);
}

/** Finds `type` followed by `length` on the wire and overwrites the length, keeping the framing intact. */
function patchDeclaredLength(payload: Buffer, type: number, length: number, newLength: number): Buffer {
  const patched = Buffer.from(payload);
  const marker = Buffer.alloc(8);
  marker.writeUInt32LE(type, 0);
  marker.writeUInt32LE(length, 4);
  const offset = patched.indexOf(marker);
  assert.ok(offset > 0, 'expected the type tag and length on the wire');
  patched.writeUInt32LE(newLength, offset + 4);
  return patched;
}

/** Rewrites the first `from` type tag on the wire as `to`, keeping the framing intact. */
function retag(payload: Buffer, from: number, to: number): Buffer {
  const retagged = Buffer.from(payload);
  const tag = Buffer.alloc(4);
  tag.writeUInt32LE(from);
  const offset = retagged.indexOf(tag);
  assert.ok(offset > 0, 'expected the type tag on the wire');
  retagged.writeUInt32LE(to, offset);
  return retagged;
}

describe('xpc-protocol decode bounds', function () {
  describe('string null terminator', function () {
    it('strips the terminator (control)', function () {
      assert.deepStrictEqual(decodeBody(encode({v: 'abcd'})), {v: 'abcd'});
    });

    it('keeps every declared byte when the terminator is missing', function () {
      const patched = Buffer.from(encode({v: 'abcd'}));
      const offset = patched.indexOf(Buffer.from('abcd\0'));
      assert.ok(offset > 0, 'expected the encoded string on the wire');
      patched[offset + 4] = 'e'.charCodeAt(0);

      assert.deepStrictEqual(decodeBody(patched), {v: 'abcde'});
    });
  });

  describe('declared lengths past the end of the enclosing payload', function () {
    it('rejects a data value longer than its payload', function () {
      const payload = patchDeclaredLength(encode({v: Buffer.from('wxyz')}), XPC_TYPES.data, 4, 64);
      assert.throws(() => decodeMessage(payload), RangeError);
    });

    it('rejects a string value longer than its payload', function () {
      const payload = patchDeclaredLength(encode({v: 'abcd'}), XPC_TYPES.string, 5, 64);
      assert.throws(() => decodeMessage(payload), RangeError);
    });

    it('rejects an array payload longer than its enclosing dictionary', function () {
      const payload = patchDeclaredLength(encode({v: ['a']}), XPC_TYPES.array, 16, 256);
      assert.throws(() => decodeMessage(payload), RangeError);
    });

    it('rejects a top-level dictionary longer than the message body', function () {
      const payload = Buffer.from(encode({v: 'abcd'}));
      assert.strictEqual(payload.readUInt32LE(BODY_DICTIONARY_OFFSET), XPC_TYPES.dictionary);
      const declared = payload.readUInt32LE(BODY_DICTIONARY_OFFSET + 4);
      payload.writeUInt32LE(declared + 100, BODY_DICTIONARY_OFFSET + 4);
      assert.throws(() => decodeMessage(payload), RangeError);
    });
  });

  describe('fixed-size value past the end of the enclosing payload', function () {
    it('rejects a uuid with fewer than 16 bytes left', function () {
      const payload = retag(encode({v: 'abc'}), XPC_TYPES.string, XPC_TYPES.uuid);
      assert.throws(() => decodeMessage(payload), RangeError);
    });
  });

  describe('trailing alignment padding missing from a truncated payload', function () {
    it('decodes the untruncated payload (control)', function () {
      assert.deepStrictEqual(decodeBody(encode({v: 'ab'})), {v: 'ab'});
    });

    it('rejects a final bool without its 3 padding bytes', function () {
      assert.throws(() => decodeMessage(dropTrailingPadding(encode({v: true}), 3)), RangeError);
    });

    it('rejects a final 3-byte data value without its padding byte', function () {
      assert.throws(() => decodeMessage(dropTrailingPadding(encode({v: Buffer.from('abc')}), 1)), RangeError);
    });

    it('rejects a final 3-byte string without its padding byte', function () {
      assert.throws(() => decodeMessage(dropTrailingPadding(encode({v: 'ab'}), 1)), RangeError);
    });

    it('rejects a dictionary key cut off right after its terminator, before its 2 padding bytes', function () {
      const payload = encode({v: null});
      const keyEnd = payload.indexOf(Buffer.from('v\0')) + 2;
      const truncated = truncateBody(payload, payload.length - keyEnd);
      assert.throws(() => decodeMessage(truncated), {name: 'RangeError', message: /XPC read of 2 bytes/});
    });
  });

  describe('wrapper body length', function () {
    it('rejects a body length shorter than the body header even when more bytes follow', function () {
      const payload = Buffer.from(encode({v: 'abcd'}));
      payload.writeBigUInt64LE(BigInt(4), 8);
      assert.throws(() => decodeMessage(payload), /shorter than the 8-byte body header/);
    });

    it('rejects a body length one byte short of the body header', function () {
      const payload = Buffer.from(encode({v: 'abcd'}).subarray(0, BODY_DICTIONARY_OFFSET - 1));
      payload.writeBigUInt64LE(BigInt(7), 8);
      assert.throws(() => decodeMessage(payload), /shorter than the 8-byte body header/);
    });

    it('rejects a body that holds only its header', function () {
      const payload = Buffer.from(encode({v: 'abcd'}).subarray(0, BODY_DICTIONARY_OFFSET));
      payload.writeBigUInt64LE(BigInt(8), 8);
      assert.throws(() => decodeMessage(payload), RangeError);
    });
  });
});
