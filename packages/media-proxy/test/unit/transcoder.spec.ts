import assert from 'node:assert';
import {describe, it} from 'node:test';

import {MediaProxyEncoderUnavailableError, MediaProxyOptionError} from '../../src/errors.js';
import {
  DEFAULT_AUDIO_SPECIFIC_CONFIG,
  TimestampConverter,
  Transcoder,
  pipeThrough,
  resolveOptions,
  transcode,
} from '../../src/transcoder.js';
import type {
  AudioAccessUnit,
  JpegFrame,
  NativeConfig,
  NativeModule,
  NativeTranscoderHandle,
  NalAccessUnit,
  NativeUnit,
  TranscoderOptions,
  VideoAccessUnit,
} from '../../src/types.js';

interface FakeBackend extends NativeModule {
  config?: NativeConfig;
  pushes: {chunks: Buffer[]; ts: number; key: boolean; picture: [number, number]}[];
  audioPushes: {data: Buffer; ts: number}[];
  emit(unit: Partial<NativeUnit> & {data: Buffer}): void;
  fail(err: Error): void;
  keyFrameRequests: number;
  rotations: number[];
  closed: boolean;
}

/** `echo`: every push immediately produces one unit. `flushOnClose`: close() flushes one last unit. */
function fakeBackend(
  opts: {echo?: boolean; flushOnClose?: boolean; failClose?: boolean; failPush?: boolean} = {},
): FakeBackend {
  let onUnit!: (u: NativeUnit) => void;
  let onError!: (e: Error) => void;
  const backend: FakeBackend = {
    pushes: [],
    audioPushes: [],
    keyFrameRequests: 0,
    rotations: [],
    closed: false,
    capabilities: () => ({decoders: [], encoders: []}),
    createTranscoder(config, unitCb, errorCb) {
      backend.config = config;
      onUnit = unitCb;
      onError = errorCb;
      const handle: NativeTranscoderHandle = {
        push: (chunks, ts, key, pictureWidth, pictureHeight) => {
          if (opts.failPush) {
            throw new Error('push failed');
          }
          backend.pushes.push({chunks, ts, key, picture: [pictureWidth ?? 0, pictureHeight ?? 0]});
          if (opts.echo) {
            onUnit({data: chunks[0], isKeyFrame: key, timestampMicros: ts});
          }
        },
        pushAudio: (data, ts) => void backend.audioPushes.push({data, ts}),
        requestKeyFrame: () => {
          backend.keyFrameRequests++;
        },
        setRotation: (degrees) => void backend.rotations.push(degrees),
        close: async () => {
          backend.closed = true;
          if (opts.failClose) {
            throw new Error('close failed');
          }
          if (opts.flushOnClose) {
            onUnit({data: Buffer.from('flushed'), isKeyFrame: false, timestampMicros: 999});
          }
        },
      };
      return handle;
    },
    emit: (unit) => onUnit({isKeyFrame: false, timestampMicros: 0, ...unit}),
    fail: (err) => onError(err),
  };
  return backend;
}

const h264: TranscoderOptions = {codec: 'h264'};
const mjpeg: TranscoderOptions = {codec: 'mjpeg'};

