#pragma once

#include "h264_encoder.h"
#include "vaapi_device.h"

namespace media_proxy {

#ifdef __linux__
// Probe the selected device with a throwaway encoder, caching the result briefly.
void ProbeVaapiEncoder(const H264Params& params, VaapiDevice& device);

// Open an encoder for the requested output size on the pipeline device.
std::unique_ptr<H264Encoder> CreateVaapiEncoder(const H264Params& params, const H264Encoder::Sink& sink,
                                                VaapiDevice& device);
#endif

}  // namespace media_proxy
