import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

import {listH264Encoders} from '../../src/capabilities.js';
import {createTranscoder} from '../../src/transcoder.js';
import type {JpegFrame, TranscoderOptions, NalAccessUnit, VideoAccessUnit} from '../../src/types.js';
import {h264NalTypes, jpegSize, readHevcFixture, RTP_TICKS_PER_FRAME} from './annexb.js';

const short = fileURLToPath(new URL('../../../test/fixtures/hevc-128x128-bt709-10f.h265', import.meta.url));
const wide = fileURLToPath(new URL('../../../test/fixtures/hevc-400x48-10f.h265', import.meta.url));
const tall = fileURLToPath(new URL('../../../test/fixtures/hevc-360x640-30f.h265', import.meta.url));
const switchable = fileURLToPath(new URL('../../../test/fixtures/hevc-1056x1056-squeezed-10f.h265', import.meta.url));
const isParameterSet = (nal: Buffer) => [32, 33, 34].includes((nal[0] >> 1) & 0x3f);

async function frames(
  input: NalAccessUnit[],
  options: TranscoderOptions,
  onStart?: () => void,
): Promise<(VideoAccessUnit | JpegFrame)[]> {
  const transcoder = createTranscoder(options);
  onStart?.();
  const output: (VideoAccessUnit | JpegFrame)[] = [];
  const drain = (async () => {
    for await (const frame of transcoder.units()) {
      output.push(frame);
    }
  })();
  for (const [index, au] of input.entries()) {
    if (options.codec === 'h264' && index === 4) {
      for (let attempt = 0; output.length < index && attempt < 200; attempt++) {
        await sleep(10);
      }
      assert.equal(output.length, index);
      transcoder.requestKeyFrame();
    }
    transcoder.push(au);
    await sleep(20);
  }
  await transcoder.end();
  await drain;
  return output;
}

const mode = process.argv[2];
if (mode === 'encode') {
  assert.deepEqual(listH264Encoders(), ['h264_vaapi']);
  const selected = process.env.MEDIA_PROXY_VAAPI_DEVICE;
  process.env.MEDIA_PROXY_VAAPI_DEVICE = '/dev/null';
  assert.deepEqual(listH264Encoders(), []);
  if (selected === undefined) {
    delete process.env.MEDIA_PROXY_VAAPI_DEVICE;
  } else {
    process.env.MEDIA_PROXY_VAAPI_DEVICE = selected;
  }
  assert.deepEqual(listH264Encoders(), ['h264_vaapi']);

  const output = (await frames(readHevcFixture(short), {codec: 'h264'})) as VideoAccessUnit[];
  assert.equal(output.length, 10);
  assert.deepEqual(
    output.flatMap((unit, i) => (unit.isKeyFrame ? [i] : [])),
    [0, 4],
  );
  for (const i of [0, 4]) {
    const types = h264NalTypes(output[i].data);
    assert.deepEqual(types.slice(0, 2), [7, 8]);
    assert.ok(types.includes(5));
  }
} else if (mode === 'headers-first') {
  const input = readHevcFixture(short);
  const [key] = input;
  input[0] = {...key, nals: key.nals.filter((nal) => !isParameterSet(nal)), size: {codedWidth: 128, codedHeight: 128}};
  const headers = {...key, nals: key.nals.filter(isParameterSet), isKeyFrame: false};
  const output = (await frames([headers, ...input], {codec: 'mjpeg'})) as JpegFrame[];
  assert.equal(output.length, 10);
  assert.deepEqual(jpegSize(output[0].data), {width: 128, height: 128});
} else if (mode === 'transition') {
  const input = readHevcFixture(switchable);
  const dropped = {...input[1], timestamp: 10 * RTP_TICKS_PER_FRAME, size: {codedWidth: 800, codedHeight: 592}};
  const resumed = input.map((au, i) => ({
    ...au,
    nals: au.nals.filter((nal) => !isParameterSet(nal)),
    timestamp: (11 + i) * RTP_TICKS_PER_FRAME,
    size: {codedWidth: i < 3 ? 800 : 1056, codedHeight: i < 3 ? 592 : 1056},
  }));
  const output = (await frames([...input, dropped, ...resumed], {codec: 'mjpeg', scale: 25})) as JpegFrame[];
  assert.equal(output.length, 20);
  assert.ok(Math.abs(output[10].timestampMicros - (11 * 1e6) / 60) < 2, 'resume on the next input keyframe');
  assert.deepEqual(jpegSize(output[10].data), {width: 264, height: 264});
} else if (mode === 'fps-limit') {
  const output = await frames(readHevcFixture(short), {codec: 'mjpeg', fps: 30});
  assert.deepEqual(
    output.map((unit) => Math.round((unit.timestampMicros * 60) / 1e6)),
    [0, 2, 4, 6, 8],
  );
} else if (mode === 'download-resize') {
  const small = readHevcFixture(short);
  const input = [...small, ...readHevcFixture(wide), ...small].map((au, i) => ({
    ...au,
    timestamp: i * RTP_TICKS_PER_FRAME,
  }));
  const output = (await frames(input, {codec: 'mjpeg'})) as JpegFrame[];
  assert.equal(output.length, 30);
  for (const [i, frame] of output.entries()) {
    assert.deepEqual(jpegSize(frame.data), i >= 10 && i < 20 ? {width: 400, height: 48} : {width: 128, height: 128});
  }
} else if (mode === 'shared-device') {
  const input = [...readHevcFixture(short), ...readHevcFixture(tall)].map((au, i) => ({
    ...au,
    timestamp: i * RTP_TICKS_PER_FRAME,
  }));
  const output = (await frames(input, {codec: 'h264'}, () => {
    process.env.MEDIA_PROXY_VAAPI_DEVICE = '/dev/null';
  })) as VideoAccessUnit[];
  assert.equal(output.length, 40);
  assert.ok(output[10].isKeyFrame, 'reopen the encoder with a keyframe at the new size');
  assert.deepEqual(h264NalTypes(output[10].data).slice(0, 2), [7, 8]);
} else {
  assert.fail(`unknown case ${mode}`);
}
