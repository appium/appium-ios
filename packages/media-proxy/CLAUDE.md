# CLAUDE.md — @appium/media-proxy

HEVC (remotexpc) → H.264 / MJPEG transcoder in the common coresim/Android format. N-API addon over
an LGPL-only FFmpeg build; TS wrapper under `src/`.

## Commands

- `npm run build` — `tsc -b` (also runs on `npm install` via `prepare`)
- `npm run build:ffmpeg` — builds the pinned LGPL FFmpeg into `third_party/ffmpeg/<platform>-<arch>` (needed before any native build)
- `npm run build:addon` — `node-gyp rebuild` + copies the FFmpeg libs into `build/Release` (picked up by node-gyp-build)
- `npm run build:prebuilds [-- --arch x64]` — prebuildify + bundles the FFmpeg libs into `prebuilds/<platform>-<arch>` (CI)
- `node scripts/bench.mjs clip.h265` — real-time fps/latency/RSS-growth report (use a UI-like clip: OpenH264's screen-content mode is tuned for it and is slower on synthetic test patterns)
- `npm run test:unit` — pure TS, fake native backend, no addon needed
- `npm run test:integration` — needs the addon (`build:addon` first); the checks that decode the output need the `ffmpeg` CLI and skip
  without it (`SKIP_WITHOUT_FFMPEG`, `test/helpers/ffmpeg.ts`), unless `MEDIA_PROXY_TEST_REQUIRE_FFMPEG=1` (CI sets it on Ubuntu)
- `npm run format:cpp:check` / `lint:cpp` — clang-format / clang-tidy over `src/native`

## Layout

- `src/transcoder.ts` — option validation/defaults, `TimestampConverter` (RTP 32-bit unwrap → µs),
  `Transcoder` (takes an injectable `NativeModule`, which is how unit tests run), `transcode()`.
- `src/native.ts` — lazy memoized loader; throws `MediaProxyUnavailableError` (never at import).
- `src/picture-size.ts` — reads the per-picture size trailer the device appends to its slices; `push()` passes it to
  the native side, which scales the decoder's reference pictures in place when the size changes (`reference_scaler.{h,cc}`).
- `src/queue.ts` — bounded queue; on overflow drops until the next keyframe (H.264) like coresim's.
- `src/framing/` — APST (mirrors the Android settings app's streaming-protocol) and MJPEG multipart/HTTP.
- `src/native/` — C++. `audio_pipeline.{h,cc}` is its own worker (AAC-ELD decode → FIFO → native AAC-LC encode → ADTS
  header written by hand; gaps padded with silence, packet times = start of the frame they were encoded from);
  `ffmpeg_util.h` has the shared RAII wrappers. `pipeline.{h,cc}` is pure FFmpeg (worker thread: HEVC decode → swscale → MJPEG encode,
  bounded input queue that drops to the next keyframe); `addon.cc` is the N-API/ThreadSafeFunction wrapper.
  H.264 goes through the `H264Encoder` interface (`h264_encoder.{h,cc}`); `videotoolbox_encoder.cc` (macOS only
  in `binding.gyp`) and `mediafoundation_encoder.cc` (Windows only, synchronous MFTs) call the platform API directly
  because FFmpeg's wrappers add frames of latency. `openh264_encoder.cc` is the software fallback: it `dlopen`s Cisco's
  library from `$MEDIA_PROXY_OPENH264_PATH` (installed by the client, never bundled or downloaded here), so there is no
  link-time dependency; `h264_encoder.cc` tries the backends in order (`vendor/` is third-party: excluded from format/lint). A dropped
  H.264 output unit makes `addon.cc` skip to a forced key frame.
  Native errors set `err.name` to a typed error name; `wrapNativeError` re-types them.
- `scripts/ci/` (CI/build only, never shipped; the package `files` list must not include it): `build-ffmpeg.sh`, `bundle-libs.mjs`, `build-prebuilds.mjs`, `lint-cpp.sh`, `run.mjs` (shared spawn helper).
  Windows builds FFmpeg with MSVC under MSYS2 (arm64: no asm). Everything link-time lives in `binding.gyp` (`ffmpeg_dir`).
- `scripts/install.mjs` — never builds; only notes a missing prebuild (FFmpeg libs can't be built at install time).

## Rules

- `sequence` is assigned in JS; native passes `timestampMicros` (already rebased) through the pipeline.
- Options mirror coresim's `VideoStreamOptions`/`JpegStreamOptions` (names, defaults, `RangeError` rules);
  don't add Android-only options.
- Keep output shapes identical to coresim's `VideoAccessUnit`/`JpegFrame` (video track only).
- Never bundle or link GPL/nonfree FFmpeg components or x264. Only enable the FFmpeg components the pipeline uses.
- JS callbacks are held weakly by the native session; the handle's `callbacks` array owns them (keeps abandoned
  transcoders collectable). Env teardown shuts sessions down via a cleanup hook (releasing a tsfn from a finalizer deadlocks).
- `addon.cc` `Deliver` (thread-safe-function callback) uses raw N-API only: during worker termination calls fail and
  node-addon-api aborts the process building its C++ Error. Never throw or use `Napi::` throwing wrappers there.
- `MEDIA_PROXY_H264_ENCODER=<name>` forces one H.264 backend (tests run each suite per available encoder).
- Bumping OpenH264: replace `src/native/vendor/openh264/*.h`, the README table and `scripts/ci/fetch-openh264.py` together (the C++ ABI is per major.minor).
- `MEDIA_PROXY_FFMPEG_LOG=<av log level>` turns FFmpeg's logging back on (off by default).
- Input is a live stream: never add unbounded buffering or blocking pushes; tests pace their input.
- No dependency on remotexpc or coresim; inputs are structural types.

## Releasing

Released through the repo's lerna flow like `tuntap`/`coresim`: `release.yml` runs `media-proxy-prebuild.yml` when the
package is being published (`PREBUILT` in `scripts/detect-release-packages.mjs`) and merges the artifacts into `prebuilds/`.
Bumping FFmpeg needs the pins in `build-ffmpeg.sh` and `THIRD_PARTY_NOTICES.md` (the source pointer for the LGPL).
`reference_scaler.h` relies on libavcodec internals (when `get_buffer2` runs and that decoder-held reference pictures
can be written in place) and `static_assert`s libavcodec 62.28: any other version fails the build until it is re-checked
with the `picture-size` integration tests.