describe('resolveOptions', () => {
  it('applies the coresim defaults', () => {
    assert.deepStrictEqual(resolveOptions(h264), {
      outputCodec: 'h264',
      fps: 60,
      bitrate: 4_000_000,
      quality: 80,
      scale: 100,
      audio: false,
      audioSpecificConfig: DEFAULT_AUDIO_SPECIFIC_CONFIG,
      audioBitratePerChannel: 64_000,
      cropWidth: 0,
      cropHeight: 0,
      rotation: 0,
    });
    assert.strictEqual(resolveOptions(mjpeg).quality, 80);
  });

  // Same rules as coresim's startVideoStream/startJpegStream, which throw RangeError.
  for (const [name, opts] of Object.entries({
    'fps < 1': {codec: 'h264', fps: 0.5},
    'non-finite fps': {codec: 'mjpeg', fps: Infinity},
    'zero bitrate': {codec: 'h264', bitrate: 0},
    'bitrate > 2^31-1': {codec: 'h264', bitrate: 2 ** 31},
    'zero scale': {codec: 'mjpeg', scale: 0},
    'scale > 100': {codec: 'mjpeg', scale: 101},
    'negative quality': {codec: 'mjpeg', quality: -1},
    'quality > 100': {codec: 'mjpeg', quality: 101},
  } as Record<string, unknown>)) {
    it(`rejects ${name}`, () => {
      assert.throws(() => resolveOptions(opts as TranscoderOptions), RangeError);
    });
  }

  it('accepts what coresim accepts: no fps cap, fractional values, quality 0', () => {
    assert.strictEqual(resolveOptions({codec: 'h264', fps: 120.5, bitrate: 1.5}).fps, 120.5);
    assert.strictEqual(resolveOptions({codec: 'mjpeg', quality: 0, scale: 12.5}).quality, 0);
  });

  for (const [name, opts] of Object.entries({
    'missing options': undefined,
    'missing codec': {},
    'bad codec': {codec: 'vp9'},
  } as Record<string, unknown>)) {
    it(`rejects ${name}`, () => {
      assert.throws(() => resolveOptions(opts as TranscoderOptions), MediaProxyOptionError);
    });
  }
});

describe('resolveOptions audio', () => {
  it('is off by default and takes the device ASC with 480-sample frames', () => {
    assert.strictEqual(resolveOptions({codec: 'h264'}).audio, false);
    const config = resolveOptions({codec: 'h264', audio: true});
    assert.ok(config.audio);
    assert.deepStrictEqual([...config.audioSpecificConfig], [0xf8, 0xe6, 0x50, 0x00]);
  });

  it('takes a caller-supplied AudioSpecificConfig', () => {
    const asc = Buffer.from([0x11, 0x90]);
    assert.strictEqual(resolveOptions({codec: 'h264', audio: true, audioSpecificConfig: asc}).audioSpecificConfig, asc);
  });

  it('rejects an empty AudioSpecificConfig', () => {
    assert.throws(() => resolveOptions({codec: 'h264', audio: true, audioSpecificConfig: Buffer.alloc(0)}), RangeError);
  });
});

describe('TimestampConverter', () => {
  it('rebases to the first unit and scales ticks to microseconds at the given rate', () => {
    const c = new TimestampConverter(90_000);
    assert.strictEqual(c.toMicros(1_000_000), 0);
    assert.strictEqual(c.toMicros(1_000_000 + 1500), Math.round((1500 * 1e6) / 90_000));
  });

  it('rejects a clock rate that is not a positive finite number', () => {
    for (const rate of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => new TimestampConverter(rate), RangeError);
    }
  });

  it("defaults to the device's 24 kHz clock: 400 ticks are one frame at 60 fps", () => {
    const c = new TimestampConverter();
    c.toMicros(5000);
    assert.strictEqual(c.toMicros(5400), Math.round(1e6 / 60));
  });

  it('unwraps the 32-bit RTP counter', () => {
    const c = new TimestampConverter(90_000);
    c.toMicros(0xffff_fff0);
    assert.strictEqual(c.toMicros(0x0000_0010), Math.round((0x20 * 1e6) / 90_000));
  });
});

