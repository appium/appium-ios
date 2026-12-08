#pragma once

#include <cstdint>
#include <utility>

#include "ffmpeg_util.h"
#include "hevc_headers.h"
#include "reference_scaler.h"
#include "vaapi.h"

namespace media_proxy {

class HevcDecoder {
 public:
  explicit HevcDecoder(VaapiDevice& device) : device_(device) {}

  void Start(const AVCodec& codec, int threads, bool tryHardware);
  bool Push(const std::vector<uint8_t>& data, int64_t pts, bool keyFrame, int pictureWidth, int pictureHeight);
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
