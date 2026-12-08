#include "hevc_decoder.h"

#include <algorithm>
#include <cstdlib>
#include <string_view>

#ifdef __linux__
extern "C" {
#include <libavutil/hwcontext.h>
}
#include "vaapi.h"
#endif

namespace media_proxy {

void HevcDecoder::Start(const AVCodec& codec, int threads) {
  codec_ = &codec;
  threads_ = threads;
  packet_.reset(av_packet_alloc());
  decoded_.reset(av_frame_alloc());
  if (!packet_ || !decoded_) {
    throw Fatal("Could not allocate HEVC decoder buffers", AVERROR(ENOMEM));
  }
#ifdef __linux__
  const char* enabled = std::getenv("MEDIA_PROXY_VAAPI_DECODE");
  if (enabled != nullptr && std::string_view(enabled) == "1") {
    // The first access unit tells us whether this stream already needs the software reference scaler.
    mode_ = Mode::TryHardware;
    return;
  }
#endif
  decoder_ = Open(false);
}

CodecContext HevcDecoder::Open(bool hardware, const HevcHeaders* headers) {
  CodecContext ctx(avcodec_alloc_context3(codec_));
  if (!ctx) {
    throw Fatal("Could not allocate the HEVC decoder", AVERROR(ENOMEM));
  }
  ctx->flags |= AV_CODEC_FLAG_LOW_DELAY;
  ctx->thread_type = FF_THREAD_SLICE;
  ctx->thread_count = threads_;
#ifdef __linux__
  if (hardware && !ConfigureVaapiDecoder(*ctx)) {
    return {};
  }
#endif
  if (headers != nullptr) {
    headers->Apply(*ctx);
  }
  referenceScaler_.Attach(ctx.get());
  if (const int ret = avcodec_open2(ctx.get(), codec_, nullptr); ret < 0) {
    if (hardware) {
      av_log(ctx.get(), AV_LOG_VERBOSE, "Could not open the VA-API HEVC decoder: %d\n", ret);
      return {};
    }
    throw Fatal("Could not open the HEVC decoder", ret);
  }
  return ctx;
}

bool HevcDecoder::PrepareFor(const std::vector<uint8_t>& data, bool keyFrame, bool tagged) {
  if (mode_ == Mode::TryHardware) {
    if (!tagged) {
      decoder_ = Open(true);
    }
    if (!decoder_) {
      decoder_ = Open(false);
      mode_ = Mode::Software;
    } else {
      mode_ = Mode::Hardware;
    }
  }
  if (mode_ == Mode::Software) {
    return true;
  }

  const bool hasPicture = headers_.Track(data);
  if (mode_ == Mode::Hardware && !tagged) {
    submittedPicture_ = submittedPicture_ || hasPicture;
    return true;
  }
  // Never change get_format or hw_device_ctx on an open context. Before the first VCL, the cached
  // parameter sets are enough to restart immediately. Otherwise wait for a new random-access picture.
  if (submittedPicture_ && !keyFrame) {
    mode_ = Mode::AwaitingKeyFrame;
    return false;
  }
  decoder_ = Open(false, &headers_);
  referenceScaler_.Prune();
  headers_ = {};
  mode_ = Mode::Software;
  return true;
}

bool HevcDecoder::Push(const std::vector<uint8_t>& data, int64_t pts, bool keyFrame, int pictureWidth,
                       int pictureHeight) {
  if (!PrepareFor(data, keyFrame, pictureWidth > 0 && pictureHeight > 0)) {
    return false;
  }
  // IDR pictures don't predict from prior pictures. RASL pictures can, and are not marked as key frames.
  if (!keyFrame) {
    referenceScaler_.Fit(pictureWidth, pictureHeight);
  }
  if (const int ret = av_new_packet(packet_.get(), static_cast<int>(data.size())); ret < 0) {
    throw Fatal("Could not allocate a packet", ret);
  }
  packet_->opaque = ReferenceScaler::SizeTag(pictureWidth, pictureHeight);
  std::copy(data.begin(), data.end(), packet_->data);
  packet_->pts = pts;
  packet_->dts = pts;
  const int ret = avcodec_send_packet(decoder_.get(), packet_.get());
  av_packet_unref(packet_.get());
  // Corrupt or undecodable units (e.g. before the first IRAP) are skipped, not fatal.
  if (ret < 0 && ret != AVERROR_INVALIDDATA && ret != AVERROR(EAGAIN)) {
    throw Fatal("HEVC decode failed", ret);
  }
  return true;
}

bool HevcDecoder::Finish() {
  if (!decoder_ || mode_ == Mode::AwaitingKeyFrame) {
    return false;
  }
  avcodec_send_packet(decoder_.get(), nullptr);
  return true;
}

AVFrame* HevcDecoder::Receive() {
  int ret = 0;
  do {
    ret = avcodec_receive_frame(decoder_.get(), decoded_.get());
  } while (ret == AVERROR_INVALIDDATA);
  if (ret == AVERROR(EAGAIN) || ret == AVERROR_EOF) {
    referenceScaler_.Prune();
    return nullptr;
  }
  if (ret < 0) {
    throw Fatal("HEVC decode failed", ret);
  }
  return decoded_.get();
}

AVFrame* HevcDecoder::SoftwareFrame(AVFrame* frame) {
#ifdef __linux__
  if (frame->format == AV_PIX_FMT_VAAPI) {
    if (!downloaded_) {
      downloaded_.reset(av_frame_alloc());
      downloadBuffer_.reset(av_frame_alloc());
      if (!downloaded_ || !downloadBuffer_) {
        throw Fatal("Could not allocate a software HEVC frame", AVERROR(ENOMEM));
      }
    }
    av_frame_unref(downloaded_.get());
    if (frame->hw_frames_ctx == nullptr) {
      throw Fatal("Missing VA-API HEVC frame context", AVERROR(EINVAL));
    }
    const auto& pool = *reinterpret_cast<const AVHWFramesContext*>(frame->hw_frames_ctx->data);
    if (pool.width != downloadBuffer_->width || pool.height != downloadBuffer_->height ||
        pool.sw_format != downloadSourceFormat_) {
      av_frame_unref(downloadBuffer_.get());
    }
    if (const int ret = av_hwframe_transfer_data(downloadBuffer_.get(), frame, 0); ret < 0) {
      throw Fatal("Could not download a VA-API HEVC frame", ret);
    }
    // FFmpeg sets the visible dimensions when it allocates the transfer buffer. Restore the full
    // surface dimensions for reuse and apply each picture's dimensions and crop to a separate view.
    downloadBuffer_->width = pool.width;
    downloadBuffer_->height = pool.height;
    downloadSourceFormat_ = pool.sw_format;
    if (const int ret = av_frame_ref(downloaded_.get(), downloadBuffer_.get()); ret < 0) {
      throw Fatal("Could not reference the software HEVC frame", ret);
    }
    downloaded_->width = frame->width;
    downloaded_->height = frame->height;
    if (const int ret = av_frame_copy_props(downloaded_.get(), frame); ret < 0) {
      throw Fatal("Could not copy VA-API HEVC frame properties", ret);
    }
    if (const int ret = av_frame_apply_cropping(downloaded_.get(), AV_FRAME_CROP_UNALIGNED); ret < 0) {
      throw Fatal("Could not apply the VA-API HEVC conformance window", ret);
    }
    return downloaded_.get();
  }
  if (downloaded_) {
    av_frame_unref(downloaded_.get());
    av_frame_unref(downloadBuffer_.get());
  }
#endif
  return frame;
}

std::pair<int, int> HevcDecoder::ContentSize(const AVFrame& frame) const { return referenceScaler_.ContentSize(frame); }

}  // namespace media_proxy