describe('Transcoder', () => {
  it('forwards NAL lists with rebased timestamps', () => {
    const backend = fakeBackend();
    const t = new Transcoder({...h264, videoClockRate: 90_000}, backend);
    const nals = [Buffer.from([0x40, 1]), Buffer.from([0x26, 1])];
    t.push({nals, isKeyFrame: true, timestamp: 90_000});
    t.push({nals: [Buffer.from([2, 1])], isKeyFrame: false, timestamp: 90_000 + 3000});
    assert.deepStrictEqual(
      backend.pushes.map((p) => [p.chunks.length, p.ts, p.key]),
      [
        [2, 0, true],
        [1, 33_333, false],
      ],
    );
  });

  it("forwards the picture size from each unit's trailer, 0 when there is none", () => {
    const backend = fakeBackend();
    const t = new Transcoder(h264, backend);
    // iPad (A16), iPadOS 27.0: a 1632x2176 picture of the 1640x2360 screen
    const trailer = Buffer.from('0660088000000300000668093803', 'hex');
    const slice = Buffer.concat([Buffer.from([0x02, 0x01, 0xd0, 0x11]), trailer]);
    t.push({nals: [Buffer.from([0x40, 1]), slice], isKeyFrame: true, timestamp: 0});
    t.push({nals: [Buffer.from([0x02, 0x01, 0xd0, 0x11, 0x22])], isKeyFrame: false, timestamp: 400});
    assert.deepStrictEqual(
      backend.pushes.map((p) => p.picture),
      [
        [1632, 2176],
        [0, 0],
      ],
    );
  });

  it('rebases at 24 kHz by default and rejects a bad videoClockRate', () => {
    const backend = fakeBackend();
    const t = new Transcoder(h264, backend);
    t.push({nals: [Buffer.from([1])], isKeyFrame: true, timestamp: 1000});
    t.push({nals: [Buffer.from([2])], isKeyFrame: false, timestamp: 1400});
    assert.deepStrictEqual(
      backend.pushes.map((p) => p.ts),
      [0, 16_667],
    );
    for (const videoClockRate of [0, -1, NaN, Infinity]) {
      assert.throws(() => new Transcoder({...h264, videoClockRate}, fakeBackend()), RangeError);
    }
  });

  it('assigns monotonically increasing sequence numbers to h264 units', async () => {
    const backend = fakeBackend();
    const t = new Transcoder(h264, backend);
    backend.emit({data: Buffer.from('idr'), isKeyFrame: true, timestampMicros: 10});
    backend.emit({data: Buffer.from('p'), timestampMicros: 20});
    const seen = [];
    for await (const u of t.units()) {
      seen.push(u);
      if (seen.length === 2) {
        break;
      }
    }
    assert.deepStrictEqual(
      (seen as VideoAccessUnit[]).map((u) => [u.track, u.sequence, u.isKeyFrame]),
      [
        ['video', 0, true],
        ['video', 1, false],
      ],
    );
    await t.close();
  });

  it('emits plain JpegFrame objects for mjpeg', async () => {
    const backend = fakeBackend();
    const t = new Transcoder(mjpeg, backend);
    backend.emit({data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), timestampMicros: 7});
    const {value} = await t.units().next();
    assert.deepStrictEqual(Object.keys(value as object).sort(), ['data', 'sequence', 'timestampMicros']);
    await t.close();
  });

  it('ends pending iterators on close and ignores later pushes', async () => {
    const backend = fakeBackend();
    const t = new Transcoder(mjpeg, backend);
    const pending = t.units().next();
    await t.close();
    assert.strictEqual((await pending).done, true);
    t.push({nals: [Buffer.alloc(1)], isKeyFrame: true, timestamp: 0});
    assert.strictEqual(backend.pushes.length, 0);
    assert.ok(backend.closed);
    await t.close();
  });

  it('rejects a second concurrent consumer', async () => {
    const t = new Transcoder(mjpeg, fakeBackend());
    const first = t.units().next();
    await assert.rejects(t.units().next(), MediaProxyOptionError);
    await t.close();
    await first;
  });

  it('surfaces native errors through units() with their typed class', async () => {
    const backend = fakeBackend();
    const t = new Transcoder(h264, backend);
    backend.fail(Object.assign(new Error('no encoder'), {name: 'MediaProxyEncoderUnavailableError'}));
    await assert.rejects(t.units().next(), MediaProxyEncoderUnavailableError);
  });

  it('requests a fresh keyframe when the h264 queue overflows, then resyncs on an IDR', async () => {
    const backend = fakeBackend();
    const t = new Transcoder(h264, backend);
    for (let i = 0; i < 70; i++) {
      backend.emit({data: Buffer.from([i]), isKeyFrame: false, timestampMicros: i});
    }
    assert.strictEqual(backend.keyFrameRequests, 1);
    backend.emit({data: Buffer.from('p'), timestampMicros: 100});
    backend.emit({data: Buffer.from('idr'), isKeyFrame: true, timestampMicros: 101});
    const {value} = await t.units().next();
    assert.strictEqual((value as {isKeyFrame: boolean}).isKeyFrame, true);
    await t.close();
  });
});

