#pragma once

#include <array>
#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

namespace media_proxy {

// Typed error name (src/errors.ts) and the Annex-B start code shared by the native sources.
inline constexpr const char* kEncoderUnavailableError = "MediaProxyEncoderUnavailableError";
inline constexpr std::array<uint8_t, 4> kAnnexBStartCode = {0, 0, 0, 1};

struct PipelineConfig {
  std::string outputCodec;  // "h264" | "mjpeg"
  // Doubles: the TS layer accepts fractional values (e.g. fps 29.97, scale 33.3).
  double fps = 60;
  double bitrate = 0;
  double quality = 80;
  double scale = 100;
  // The visible part of the decoded picture, taken from its top-left corner; 0 keeps the whole picture. The device
  // pads its stream to a multiple of 16 with black.
  int cropWidth = 0;
  int cropHeight = 0;
  // Clockwise degrees (0, 90, 180 or 270) that make the decoded picture upright; changeable with SetRotation().
  int rotation = 0;
  // Environment selections captured before the pipeline starts its worker.
  bool vaapiDecode = false;
  std::string vaapiDevice;
  std::optional<std::string> h264Encoder;
};

struct EncodedUnit {
  std::vector<uint8_t> data;
  bool isKeyFrame = false;
  int64_t timestampMicros = 0;
};

// Error names match the typed errors in src/errors.ts.
struct PipelineError {
  std::string name;
  std::string message;
};

// Codecs this build can actually use, probed from the loaded FFmpeg.
struct Capabilities {
  std::vector<std::string> decoders;
  std::vector<std::string> encoders;
};

// HEVC access units in, encoded units out, on a dedicated worker thread. Pure C++/FFmpeg: no N-API.
class Pipeline {
 public:
  static Capabilities Probe(const std::string& vaapiDevice, const std::optional<std::string>& h264Encoder);

  using UnitCallback = std::function<void(EncodedUnit&&)>;
  using ErrorCallback = std::function<void(PipelineError&&)>;
  using DoneCallback = std::function<void()>;

  // Throws PipelineError when the requested encoder/decoder is unavailable. Setting `keyFrameRequested` (from any
  // thread, must outlive the pipeline) makes the H.264 encoder emit a key frame next; it is ignored for MJPEG.
  Pipeline(const PipelineConfig& config, UnitCallback onUnit, ErrorCallback onError,
           std::atomic<bool>& keyFrameRequested);
  ~Pipeline();
  Pipeline(const Pipeline&) = delete;
  Pipeline& operator=(const Pipeline&) = delete;

  // Changes the rotation (see PipelineConfig) from any thread; takes effect with the next frame and, as the picture
  // changes shape, makes the encoder start a new stream with a key frame.
  void SetRotation(int degrees) { rotation_.store(degrees); }

  // One access unit with 4-byte start codes. Non-blocking; overflow drops to the next key frame. `pictureWidth` and
  // `pictureHeight` are the top-left part of the decoded frame that holds the screen, as the device reports it per
  // picture; 0 means the whole frame.
  void Push(std::vector<uint8_t> accessUnit, int64_t timestampMicros, bool isKeyFrame, int pictureWidth = 0,
            int pictureHeight = 0);
  // Drains queued input, flushes the codecs, then calls `onDone` from the worker thread (once).
  void Finish(DoneCallback onDone);

  static constexpr size_t kMaxQueuedUnits = 8;
  // Limit until the backlog behind a (re)opening encoder has drained (start-up, rotation).
  static constexpr size_t kMaxWarmupUnits = 120;

 private:
  struct Input {
    std::vector<uint8_t> data;
    int64_t timestampMicros = 0;
    bool isKeyFrame = false;
    int pictureWidth = 0;
    int pictureHeight = 0;
  };
  class Impl;

  void Run();

  std::mutex mutex_;
  std::condition_variable wake_;
  std::deque<Input> queue_;
  bool awaitingKeyFrame_ = false;
  bool finishing_ = false;
  bool aborting_ = false;
  std::atomic<bool> warm_{false};  // false while an encoder opens and the backlog behind it drains
  std::atomic<int> rotation_;
  DoneCallback onDone_;
  ErrorCallback onError_;
  std::unique_ptr<Impl> impl_;
  std::thread worker_;
};

}  // namespace media_proxy
