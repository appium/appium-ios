#pragma once

#include <cstddef>
#include <cstdint>
#include <deque>
#include <vector>

struct AVCodecContext;

namespace media_proxy {

// Bounded history of in-band HEVC parameter sets for restarting a decoder.
class HevcHeaders {
 public:
  // Tracks VPS, SPS and PPS and reports whether the unit contains a coded picture.
  bool Track(const std::vector<uint8_t>& accessUnit);
  // Seeds a fresh decoder before avcodec_open2(). The decoder owns the copied data.
  void Apply(AVCodecContext& decoder) const;

 private:
  std::deque<std::vector<uint8_t>> sets_;
  size_t size_ = 0;
};

}  // namespace media_proxy
