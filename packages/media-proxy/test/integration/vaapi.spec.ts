import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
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
    const expected = process.env.MEDIA_PROXY_TEST_EXPECT_VAAPI;
    const message =
      expected === '1'
        ? /render device \/dev\/null/
        : expected === '0'
          ? /does not include h264_vaapi/
          : /render device \/dev\/null|does not include h264_vaapi/;
    try {
      assert.deepEqual(listH264Encoders(), []);
      assert.throws(() => createTranscoder({codec: 'h264'}), {
        name: 'MediaProxyEncoderUnavailableError',
        message,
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

describe(
  'Linux VA-API with a real render device',
  {skip: process.platform !== 'linux' || process.env.MEDIA_PROXY_TEST_VAAPI !== '1'},
  () => {
    const child = fileURLToPath(new URL('../helpers/vaapi-hardware-child.js', import.meta.url));
    const cases = [
      ['encode', 10],
      ['headers-first', 0],
      ['transition', 10],
      ['fps-limit', 10],
      ['download-resize', 30],
      ['shared-device', 80],
      ['single-axis', 20],
      ['probe-expiry', 0],
    ] as const;
    for (const [mode, expectedPictures] of cases) {
      it(mode, () => {
        const dir = mkdtempSync(join(tmpdir(), 'media-proxy-vaapi-'));
        try {
          const result = spawnSync(process.execPath, [child, mode, dir], {
            env: {
              ...process.env,
              LIBVA_TRACE: join(dir, 'trace'),
              MEDIA_PROXY_VAAPI_DECODE: mode === 'encode' ? '0' : '1',
              MEDIA_PROXY_H264_ENCODER: ['encode', 'shared-device', 'probe-expiry'].includes(mode) ? 'h264_vaapi' : '',
            },
            encoding: 'utf8',
            timeout: 30_000,
          });
          assert.equal(result.status, 0, result.error?.message ?? result.stderr);
          const traces = readdirSync(dir).filter((file) => file.startsWith('trace'));
          assert.ok(traces.length > 0, 'the VA-API device was opened and traced');
          const trace = traces.map((file) => readFileSync(join(dir, file), 'utf8')).join('\n');
          assert.equal([...trace.matchAll(/==========va(?:_Trace)?BeginPicture/g)].length, expectedPictures);
          if (mode === 'fps-limit') {
            assert.equal([...trace.matchAll(/==========va(?:_Trace)?SyncSurface\b/g)].length, 5);
          }
          if (mode === 'shared-device') {
            // The fixture helper probes capabilities on import. The pipeline then opens one device
            // for the decoder and both encoder sizes.
            assert.equal([...trace.matchAll(/==========va(?:_Trace)?Initialize\b/g)].length, 2);
          }
        } finally {
          rmSync(dir, {recursive: true, force: true});
        }
      });
    }
  },
);
