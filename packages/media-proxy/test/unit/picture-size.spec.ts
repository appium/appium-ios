import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {pictureSizeOf} from '../../src/picture-size.js';

const sliceWith = (type: number, trailerHex: string) =>
  Buffer.concat([Buffer.from([type << 1, 0x01, 0xaf, 0x10, 0x22]), Buffer.from(trailerHex, 'hex')]);

describe('pictureSizeOf', () => {
  it("reads the picture size from the last slice's trailer", () => {
    // iPhone 17 (iOS 27.0): the whole 1216x2656 frame for a 1206x2624 screen
    const iphone = sliceWith(1, '04c00a60000003000004b60a4003');
    assert.deepStrictEqual(pictureSizeOf({nals: [iphone]}), {width: 1216, height: 2656});
    // iPad (A16): the screen scaled into 1632x2176; parameter sets come first, a suffix SEI may follow
    const ipad = sliceWith(20, '0660088000000300000668093803');
    const sei = Buffer.from([40 << 1, 0x01, 0x05, 0x00]);
    assert.deepStrictEqual(pictureSizeOf({nals: [Buffer.from([32 << 1, 1]), ipad, sei]}), {
      width: 1632,
      height: 2176,
    });
  });

  it('prefers the size remotexpc parsed from the trailer it stripped', () => {
    const stripped = Buffer.from([1 << 1, 0x01, 0xaf, 0x10, 0x22]);
    const size = {codedWidth: 1632, codedHeight: 2176, displayWidth: 1640, displayHeight: 2360};
    assert.deepStrictEqual(pictureSizeOf({nals: [stripped], size}), {width: 1632, height: 2176});
  });

  it('returns undefined without a trailer', () => {
    assert.equal(pictureSizeOf({nals: []}), undefined);
    assert.equal(pictureSizeOf({nals: [Buffer.from([32 << 1, 1, 2, 3])]}), undefined);
    assert.equal(pictureSizeOf({nals: [sliceWith(1, '0102030405060708090a0b0c0d0e')]}), undefined);
    assert.equal(pictureSizeOf({nals: [sliceWith(1, '00000000000003000004b60a4003')]}), undefined);
  });

  it('ignores sizes out of range and trailers on non-VCL units', () => {
    // A zero display size, a dimension above 16384 and a trailer on an SEI
    assert.equal(pictureSizeOf({nals: [sliceWith(1, '04c00a60000003000000000a4003')]}), undefined);
    assert.equal(pictureSizeOf({nals: [sliceWith(1, '40010a60000003000004b60a4003')]}), undefined);
    assert.equal(pictureSizeOf({nals: [sliceWith(39, '04c00a60000003000004b60a4003')]}), undefined);
    for (const codedWidth of [0, -1, 1.5, Number.NaN, 16385]) {
      assert.equal(pictureSizeOf({nals: [], size: {codedWidth, codedHeight: 2176}}), undefined);
    }
  });
});
