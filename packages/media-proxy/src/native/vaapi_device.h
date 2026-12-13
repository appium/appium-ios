#pragma once

#include <string>
#include <utility>

#include "ffmpeg_util.h"

namespace media_proxy {

// One lazily opened device per pipeline. Each codec keeps its own reference to it.
class VaapiDevice {
 public:
#ifdef __linux__
  explicit VaapiDevice(std::string selection) : selection_(std::move(selection)) {}
  [[nodiscard]] const std::string& Selection() const { return selection_; }
  [[nodiscard]] bool IsOpen() const { return device_ != nullptr; }
  // Opens the selected device on demand. The caller owns the returned FFmpeg buffer reference.
  AVBufferRef* NewRef();
  // Attach a device reference and format selector to a fresh codec context. False requests software decoding.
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

// Keeps a reusable software buffer and a cropped view for hardware frame downloads.
class VaapiFrameDownloader {
 public:
#ifdef __linux__
  // Returns a software picture valid until the next call. Software inputs pass through directly.
  AVFrame* SoftwareFrame(AVFrame* frame);

 private:
  Frame downloadBuffer_;
  AVPixelFormat downloadSourceFormat_ = AV_PIX_FMT_NONE;
  Frame downloaded_;
#else
  AVFrame* SoftwareFrame(AVFrame* frame) { return frame; }
#endif
};

}  // namespace media_proxy