const au = (ts: number, isKeyFrame = false): NalAccessUnit => ({nals: [Buffer.from([ts])], isKeyFrame, timestamp: ts});

/** Source that yields `items`, then blocks on an idle read; `return()` is recorded but never unblocks it. */
function idleSource(items: NalAccessUnit[], opts: {returnUnblocks?: boolean} = {}) {
  let index = 0;
  let unblock: () => void = () => {};
  const state = {returned: false};
  const iterator: AsyncIterableIterator<NalAccessUnit> = {
    [Symbol.asyncIterator]: () => iterator,
    async next() {
      if (index < items.length) {
        return {value: items[index++], done: false};
      }
      await new Promise<void>((resolve) => (unblock = resolve));
      return {value: undefined, done: true};
    },
    async return() {
      state.returned = true;
      if (opts.returnUnblocks) {
        unblock();
      }
      return {value: undefined, done: true};
    },
  };
  return {iterator, state};
}

const settlesWithin = (promise: Promise<unknown>, ms = 1000) =>
  Promise.race([promise.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);

describe('Transcoder.requestKeyFrame()', () => {
  it('forwards to the native handle for h264', () => {
    const backend = fakeBackend();
    const t = new Transcoder(h264, backend);
    t.requestKeyFrame();
    t.requestKeyFrame();
    assert.strictEqual(backend.keyFrameRequests, 2);
  });

  it('is a no-op after close()', async () => {
    const backend = fakeBackend();
    const t = new Transcoder(h264, backend);
    await t.close();
    t.requestKeyFrame();
    assert.strictEqual(backend.keyFrameRequests, 0);
  });

  it('is a no-op after end()', async () => {
    const backend = fakeBackend();
    const t = new Transcoder(h264, backend);
    await t.end();
    t.requestKeyFrame();
    assert.strictEqual(backend.keyFrameRequests, 0);
  });

  it('is a no-op for mjpeg, where every frame is standalone', () => {
    const backend = fakeBackend();
    new Transcoder(mjpeg, backend).requestKeyFrame();
    assert.strictEqual(backend.keyFrameRequests, 0);
  });
});

describe('crop and rotation options', () => {
  it('hand the visible size and the initial rotation to the native side', () => {
    const backend = fakeBackend();
    new Transcoder({...mjpeg, crop: {width: 1620, height: 2160}, rotation: 270}, backend);
    assert.deepStrictEqual(
      [backend.config?.cropWidth, backend.config?.cropHeight, backend.config?.rotation],
      [1620, 2160, 270],
    );
  });

  for (const [name, crop] of Object.entries({
    'a zero side': {width: 0, height: 100},
    'a negative side': {width: 100, height: -2},
    'an odd side': {width: 101, height: 100},
    'a fractional side': {width: 100.5, height: 100},
    'a non-finite side': {width: Infinity, height: 100},
  })) {
    it(`rejects a crop with ${name}`, () => {
      assert.throws(() => resolveOptions({...h264, crop}), RangeError);
    });
  }

  it('rejects a rotation that is not a quarter turn', () => {
    for (const rotation of [45, 360, -90, 1.5, Number.NaN, '90']) {
      assert.throws(() => resolveOptions({...mjpeg, rotation: rotation as never}), RangeError);
    }
  });
});

describe('Transcoder.setRotation()', () => {
  it('forwards each quarter turn to the native handle', () => {
    const backend = fakeBackend();
    const t = new Transcoder(h264, backend);
    for (const degrees of [90, 180, 270, 0] as const) {
      t.setRotation(degrees);
    }
    assert.deepStrictEqual(backend.rotations, [90, 180, 270, 0]);
  });

  it('works for mjpeg too', () => {
    const backend = fakeBackend();
    new Transcoder(mjpeg, backend).setRotation(90);
    assert.deepStrictEqual(backend.rotations, [90]);
  });

  it('rejects anything else, without reaching the native side', () => {
    const backend = fakeBackend();
    const t = new Transcoder(h264, backend);
    assert.throws(() => t.setRotation(45 as never), RangeError);
    assert.deepStrictEqual(backend.rotations, []);
  });

  it('is a no-op after close() and after end()', async () => {
    const closed = fakeBackend();
    const a = new Transcoder(h264, closed);
    await a.close();
    a.setRotation(90);
    const ended = fakeBackend();
    const b = new Transcoder(h264, ended);
    await b.end();
    b.setRotation(90);
    assert.deepStrictEqual([closed.rotations, ended.rotations], [[], []]);
  });
});

describe('Transcoder.end() / close()', () => {
  it('end() delivers units flushed by the pipeline, close() discards them', async () => {
    for (const [method, expected] of [
      ['end', 2],
      ['close', 0],
    ] as const) {
      const backend = fakeBackend({echo: true, flushOnClose: true});
      const t = new Transcoder<JpegFrame>(mjpeg, backend);
      t.push(au(1));
      await (method === 'end' ? t.end() : t.close());
      const seen: JpegFrame[] = [];
      for await (const u of t.units()) {
        seen.push(u);
      }
      assert.strictEqual(seen.length, expected, method);
    }
  });
});

describe('pipeThrough() / transcode()', () => {
  it('yields every unit of a finite source, including ones not yet consumed when it ends', async () => {
    const t = new Transcoder(mjpeg, fakeBackend({echo: true}));
    async function* source() {
      yield au(0, true);
      yield au(3000);
      yield au(6000);
    }
    const seen = [];
    for await (const u of pipeThrough(t, source())) {
      seen.push(u.sequence);
    }
    assert.deepStrictEqual(seen, [0, 1, 2]);
  });

  it('includes units flushed on source end', async () => {
    const t = new Transcoder(mjpeg, fakeBackend({echo: true, flushOnClose: true}));
    async function* source() {
      yield au(0, true);
    }
    const seen = [];
    for await (const u of pipeThrough(t, source())) {
      seen.push(u.sequence);
    }
    assert.deepStrictEqual(seen, [0, 1]);
  });

  it('does not hang when aborted while the source is idle, and asks the source to stop', async () => {
    const backend = fakeBackend({echo: true});
    const t = new Transcoder(mjpeg, backend);
    const {iterator, state} = idleSource([au(0, true)]);
    const controller = new AbortController();
    const consume = (async () => {
      for await (const _ of pipeThrough(t, {[Symbol.asyncIterator]: () => iterator}, controller.signal)) {
        controller.abort();
      }
    })();
    assert.ok(await settlesWithin(consume), 'consumer finished');
    assert.ok(state.returned, 'source return() was called');
    assert.ok(backend.closed);
  });

  it('stops the source when the consumer breaks early', async () => {
    const t = new Transcoder(mjpeg, fakeBackend({echo: true}));
    const {iterator, state} = idleSource([au(0, true), au(3000)]);
    const consume = (async () => {
      for await (const _ of pipeThrough(t, {[Symbol.asyncIterator]: () => iterator})) {
        break;
      }
    })();
    assert.ok(await settlesWithin(consume));
    assert.ok(state.returned);
  });

  it('yields what was produced, then throws the source error', async () => {
    const t = new Transcoder(mjpeg, fakeBackend({echo: true}));
    async function* source() {
      yield au(0, true);
      throw new Error('device went away');
    }
    const seen: number[] = [];
    await assert.rejects(async () => {
      for await (const u of pipeThrough(t, source())) {
        seen.push(u.sequence);
      }
    }, /device went away/);
    assert.deepStrictEqual(seen, [0]);
  });

  it('fails the consumer, without an unhandled rejection, when native close rejects', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      const t = new Transcoder(mjpeg, fakeBackend({failClose: true}));
      async function* empty(): AsyncGenerator<NalAccessUnit> {}
      await assert.rejects(async () => {
        for await (const _ of pipeThrough(t, empty())) {
          // no units expected
        }
      }, /close failed/);
      await new Promise((r) => setImmediate(r));
      assert.deepStrictEqual(unhandled, []);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('close() after end() still stops consumers and discards buffered output', async () => {
    const backend = fakeBackend();
    const t = new Transcoder(mjpeg, backend);
    backend.emit({data: Buffer.from('a')});
    await t.end();
    await t.close();
    assert.strictEqual((await t.units().next()).done, true);
  });

  it('close() while end() is still flushing releases a pending consumer', async () => {
    let finishClose!: () => void;
    const backend = fakeBackend();
    const create = backend.createTranscoder.bind(backend);
    backend.createTranscoder = (config, onUnit, onError) => {
      const handle = create(config, onUnit, onError);
      handle.close = () => new Promise<void>((r) => (finishClose = r));
      return handle;
    };
    const t = new Transcoder(mjpeg, backend);
    const next = t.units().next();
    const ending = t.end();
    const closing = t.close();
    assert.ok(await settlesWithin(next.then(() => true)), 'consumer released');
    assert.strictEqual((await next).done, true);
    finishClose();
    await Promise.all([ending, closing]);
  });

  it('end() rejects and fails pending consumers when native close rejects', async () => {
    const t = new Transcoder(mjpeg, fakeBackend({failClose: true}));
    const next = t.units().next();
    await assert.rejects(t.end(), /close failed/);
    await assert.rejects(next, /close failed/);
  });

  it('runs the source cleanup when push() throws', async () => {
    const t = new Transcoder(mjpeg, fakeBackend({failPush: true}));
    let cleaned = false;
    async function* source() {
      try {
        yield au(0, true);
        yield au(3000);
      } finally {
        cleaned = true;
      }
    }
    await assert.rejects(async () => {
      for await (const _ of pipeThrough(t, source())) {
        // no units expected
      }
    }, /push failed/);
    await new Promise((r) => setImmediate(r));
    assert.ok(cleaned, 'source finally ran');
  });

  it('closes the transcoder when the source iterator cannot be created', async () => {
    const backend = fakeBackend();
    const t = new Transcoder(mjpeg, backend);
    const source: AsyncIterable<NalAccessUnit> = {
      [Symbol.asyncIterator]: () => {
        throw new Error('cannot open');
      },
    };
    await assert.rejects(pipeThrough(t, source).next(), /cannot open/);
    assert.ok(backend.closed);
  });

  it('still releases the source when native close rejects on early exit', async () => {
    const t = new Transcoder(mjpeg, fakeBackend({echo: true, failClose: true}));
    const {iterator, state} = idleSource([au(0, true), au(3000)]);
    await assert.rejects(async () => {
      for await (const _ of pipeThrough(t, {[Symbol.asyncIterator]: () => iterator})) {
        break;
      }
    }, /close failed/);
    assert.ok(state.returned, 'source return() was called');
  });

  it('re-types a native "no encoder" failure when the transcoder is created', () => {
    const backend = fakeBackend();
    backend.createTranscoder = () => {
      throw Object.assign(new Error('no encoder'), {name: 'MediaProxyEncoderUnavailableError'});
    };
    assert.throws(() => new Transcoder(h264, backend), MediaProxyEncoderUnavailableError);
  });
});

const audioAu = (ts: number, receivedAt?: number): AudioAccessUnit => ({
  data: Buffer.from([ts & 0xff]),
  timestamp: ts,
  receivedAt,
});
const withAudio: TranscoderOptions = {codec: 'h264', audio: true};

describe('Transcoder audio', () => {
  it('needs the audio option', () => {
    const t = new Transcoder(h264, fakeBackend());
    assert.throws(() => t.pushAudio(audioAu(0)), MediaProxyOptionError);
  });

  it('hands the native side the config and scales the 48 kHz clock to microseconds', () => {
    const backend = fakeBackend();
    const t = new Transcoder(withAudio, backend);
    assert.ok(backend.config?.audio);
    t.pushAudio(audioAu(1000, 0));
    t.pushAudio(audioAu(1480, 10));
    assert.deepStrictEqual(
      backend.audioPushes.map((p) => p.ts),
      [0, 10_000],
    );
  });

  it('offsets each track by when it first arrived relative to the first unit overall', () => {
    const backend = fakeBackend();
    const t = new Transcoder({...withAudio, videoClockRate: 90_000}, backend);
    t.pushAudio(audioAu(0, 1000));
    t.push({...au(90_000, true), receivedAt: 1040});
    t.push({...au(90_000 + 3000), receivedAt: 1073});
    t.pushAudio(audioAu(480, 1010));
    assert.deepStrictEqual(
      backend.pushes.map((p) => p.ts),
      [40_000, 73_333],
    );
    assert.deepStrictEqual(
      backend.audioPushes.map((p) => p.ts),
      [0, 10_000],
    );
  });

  it('numbers video and audio units separately and tells them apart', async () => {
    const backend = fakeBackend();
    const t = new Transcoder(withAudio, backend);
    backend.emit({data: Buffer.from('idr'), isKeyFrame: true, timestampMicros: 0});
    backend.emit({data: Buffer.from('a0'), isKeyFrame: true, timestampMicros: 5, audio: true});
    backend.emit({data: Buffer.from('a1'), isKeyFrame: true, timestampMicros: 26, audio: true});
    backend.emit({data: Buffer.from('p'), timestampMicros: 16});
    const seen: VideoAccessUnit[] = [];
    for await (const u of t.units()) {
      seen.push(u as VideoAccessUnit);
      if (seen.length === 4) {
        break;
      }
    }
    assert.deepStrictEqual(
      seen.map((u) => [u.track, u.sequence]),
      [
        ['video', 0],
        ['audio', 0],
        ['audio', 1],
        ['video', 1],
      ],
    );
    await t.close();
  });

  it('keeps audio through a video overflow, and audio does not end the resync', async () => {
    const backend = fakeBackend();
    const t = new Transcoder(withAudio, backend);
    for (let i = 0; i < 600; i++) {
      backend.emit({data: Buffer.from('p'), timestampMicros: i});
    }
    assert.strictEqual(backend.keyFrameRequests, 1);
    backend.emit({data: Buffer.from('a'), isKeyFrame: true, timestampMicros: 90, audio: true});
    backend.emit({data: Buffer.from('p'), timestampMicros: 91});
    backend.emit({data: Buffer.from('idr'), isKeyFrame: true, timestampMicros: 92});
    await t.end();
    const seen: VideoAccessUnit[] = [];
    for await (const u of t.units()) {
      seen.push(u as VideoAccessUnit);
    }
    assert.deepStrictEqual(
      seen.map((u) => u.track),
      ['audio', 'video'],
    );
    assert.ok(seen[1].isKeyFrame);
  });
});

describe('Transcoder audio buffered before a video overflow', () => {
  it('survives the overflow eviction', async () => {
    const backend = fakeBackend();
    const t = new Transcoder(withAudio, backend);
    backend.emit({data: Buffer.from('a'), isKeyFrame: true, timestampMicros: 0, audio: true});
    for (let i = 0; i < 600; i++) {
      backend.emit({data: Buffer.from('p'), timestampMicros: i + 1});
    }
    assert.strictEqual(backend.keyFrameRequests, 1);
    backend.emit({data: Buffer.from('idr'), isKeyFrame: true, timestampMicros: 700});
    await t.end();
    const tracks = [];
    for await (const u of t.units()) {
      tracks.push((u as VideoAccessUnit).track);
    }
    assert.deepStrictEqual(tracks, ['audio', 'video']);
  });

  it('does not request a key frame when only audio overflows', async () => {
    const backend = fakeBackend();
    const t = new Transcoder(withAudio, backend);
    for (let i = 0; i < 600; i++) {
      backend.emit({data: Buffer.from('a'), isKeyFrame: true, timestampMicros: i, audio: true});
    }
    assert.strictEqual(backend.keyFrameRequests, 0);
    await t.close();
  });
});

describe('transcode() with an audio source', () => {
  async function* audioSource(...items: AudioAccessUnit[]) {
    yield* items;
  }

  it('requires audio: true', async () => {
    const source = async function* () {
      yield au(0, true);
    };
    for (const opts of [{codec: 'h264'}, {codec: 'mjpeg'}] as const) {
      await assert.rejects(
        transcode(source(), opts as never, undefined, audioSource(audioAu(0))).next(),
        MediaProxyOptionError,
      );
    }
  });

  it('pushes both sources and stops the audio when the video ends', async () => {
    const backend = fakeBackend({echo: true});
    const t = new Transcoder(withAudio, backend);
    const idleAudio = idleAudioSource([audioAu(0), audioAu(480)]);
    async function* video() {
      yield au(0, true);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const seen = [];
    for await (const u of pipeThrough(t, video(), undefined, {[Symbol.asyncIterator]: () => idleAudio.iterator})) {
      seen.push(u);
    }
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(backend.audioPushes.length, 2);
    assert.ok(idleAudio.state.returned, 'audio return() was called');
  });

  it('fails the stream, after what was produced, when the audio source throws', async () => {
    const t = new Transcoder(withAudio, fakeBackend({echo: true}));
    async function* video() {
      yield au(0, true);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    const audio: AsyncIterable<AudioAccessUnit> = {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          throw new Error('audio went away');
        },
      }),
    };
    const seen = [];
    await assert.rejects(async () => {
      for await (const u of pipeThrough(t, video(), undefined, audio)) {
        seen.push(u);
      }
    }, /audio went away/);
    assert.strictEqual(seen.length, 1);
  });

  it('reports an audio failure although the video read never settles', async () => {
    const t = new Transcoder(withAudio, fakeBackend({echo: true}));
    const video: AsyncIterable<NalAccessUnit> = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise<IteratorResult<NalAccessUnit>>(() => {}),
        return: async () => ({value: undefined, done: true}),
      }),
    };
    const audio: AsyncIterable<AudioAccessUnit> = {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          throw new Error('audio went away');
        },
      }),
    };
    await assert.rejects(async () => {
      for await (const _ of pipeThrough(t, video, undefined, audio)) {
        // drain
      }
    }, /audio went away/);
  });
});

/** Audio source that yields `items`, then blocks on an idle read that `return()` does not unblock. */
function idleAudioSource(items: AudioAccessUnit[]) {
  let index = 0;
  const state = {returned: false};
  const iterator: AsyncIterableIterator<AudioAccessUnit> = {
    [Symbol.asyncIterator]: () => iterator,
    async next() {
      if (index < items.length) {
        return {value: items[index++], done: false};
      }
      return new Promise<IteratorResult<AudioAccessUnit>>(() => {});
    },
    async return() {
      state.returned = true;
      return {value: undefined, done: true};
    },
  };
  return {iterator, state};
}
