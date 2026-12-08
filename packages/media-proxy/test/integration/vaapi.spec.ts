import assert from 'node:assert/strict';
import {after, before, describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';

import {listH264Encoders} from '../../src/capabilities.js';
import {createTranscoder, transcode} from '../../src/transcoder.js';
import {readHevcFixture} from '../helpers/annexb.js';

const FIXTURE = fileURLToPath(new URL('../../../test/fixtures/hevc-128x128-bt709-10f.h265', import.meta.url));
const unavailableDevice = '/dev/null';

async function* fixture() {
  yield* readHevcFixture(FIXTURE);
}

describe('Linux VA-API with an unusable render device', {skip: process.platform !== 'linux'}, () => {
  const settings = ['MEDIA_PROXY_VAAPI_DEVICE', 'MEDIA_PROXY_VAAPI_DECODE', 'MEDIA_PROXY_H264_ENCODER'] as const;
  const previous = settings.map((name) => process.env[name]);

  before(() => {
    process.env.MEDIA_PROXY_VAAPI_DEVICE = unavailableDevice;
    process.env.MEDIA_PROXY_VAAPI_DECODE = '1';
  });

  after(() => {
    for (const [index, name] of settings.entries()) {
      const value = previous[index];
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });

  it('excludes VA-API from capabilities and explains why forcing it fails', () => {
    process.env.MEDIA_PROXY_H264_ENCODER = 'h264_vaapi';
    try {
      assert.deepEqual(listH264Encoders(), []);
      assert.throws(() => createTranscoder({codec: 'h264'}), {
        name: 'MediaProxyEncoderUnavailableError',
        message: /render device \/dev\/null|does not include h264_vaapi/,
      });
    } finally {
      delete process.env.MEDIA_PROXY_H264_ENCODER;
    }
  });

  it('falls back to software HEVC decoding for MJPEG', async () => {
    const frames = await Array.fromAsync(transcode(fixture(), {codec: 'mjpeg'}));
    assert.equal(frames.length, 10);
  });

  it('falls back to OpenH264 for H.264 when it is installed', async (t) => {
    if (!listH264Encoders().includes('libopenh264')) {
      t.skip('OpenH264 is not installed');
      return;
    }
    const units = await Array.fromAsync(transcode(fixture(), {codec: 'h264'}));
    assert.equal(units.length, 10);
    assert.ok(units[0].isKeyFrame);
  });
});
