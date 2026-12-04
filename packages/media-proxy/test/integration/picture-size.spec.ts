import assert from 'node:assert';
import {spawnSync} from 'node:child_process';
import {describe, it} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

import {createTranscoder} from '../../src/transcoder.js';
import type {JpegFrame, MjpegOptions, NalAccessUnit} from '../../src/types.js';
import {jpegSize, readHevcFixture, RTP_TICKS_PER_FRAME} from '../helpers/annexb.js';

// A static 1056x1056 picture (luma = 16 + (x + y) * 219 / 2110) scaled into the top-left 800x592 and padded with
// grey, coded once as an IDR and then as P-frames that copy it. Generated with:
//   ffmpeg -f lavfi -i "nullsrc=s=1056x1056:d=1,format=yuv420p,geq=lum='16+(X+Y)*219/2110':cb=128:cr=128" \
//     -frames:v 1 -vf "scale=800:592:flags=bilinear,pad=1056:1056:0:0:color=0x808080" squeezed.png
//   ffmpeg -loop 1 -i squeezed.png -frames:v 10 -r 60 -pix_fmt yuv420p -c:v libx265 \
//     -x265-params "keyint=1000:min-keyint=1000:bframes=0:scenecut=0:info=0" -f hevc hevc-1056x1056-squeezed-10f.h265
// With the device's trailers on it, it plays like a device that switches picture sizes without a key frame.
// The `bframes` fixture is the same with `bframes=2:b-adapt=0` (decode order I0 P3 B2 B1 P6 B5 B4 P9 B8 B7), so the decoder
// holds reference pictures it has not output yet when the size changes.
const fixture = (name: string) => fileURLToPath(new URL(`../../../test/fixtures/${name}`, import.meta.url));
const FIXTURES = {
  'P-frames': {file: fixture('hevc-1056x1056-squeezed-10f.h265'), displayOrder: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]},
  'B-frames': {file: fixture('hevc-1056x1056-squeezed-bframes-10f.h265'), displayOrder: [0, 3, 2, 1, 6, 5, 4, 9, 8, 7]},
};
const SIZE = 1056;
const SCALED = {width: 800, height: 592};
const SCALE = 25;
const OUT = SIZE / 4;
const PACE_MS = 10;

const HAS_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;
// CI sets this where it installs the CLI, so the checks that prove the scaling cannot be skipped there
const PIXEL_CHECKS_SKIP = HAS_FFMPEG || process.env.MEDIA_PROXY_TEST_REQUIRE_FFMPEG ? false : 'ffmpeg is not installed';

/** `[picture w][picture h] 00 00 03 00 00 [display w][display h] 03`, as the device appends it to each picture. */
function trailer(width: number, height: number): Buffer {
  const out = Buffer.from([0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 3]);
  out.writeUInt16BE(width, 0);
  out.writeUInt16BE(height, 2);
  out.writeUInt16BE(SIZE, 9);
  out.writeUInt16BE(SIZE, 11);
  return out;
}

function withTrailer(au: NalAccessUnit, size: {width: number; height: number}): NalAccessUnit {
  const nals = [...au.nals];
  nals[nals.length - 1] = Buffer.concat([nals[nals.length - 1], trailer(size.width, size.height)]);
  return {...au, nals};
}

async function jpegs(units: NalAccessUnit[], opts: Omit<MjpegOptions, 'codec'> = {}): Promise<JpegFrame[]> {
  const transcoder = createTranscoder({codec: 'mjpeg', quality: 100, scale: SCALE, fps: 1000, ...opts});
  const out: JpegFrame[] = [];
  const consumer = (async () => {
    for await (const frame of transcoder.units()) {
      out.push(frame);
    }
  })();
  for (const au of units) {
    transcoder.push(au);
    await sleep(PACE_MS);
  }
  await transcoder.end();
  await consumer;
  return out;
}

function decodeGray(jpeg: Buffer): Buffer {
  const result = spawnSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'], {
    input: jpeg,
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.strictEqual(result.status, 0, String(result.stderr));
  return result.stdout;
}

/** Mean distance of a decoded `side`x`side` output frame to the top-left of the unscaled source picture. */
function distanceToSource(jpeg: Buffer, side = OUT): number {
  const gray = decodeGray(jpeg);
  assert.strictEqual(gray.length, side * side);
  let sum = 0;
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      // Centre of the 4x4 source block this output pixel covers, in the JPEG's full range
      const expected = ((x * 4 + 1.5 + y * 4 + 1.5) * 255) / 2110;
      sum += Math.abs(gray[y * side + x] - expected);
    }
  }
  return sum / (side * side);
}

for (const [kind, {file, displayOrder}] of Object.entries(FIXTURES)) {
  describe(`pictures the device scaled down (MJPEG, ${kind})`, () => {
    // In decode order: scaled, then full size without a key frame, then scaled again
    const sizes = [SCALED, SCALED, SCALED, ...Array(4).fill({width: SIZE, height: SIZE}), SCALED, SCALED, SCALED];
    // RTP timestamps are presentation times, so with B-frames they do not grow in decode order
    const fixtureUnits = () =>
      readHevcFixture(file).map((au, i) => ({...au, timestamp: displayOrder[i] * RTP_TICKS_PER_FRAME}));
    const units = () => fixtureUnits().map((au, i) => withTrailer(au, sizes[i]));

    it('keeps the output at the full frame size', async () => {
      const frames = await jpegs(units());
      assert.strictEqual(frames.length, sizes.length);
      for (const frame of frames) {
        assert.deepStrictEqual(jpegSize(frame.data), {width: OUT, height: OUT});
      }
    });

    describe('shows the whole screen in every frame', {skip: PIXEL_CHECKS_SKIP}, () => {
      it('scales the picture up and predicts from references scaled to each new size', async () => {
        const distances = (await jpegs(units())).map((frame) => distanceToSource(frame.data));
        for (const [i, distance] of distances.entries()) {
          assert.ok(distance < 4, `frame ${i}: mean difference to the source is ${distance.toFixed(2)}`);
        }
      });

      it('crops in full-frame pixels, also while the picture is scaled', async () => {
        const cropped = 1024;
        const frames = await jpegs(units(), {crop: {width: cropped, height: cropped}});
        assert.strictEqual(frames.length, sizes.length);
        for (const [i, frame] of frames.entries()) {
          const distance = distanceToSource(frame.data, cropped / 4);
          assert.ok(distance < 4, `frame ${i}: mean difference to the source is ${distance.toFixed(2)}`);
        }
      });

      it('is far off without the trailers, so the trailers are what makes it right', async () => {
        const distances = (await jpegs(fixtureUnits())).map((frame) => distanceToSource(frame.data));
        for (const [i, distance] of distances.entries()) {
          assert.ok(distance > 20, `frame ${i}: mean difference to the source is only ${distance.toFixed(2)}`);
        }
      });
    });
  });
}
