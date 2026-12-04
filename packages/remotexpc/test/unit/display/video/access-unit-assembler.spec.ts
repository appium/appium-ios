import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {RtpPacket} from '../../../../src/services/ios/display/transport/rtp.js';
import {
  AccessUnitAssembler,
  MAX_ACCESS_UNIT_BYTES,
  MAX_ACCESS_UNIT_NALS,
} from '../../../../src/services/ios/display/video/access-unit-assembler.js';
import {HevcNalType, MAX_NAL_BYTES} from '../../../../src/services/ios/display/video/hevc.js';

function nalHeader(nalType: number): Buffer {
  return Buffer.from([(nalType << 1) & 0x7e, 0x01]);
}

function makeNal(nalType: number, payload: Buffer): Buffer {
  return Buffer.concat([nalHeader(nalType), payload]);
}

/** Builds a single-NAL RTP packet carrying `nal`. */
function packet(nal: Buffer, options: Partial<RtpPacket> = {}): RtpPacket {
  return {
    payloadType: 123,
    marker: false,
    sequence: 0,
    timestamp: 1000,
    ssrc: 1,
    payload: nal,
    ...options,
  };
}

/** Wraps `data` in an RFC 7798 fragmentation unit payload. */
function fu(originalNalType: number, data: Buffer, start: boolean, end: boolean): Buffer {
  const fuHeader = (start ? 0x80 : 0) | (end ? 0x40 : 0) | originalNalType;
  return Buffer.concat([nalHeader(HevcNalType.FU), Buffer.from([fuHeader]), data]);
}

const VPS = makeNal(HevcNalType.VPS, Buffer.from('vps'));
const PPS = makeNal(HevcNalType.PPS, Buffer.from('pps'));
const IDR = makeNal(HevcNalType.IDR_W_RADL, Buffer.from('keyframe-slice'));
const DELTA = makeNal(1, Buffer.from('delta-slice'));

/** A valid Main/L4.0 SPS; see hevc.spec.ts for the field breakdown. */
const SPS_RBSP = Buffer.from([0x01, 0x01, 0x60, 0x00, 0x00, 0x00, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00, 0x78]);
function escapeRbsp(rbsp: Buffer): Buffer {
  const out: number[] = [];
  let zeroRun = 0;
  for (const byte of rbsp) {
    if (zeroRun >= 2 && byte <= 0x03) {
      out.push(0x03);
      zeroRun = 0;
    }
    out.push(byte);
    zeroRun = byte === 0 ? zeroRun + 1 : 0;
  }
  return Buffer.from(out);
}
const SPS = Buffer.concat([nalHeader(HevcNalType.SPS), escapeRbsp(SPS_RBSP)]);

