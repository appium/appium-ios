/** Per-picture size metadata, the same shape as remotexpc's `PictureSize` (structural, no dependency on it). */
export interface PictureSizeInfo {
  codedWidth: number;
  codedHeight: number;
  displayWidth?: number;
  displayHeight?: number;
}

/**
 * One native HEVC access unit as produced by `appium-ios-remotexpc`'s `ScreenStreamCapture`
 * (structural, so this package has no dependency on it): bare NAL units, no start codes.
 */
export interface NalAccessUnit {
  nals: Buffer[];
  isKeyFrame: boolean;
  /** Raw 32-bit RTP media-clock timestamp (24 kHz on the device, see `videoClockRate`). */
  timestamp: number;
  /** `performance.now()` when the unit arrived; aligns video with audio. Defaults to the push time. */
  receivedAt?: number;
  /**
   * Size the device coded this picture at, as `appium-ios-remotexpc` reports it in `VideoAccessUnit.size` when the
   * version in use provides it. A size smaller than the frame means the device scaled the screen into the frame's
   * top-left part. Without it, the size is read from the trailer the device appends to the last slice, if present.
   */
  size?: PictureSizeInfo;
}

/**
 * One native AAC-ELD access unit as produced by `appium-ios-remotexpc`'s `AudioStreamCapture`
 * (structural): 480 samples (10 ms) of 48 kHz stereo.
 */
export interface AudioAccessUnit {
  data: Buffer;
  /** Raw 32-bit RTP media-clock timestamp (48 kHz). */
  timestamp: number;
  /** `performance.now()` when the unit arrived; aligns audio with video. Defaults to the push time. */
  receivedAt?: number;
}

/** Mirrors coresim's `VideoStreamOptions` (minus `displayId`/`codec`/`audio`). */
export interface VideoStreamOptions {
  /**
   * Max frames/sec — the input is variable-rate, so this is an upper bound, not a guarantee.
   * Must be a finite number >= 1. Defaults to 60.
   */
  fps?: number;
  /** Target average bitrate, in bits/sec. Defaults to 4,000,000 (4 Mbps). */
  bitrate?: number;
}

/** Mirrors coresim's `JpegStreamOptions` (minus `displayId`). */
export interface JpegStreamOptions {
  /** Max frames/sec; must be a finite number >= 1. Defaults to 60. */
  fps?: number;
  /** JPEG quality as a percentage, 0 (smallest) to 100 (largest). Defaults to 80. */
  quality?: number;
  /** Frame scale as a percentage of the source, greater than 0 and at most 100. Defaults to 100. */
  scale?: number;
}

/** Input-side options shared by both outputs (not part of coresim's, which has no RTP input). */
export interface InputOptions {
  /**
   * Clock rate in Hz of the RTP timestamps in the pushed `NalAccessUnit`s. Defaults to 24,000, which is what the
   * device's screen stream uses (400 ticks per frame at 60 fps).
   */
  videoClockRate?: number;
  /**
   * The visible part of the decoded picture, in pixels, taken from its top-left corner; the whole picture by
   * default. The device pads its stream to a multiple of 16 with black (1632x2176 for a 1620x2160 display), so
   * pass the display's size from CoreDevice's `getDisplayInfo()`. Both sides must be positive even integers.
   */
  crop?: {width: number; height: number};
  /**
   * Clockwise degrees (0, 90, 180 or 270) that make the decoded picture upright, 0 by default. The device
   * always streams the display's native orientation, so a landscape UI arrives turned. Change it while
   * streaming with `Transcoder.setRotation()`.
   */
  rotation?: Rotation;
}

/** Clockwise degrees that make a picture upright. */
export type Rotation = 0 | 90 | 180 | 270;

export interface H264Options extends VideoStreamOptions, InputOptions {
  codec: 'h264';
  /**
   * Also transcode the device audio (AAC-ELD, fed through `pushAudio()` or the `audioSource` of
   * `transcode()`) to ADTS-framed AAC-LC units interleaved into `units()`, like coresim. Defaults to false.
   */
  audio?: boolean;
  /**
   * `AudioSpecificConfig` of the pushed audio. Defaults to the device's stream, which must be given
   * its true 480-sample frame length (remotexpc's `AudioStreamCapture.format.audioSpecificConfig`).
   */
  audioSpecificConfig?: Buffer;
}

export interface MjpegOptions extends JpegStreamOptions, InputOptions {
  codec: 'mjpeg';
}

export type TranscoderOptions = H264Options | MjpegOptions;

/**
 * One H.264 unit; same shape as coresim's `VideoAccessUnit` (video track only). Annex-B, 4-byte
 * start codes; a keyframe carries SPS/PPS inline, so it is self-decodable alone.
 */
export interface VideoAccessUnit {
  track: 'video' | 'audio';
  data: Buffer;
  /** Always true for audio: every ADTS unit decodes on its own. */
  isKeyFrame: boolean;
  /** Monotonically increasing per track, starting at 0. */
  sequence: number;
  /** Microseconds since the stream started, on one clock shared by both tracks. */
  timestampMicros: number;
}

/** One standalone JPEG; same shape as coresim's `JpegFrame`. */
export interface JpegFrame {
  data: Buffer;
  sequence: number;
  timestampMicros: number;
}

/** Raw unit from the native side, before the JS layer assigns `sequence`. */
export interface NativeUnit {
  data: Buffer;
  isKeyFrame: boolean;
  timestampMicros: number;
  /** Set on audio units. */
  audio?: boolean;
}

export interface NativeConfig {
  outputCodec: 'h264' | 'mjpeg';
  fps: number;
  bitrate: number;
  quality: number;
  scale: number;
  audio: boolean;
  audioSpecificConfig: Buffer;
  audioBitratePerChannel: number;
  /** 0 keeps the whole picture. */
  cropWidth: number;
  cropHeight: number;
  rotation: Rotation;
}

export interface NativeTranscoderHandle {
  /**
   * Each chunk is one bare HEVC NAL unit (no start code). `pictureWidth`/`pictureHeight` are the part of the decoded
   * frame that holds the screen (see `NalAccessUnit.size`); 0 or omitted means the whole frame.
   */
  push(
    chunks: Buffer[],
    timestampMicros: number,
    isKeyFrame: boolean,
    pictureWidth?: number,
    pictureHeight?: number,
  ): void;
  /** One AAC-ELD access unit (only with `audio`). */
  pushAudio(data: Buffer, timestampMicros: number): void;
  /** Forces the next H.264 output to be an IDR frame (used to resync after an overflow). */
  requestKeyFrame(): void;
  /** Changes the clockwise rotation that makes the picture upright. */
  setRotation(degrees: Rotation): void;
  /** Flushes pending frames through `onUnit`, releases resources, then resolves (no callbacks after). */
  close(): Promise<void>;
}

export interface NativeModule {
  createTranscoder(
    config: NativeConfig,
    onUnit: (unit: NativeUnit) => void,
    onError: (err: Error) => void,
  ): NativeTranscoderHandle;
  /** Encoder/decoder names, e.g. `['h264_videotoolbox', 'mjpeg']` or `['h264_vaapi', 'mjpeg']`. */
  capabilities(): {decoders: string[]; encoders: string[]};
}
