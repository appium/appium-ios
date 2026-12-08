#pragma once

#include "ffmpeg_util.h"
#include "h264_encoder.h"

namespace media_proxy {

// Bounded history of in-band HEVC parameter sets for a potential software decoder restart.
class VaapiHevcHeaders {
 public:
  void Track(const std::vector<uint8_t>& accessUnit);
  void Apply(AVCodecContext& decoder) const;

 private:
  std::deque<std::vector<uint8_t>> sets_;
  size_t size_ = 0;
};

// Enables VA-API on a fresh HEVC context if the build and render device support it.
bool ConfigureVaapiDecoder(AVCodecContext& decoder);

std::unique_ptr<H264Encoder> CreateVaapiEncoder(const H264Params& params, const H264Encoder::Sink& sink);

}  // namespace media_proxy
