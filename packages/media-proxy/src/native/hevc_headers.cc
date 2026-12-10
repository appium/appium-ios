#include "hevc_headers.h"

#include <algorithm>
#include <utility>

extern "C" {
#include <libavutil/mem.h>
}

#include "annexb.h"
#include "ffmpeg_util.h"

namespace media_proxy {

bool HevcHeaders::Track(const std::vector<uint8_t>& accessUnit) {
  constexpr size_t kMaxParameterBytes = size_t{256} * 1024;
  // HEVC permits up to 16 VPS, 16 SPS and 64 PPS IDs. Leave space for changes to sets with the same ID.
  constexpr size_t kMaxParameterSets = 128;
  bool hasPicture = false;
  ForEachAnnexBNal(accessUnit.data(), accessUnit.size(), [&](const uint8_t* payload, const uint8_t* limit) {
    const auto length = static_cast<size_t>(limit - payload);
    if (length < 2) {
      return;
    }
    const int type = (*payload >> 1) & 0x3f;
    hasPicture = hasPicture || type < 32;
    if (type < 32 || type > 34 || length + kAnnexBStartCode.size() > kMaxParameterBytes) {
      return;
    }
    std::vector<uint8_t> set(kAnnexBStartCode.begin(), kAnnexBStartCode.end());
    set.insert(set.end(), payload, limit);
    // Reissued sets go last so the most recently seen value for an ID is active after replay.
    const auto existing = std::find(sets_.begin(), sets_.end(), set);
    if (existing != sets_.end()) {
      size_ -= existing->size();
      sets_.erase(existing);
    }
    size_ += set.size();
    sets_.push_back(std::move(set));
    while (size_ > kMaxParameterBytes || sets_.size() > kMaxParameterSets) {
      size_ -= sets_.front().size();
      sets_.pop_front();
    }
  });
  return hasPicture;
}

void HevcHeaders::Apply(AVCodecContext& decoder) const {
  if (size_ == 0) {
    return;
  }
  decoder.extradata = static_cast<uint8_t*>(av_mallocz(size_ + AV_INPUT_BUFFER_PADDING_SIZE));
  if (decoder.extradata == nullptr) {
    throw Fatal("Could not allocate HEVC parameter data", AVERROR(ENOMEM));
  }
  decoder.extradata_size = static_cast<int>(size_);
  auto* output = decoder.extradata;
  // Replay dependencies before their users even if a set was reissued out of order.
  for (int type = 32; type <= 34; ++type) {
    for (const auto& set : sets_) {
      if (((set[kAnnexBStartCode.size()] >> 1) & 0x3f) == type) {
        output = std::copy(set.begin(), set.end(), output);
      }
    }
  }
}

}  // namespace media_proxy
