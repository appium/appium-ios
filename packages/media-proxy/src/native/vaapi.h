#pragma once

#include <string>
#include <utility>

#include "ffmpeg_util.h"
#include "h264_encoder.h"

namespace media_proxy {

// One lazily opened device per pipeline. Each codec keeps its own reference to it.
class VaapiDevice {
 public:
#ifdef __linux__
  explicit VaapiDevice(std::string selection) : selection_(std::move(selection)) {}
  [[nodiscard]] const std::string& Selection() const { return selection_; }
  AVBufferRef* NewRef();
  bool ConfigureDecoder(AVCodecContext& decoder);

 private:
  struct DeviceDeleter {
    void operator()(AVBufferRef* ref) const { av_buffer_unref(&ref); }
  };
  std::string selection_;
  std::unique_ptr<AVBufferRef, DeviceDeleter> device_;
#else
  explicit VaapiDevice(const std::string& /*selection*/) {}
  bool ConfigureDecoder(AVCodecContext& /*decoder*/) { return false; }
#endif
};

class VaapiFrameDownloader {
 public:
#ifdef __linux__
  AVFrame* SoftwareFrame(AVFrame* frame);

 private:
  Frame downloadBuffer_;
  AVPixelFormat downloadSourceFormat_ = AV_PIX_FMT_NONE;
  Frame downloaded_;
#else
  AVFrame* SoftwareFrame(AVFrame* frame) { return frame; }
#endif
};

#ifdef __linux__
// A successful probe is cached for the current explicit device or automatic selection.
void ProbeVaapiEncoder(const H264Params& params, VaapiDevice& device);

std::unique_ptr<H264Encoder> CreateVaapiEncoder(const H264Params& params, const H264Encoder::Sink& sink,
                                                VaapiDevice& device);
#endif

}  // namespace media_proxy
