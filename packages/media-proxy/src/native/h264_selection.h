#pragma once

#include "vaapi_device.h"

namespace media_proxy {

// Captures the optional encoder override and owns the device shared by this pipeline's codecs.
struct H264Selection {
  explicit H264Selection(const EncoderOptions& options) : forced(options.forced), device(options.device) {}
  std::optional<std::string> forced;
  VaapiDevice device;
};

}  // namespace media_proxy