describe('AccessUnitAssembler', function () {
  it('emits an access unit on the marker bit', function () {
    const assembler = new AccessUnitAssembler();

    assert.strictEqual(assembler.push(packet(VPS, {sequence: 1})), undefined);
    assert.strictEqual(assembler.push(packet(SPS, {sequence: 2})), undefined);
    assert.strictEqual(assembler.push(packet(PPS, {sequence: 3})), undefined);
    const unit = assembler.push(packet(IDR, {sequence: 4, marker: true}));

    assert.notStrictEqual(unit, undefined);
    assert.deepStrictEqual(unit?.nals, [VPS, SPS, PPS, IDR]);
    assert.strictEqual(unit?.isKeyFrame, true);
    assert.strictEqual(unit?.timestamp, 1000);
  });

  it('marks delta-only access units as non-key', function () {
    const assembler = new AccessUnitAssembler();

    const unit = assembler.push(packet(DELTA, {sequence: 1, marker: true}));

    assert.strictEqual(unit?.isKeyFrame, false);
  });

  it('separates consecutive pictures', function () {
    const assembler = new AccessUnitAssembler();

    const first = assembler.push(packet(IDR, {sequence: 1, marker: true, timestamp: 100}));
    const second = assembler.push(packet(DELTA, {sequence: 2, marker: true, timestamp: 200}));

    assert.deepStrictEqual(first?.nals, [IDR]);
    assert.deepStrictEqual(second?.nals, [DELTA]);
    assert.strictEqual(second?.timestamp, 200);
    assert.strictEqual(assembler.stats.accessUnitsEmitted, 2);
  });

  it('reassembles a picture split across fragmentation units', function () {
    const assembler = new AccessUnitAssembler();
    const body = Buffer.from('a-long-keyframe-slice');

    assembler.push(packet(fu(HevcNalType.IDR_W_RADL, body.subarray(0, 8), true, false), {sequence: 1}));
    assembler.push(packet(fu(HevcNalType.IDR_W_RADL, body.subarray(8), false, true), {sequence: 2}));
    const unit = assembler.push(packet(DELTA, {sequence: 3, marker: true}));

    assert.strictEqual(unit?.isKeyFrame, true);
    assert.deepStrictEqual(unit?.nals[0].subarray(2), body);
  });

  it('drops the access unit when a packet is lost', function () {
    const assembler = new AccessUnitAssembler();

    assembler.push(packet(VPS, {sequence: 1}));
    // Sequence jumps 2 → 5: three packets vanished mid-picture.
    const unit = assembler.push(packet(IDR, {sequence: 5, marker: true}));

    assert.strictEqual(unit, undefined);
    assert.strictEqual(assembler.stats.packetsLost, 3);
    assert.strictEqual(assembler.stats.accessUnitsDropped, 1);
    assert.strictEqual(assembler.stats.accessUnitsEmitted, 0);
  });

  it('drops a picture that never ends instead of collecting it without limit', function () {
    const assembler = new AccessUnitAssembler();

    for (let i = 0; i <= MAX_ACCESS_UNIT_NALS; i++) {
      assert.strictEqual(assembler.push(packet(DELTA, {sequence: i})), undefined);
    }
    const unit = assembler.push(packet(DELTA, {sequence: MAX_ACCESS_UNIT_NALS + 1, marker: true}));

    assert.strictEqual(unit, undefined);
    assert.strictEqual(assembler.stats.accessUnitsDropped, 1);
    // The next picture is intact
    const next = assembler.push(packet(IDR, {sequence: MAX_ACCESS_UNIT_NALS + 2, marker: true}));
    assert.notStrictEqual(next, undefined);
  });

  it('drops a picture that exceeds the byte limit', function () {
    const assembler = new AccessUnitAssembler();
    const chunk = Buffer.alloc(MAX_NAL_BYTES / 8);

    // Five NALs just under the per-NAL limit, sent as fragments as they arrive over UDP
    let sequence = 0;
    for (let i = 0; i < 5; i++) {
      assembler.push(packet(fu(1, chunk, true, false), {sequence: sequence++}));
      for (let j = 0; j < 6; j++) {
        assembler.push(packet(fu(1, chunk, false, false), {sequence: sequence++}));
      }
      assembler.push(packet(fu(1, chunk, false, true), {sequence: sequence++}));
    }
    assert.ok(5 * 8 * chunk.length > MAX_ACCESS_UNIT_BYTES);

    assert.strictEqual(assembler.push(packet(DELTA, {sequence, marker: true})), undefined);
    assert.strictEqual(assembler.stats.accessUnitsDropped, 1);
  });

  it('drops the whole picture when one of its NALs is oversized', function () {
    const assembler = new AccessUnitAssembler();
    const chunk = Buffer.alloc(1024 * 1024);

    let sequence = 0;
    assembler.push(packet(VPS, {sequence: sequence++}));
    assembler.push(packet(fu(HevcNalType.IDR_W_RADL, chunk, true, false), {sequence: sequence++}));
    for (let i = 0; i <= MAX_NAL_BYTES / chunk.length; i++) {
      assembler.push(packet(fu(HevcNalType.IDR_W_RADL, chunk, false, false), {sequence: sequence++}));
    }
    const unit = assembler.push(packet(fu(HevcNalType.IDR_W_RADL, chunk, false, true), {sequence, marker: true}));

    assert.strictEqual(unit, undefined);
    assert.strictEqual(assembler.stats.accessUnitsEmitted, 0);
    assert.strictEqual(assembler.stats.accessUnitsDropped, 1);
  });

  it('recovers on the next intact access unit after a loss', function () {
    const assembler = new AccessUnitAssembler();

    assembler.push(packet(VPS, {sequence: 1}));
    assert.strictEqual(assembler.push(packet(IDR, {sequence: 5, marker: true})), undefined);
    const recovered = assembler.push(packet(IDR, {sequence: 6, marker: true}));

    assert.notStrictEqual(recovered, undefined);
    assert.strictEqual(assembler.stats.accessUnitsEmitted, 1);
  });

  it('does not count a wrapped sequence number as a loss', function () {
    const assembler = new AccessUnitAssembler();

    assembler.push(packet(VPS, {sequence: 0xffff}));
    const unit = assembler.push(packet(IDR, {sequence: 0, marker: true}));

    assert.notStrictEqual(unit, undefined);
    assert.strictEqual(assembler.stats.packetsLost, 0);
  });

  it('caches parameter sets and derives the codec string', function () {
    const assembler = new AccessUnitAssembler();

    assert.strictEqual(assembler.parameterSets, undefined);
    assembler.push(packet(VPS, {sequence: 1}));
    assembler.push(packet(SPS, {sequence: 2}));
    assert.strictEqual(assembler.codecString, 'hev1.1.6.L120.90');
    // Still incomplete until the PPS lands.
    assert.strictEqual(assembler.parameterSets, undefined);
    assembler.push(packet(PPS, {sequence: 3}));

    assert.deepStrictEqual(assembler.parameterSets, {vps: VPS, sps: SPS, pps: PPS});
    assert.ok(assembler.decoderConfigurationRecord instanceof Buffer);
  });

  it('has no decoder configuration record until every set has arrived', function () {
    const assembler = new AccessUnitAssembler();
    assembler.push(packet(SPS, {sequence: 1}));

    assert.strictEqual(assembler.decoderConfigurationRecord, undefined);
  });

  it('counts every packet it is fed', function () {
    const assembler = new AccessUnitAssembler();

    assembler.push(packet(VPS, {sequence: 1}));
    assembler.push(packet(IDR, {sequence: 2, marker: true}));

    assert.strictEqual(assembler.stats.packetsReceived, 2);
  });

  describe('resolution switches', function () {
    /** The device's size trailer: coded w/h, 00 00 03 00 00, display w/h, 03. */
    function sized(nalType: number, codedWidth: number, codedHeight: number): Buffer {
      const trailer = Buffer.alloc(14);
      trailer.writeUInt16BE(codedWidth, 0);
      trailer.writeUInt16BE(codedHeight, 2);
      trailer.set([0, 0, 3, 0, 0], 4);
      trailer.writeUInt16BE(1640, 9);
      trailer.writeUInt16BE(2360, 11);
      trailer[13] = 3;
      return makeNal(nalType, Buffer.concat([Buffer.from('slice'), trailer]));
    }

    function feed(assembler: AccessUnitAssembler, nal: Buffer, sequence: number) {
      return assembler.push(packet(nal, {sequence, marker: true}));
    }

    it('attaches the picture size and strips the trailer', function () {
      const assembler = new AccessUnitAssembler();

      const unit = feed(assembler, sized(HevcNalType.IDR_W_RADL, 1632, 2176), 1);

      assert.deepStrictEqual(unit?.size, {
        codedWidth: 1632,
        codedHeight: 2176,
        displayWidth: 1640,
        displayHeight: 2360,
      });
      assert.deepStrictEqual(unit?.nals[0].subarray(2), Buffer.from('slice'));
    });

    it('drops the pictures after a switch until the next keyframe and asks for one', function () {
      const assembler = new AccessUnitAssembler();

      assert.ok(feed(assembler, sized(HevcNalType.IDR_W_RADL, 1632, 2176), 1));
      assert.ok(feed(assembler, sized(1, 1632, 2176), 2));
      assert.strictEqual(assembler.takeResyncRequest(), false);

      // Switched to the SPS size: refs are rescaled, a standard decoder smears
      assert.strictEqual(feed(assembler, sized(1, 1648, 2384), 3), undefined);
      assert.strictEqual(assembler.takeResyncRequest(), true);
      assert.strictEqual(assembler.takeResyncRequest(), false);
      // Back at the keyframe size, but its reference is gone
      assert.strictEqual(feed(assembler, sized(1, 1632, 2176), 4), undefined);

      assert.ok(feed(assembler, sized(HevcNalType.IDR_W_RADL, 1632, 2176), 5));
      assert.ok(feed(assembler, sized(1, 1632, 2176), 6));
      assert.deepStrictEqual(assembler.stats.resolutionSwitches, 1);
      assert.strictEqual(assembler.stats.accessUnitsDropped, 2);
      assert.strictEqual(assembler.stats.accessUnitsEmitted, 4);
    });

    it('does not ask for a keyframe when the keyframe is followed by a switch at once', function () {
      const assembler = new AccessUnitAssembler();

      assert.ok(feed(assembler, sized(HevcNalType.IDR_W_RADL, 1632, 2176), 1));
      assert.strictEqual(feed(assembler, sized(1, 1648, 2384), 2), undefined);

      assert.strictEqual(assembler.takeResyncRequest(), false);
      assert.strictEqual(assembler.stats.resolutionSwitches, 1);
    });

    it('does not report a switch for pictures that follow a lost keyframe', function () {
      const assembler = new AccessUnitAssembler();

      assert.ok(feed(assembler, sized(HevcNalType.IDR_W_RADL, 1632, 2176), 1));
      // The next keyframe never arrives (sequence gap), its GOP runs at another size
      assert.strictEqual(feed(assembler, sized(HevcNalType.IDR_W_RADL, 1648, 2384), 3), undefined);
      assert.ok(feed(assembler, sized(1, 1648, 2384), 4));

      assert.strictEqual(assembler.stats.resolutionSwitches, 0);
    });

    it('keeps a stream that never switches, or carries no size, intact', function () {
      const steady = new AccessUnitAssembler();
      assert.ok(feed(steady, sized(HevcNalType.IDR_W_RADL, 1216, 2656), 1));
      assert.ok(feed(steady, sized(1, 1216, 2656), 2));
      assert.strictEqual(steady.stats.resolutionSwitches, 0);

      const unsized = new AccessUnitAssembler();
      assert.ok(feed(unsized, IDR, 1));
      assert.ok(feed(unsized, DELTA, 2));
      assert.strictEqual(unsized.stats.accessUnitsDropped, 0);
    });
  });
});
