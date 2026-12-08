#pragma once

#include <cstdint>
#include <utility>

#include "ffmpeg_util.h"
#include "hevc_headers.h"
#include "reference_scaler.h"

namespace media_proxy {

class HevcDecoder {
 public:
  void Start(const AVCodec& codec, int threads);
  bool Push(const std::vector<uint8_t>& data, int64_t pts, bool keyFrame, int pictureWidth, int pictureHeight);
  bool Finish();

  // Returns the next decoded picture, or nullptr when the decoder needs more input.
  AVFrame* Receive();
  // Downloads an accepted hardware picture when needed. The returned frame is valid until the next call.
  AVFrame* SoftwareFrame(AVFrame* frame);
  [[nodiscard]] std::pair<int, int> ContentSize(const AVFrame& frame) const;

 private:
  enum class Mode : std::uint8_t { Software, TryHardware, Hardware, AwaitingKeyFrame };

  CodecContext Open(bool hardware, const HevcHeaders* headers = nullptr);
  bool PrepareFor(const std::vector<uint8_t>& data, bool keyFrame, bool tagged);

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
#ifdef __linux__
  Frame downloadBuffer_;
  AVPixelFormat downloadSourceFormat_ = AV_PIX_FMT_NONE;
  Frame downloaded_;
#endif
};

}  // namespace media_proxy
