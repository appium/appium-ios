#pragma once

#include <cstdint>
#include <utility>

#include "ffmpeg_util.h"
#include "hevc_headers.h"
#include "reference_scaler.h"
#include "vaapi_device.h"

namespace media_proxy {

// Starts in software or tries hardware on the first untagged access unit. If size metadata appears
// during hardware decoding, wait for a keyframe to resume with writable software references.
class HevcDecoder {
 public:
  explicit HevcDecoder(VaapiDevice& device) : device_(device) {}

  // Allocate packet and output buffers and select the initial decode mode.
  void Start(const AVCodec& codec, int threads, bool tryHardware);
  // Submit one access unit. False means it was dropped while waiting for a restart keyframe.
  bool Push(const std::vector<uint8_t>& data, int64_t pts, bool keyFrame, int pictureWidth, int pictureHeight);
  // Signal end of input. True means the caller should drain remaining output with Receive().
  bool Finish();

  // Returns the next decoded picture, or nullptr when the decoder needs more input.
  AVFrame* Receive();
  // Downloads an accepted hardware picture when needed. The returned frame is valid until the next call.
  AVFrame* SoftwareFrame(AVFrame* frame) { return downloader_.SoftwareFrame(frame); }
  [[nodiscard]] std::pair<int, int> ContentSize(const AVFrame& frame) const;

 private:
  enum class Mode : std::uint8_t { Software, TryHardware, Hardware, AwaitingKeyFrame };

  CodecContext Open(bool hardware, const HevcHeaders* headers = nullptr);
  bool PrepareFor(const std::vector<uint8_t>& data, bool keyFrame, bool tagged);

  VaapiDevice& device_;
  const AVCodec* codec_ = nullptr;
  int threads_ = 0;
  Mode mode_ = Mode::Software;
  bool submittedPicture_ = false;
  HevcHeaders headers_;
  // The decoder's get_buffer2 callback points at the scaler, which must outlive the codec context.
  ReferenceScaler referenceScaler_;
  CodecContext decoder_;
  Packet packet_;
  Frame decoded_;
  VaapiFrameDownloader downloader_;
};

}  // namespace media_proxy
