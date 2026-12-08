#pragma once

#include "ffmpeg_util.h"
#include "h264_encoder.h"

namespace media_proxy {

// Enables VA-API on a fresh HEVC context if the build and render device support it.
bool ConfigureVaapiDecoder(AVCodecContext& decoder);

// A successful probe is cached for the current explicit device or automatic selection.
void ProbeVaapiEncoder(const H264Params& params);

std::unique_ptr<H264Encoder> CreateVaapiEncoder(const H264Params& params, const H264Encoder::Sink& sink);

}  // namespace media_proxy
