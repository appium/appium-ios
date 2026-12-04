#include "reference_scaler.h"

#include <algorithm>
#include <cstdint>
#include <iterator>
#include <new>
#include <thread>

extern "C" {
#include <libavutil/buffer.h>
#include <libavutil/imgutils.h>
}

namespace media_proxy {

namespace {

constexpr unsigned kSizeBits = 16U;
constexpr uintptr_t kSizeMask = (uintptr_t{1} << kSizeBits) - 1;
// More pictures than any HEVC DPB holds: an access unit with many pictures that are never output (RASL,
// pic_output_flag=0) prunes released ones before the packet returns.
constexpr size_t kPruneAbove = 32;

int ScalerThreads() {
  constexpr int kMaxThreads = 4;
  return std::clamp(static_cast<int>(std::thread::hardware_concurrency()), 1, kMaxThreads);
}

// A content size of 0 (unknown) or larger than the frame is the whole frame.
int Fitted(int size, int whole) { return size > 0 ? std::min(size, whole) : whole; }

}  // namespace

void ReferenceScaler::Attach(AVCodecContext* decoder) {
  decoder->opaque = this;
  decoder->get_buffer2 = &ReferenceScaler::GetBuffer;
  decoder->flags |= AV_CODEC_FLAG_COPY_OPAQUE;
  // Film grain would make the output a processed copy instead of a reference to the decoded picture.
  decoder->export_side_data |= AV_CODEC_EXPORT_DATA_FILM_GRAIN;
}

void* ReferenceScaler::SizeTag(int width, int height) {
  const auto clamp = [](int side) { return static_cast<uintptr_t>(std::clamp(side, 0, static_cast<int>(kSizeMask))); };
  // NOLINTNEXTLINE(performance-no-int-to-ptr): AVPacket::opaque is an untyped user field
  return reinterpret_cast<void*>((clamp(width) << kSizeBits) | clamp(height));
}

int ReferenceScaler::GetBuffer(AVCodecContext* ctx, AVFrame* frame, int flags) {
  if (const int ret = avcodec_default_get_buffer2(ctx, frame, flags); ret < 0) {
    return ret;
  }
  // No exception may cross the decoder's C code
  try {
    static_cast<ReferenceScaler*>(ctx->opaque)->Track(*ctx, *frame);
  } catch (const std::bad_alloc&) {
    av_frame_unref(frame);
    return AVERROR(ENOMEM);
  }
  return 0;
}

void ReferenceScaler::Track(const AVCodecContext& ctx, const AVFrame& frame) {
  if (frame.format != AV_PIX_FMT_YUV420P && frame.format != AV_PIX_FMT_YUVJ420P) {
    return;
  }
  if (references_.size() >= kPruneAbove) {
    Prune();
  }
  Frame ref(av_frame_clone(&frame));
  // Untracked (out of memory), the picture is never scaled; the decode itself is unaffected.
  if (!ref) {
    return;
  }
  // The frame is coded_width x coded_height here (HEVC exports its cropping, FF_CODEC_CAP_EXPORTS_CROPPING). Output
  // frames are trimmed to the conformance window, ctx.width x ctx.height, and so are the content sizes; the min keeps
  // Fit inside the planes should that ever differ. The content region is measured from the buffer origin, which
  // assumes the window only trims the right and bottom (the devices pad there); a left or top offset is not tracked.
  ref->width = std::min(ctx.width, frame.width);
  ref->height = std::min(ctx.height, frame.height);
  const auto tag = reinterpret_cast<uintptr_t>(frame.opaque);
  const int width = Fitted(static_cast<int>(tag >> kSizeBits), ref->width);
  const int height = Fitted(static_cast<int>(tag & kSizeMask), ref->height);
  references_.push_back({std::move(ref), width, height});
}

void ReferenceScaler::Fit(int width, int height) {
  for (Reference& ref : references_) {
    const int toWidth = Fitted(width, ref.frame->width);
    const int toHeight = Fitted(height, ref.frame->height);
    if (toWidth == ref.width && toHeight == ref.height) {
      continue;
    }
    ScaleInPlace(*ref.frame, ref.width, ref.height, toWidth, toHeight);
    ref.width = toWidth;
    ref.height = toHeight;
  }
}

std::pair<int, int> ReferenceScaler::ContentSize(const AVFrame& frame) const {
  for (const Reference& ref : references_) {
    if (frame.buf[0] != nullptr && ref.frame->buf[0]->data == frame.buf[0]->data) {
      return {std::min(ref.width, frame.width), std::min(ref.height, frame.height)};
    }
  }
  return {frame.width, frame.height};
}

void ReferenceScaler::Prune() {
  references_.erase(
      std::remove_if(references_.begin(), references_.end(),
                     [](const Reference& ref) { return av_buffer_get_ref_count(ref.frame->buf[0]) <= 1; }),
      references_.end());
}

// Scales the top-left fromWidth x fromHeight of `frame` to toWidth x toHeight, in place (through a copy).
void ReferenceScaler::ScaleInPlace(AVFrame& frame, int fromWidth, int fromHeight, int toWidth, int toHeight) {
  const auto format = static_cast<AVPixelFormat>(frame.format);
  if (!scratch_ || scratch_->width != fromWidth || scratch_->height != fromHeight || scratch_->format != format) {
    scratch_.reset(av_frame_alloc());
    if (!scratch_) {
      throw PipelineError{"MediaProxyError", "Could not allocate a reference picture copy"};
    }
    scratch_->format = format;
    scratch_->width = fromWidth;
    scratch_->height = fromHeight;
    if (const int ret = av_frame_get_buffer(scratch_.get(), 0); ret < 0) {
      throw Fatal("Could not allocate a reference picture copy", ret);
    }
  }
  av_image_copy(scratch_->data, scratch_->linesize, frame.data, frame.linesize, format, fromWidth, fromHeight);
  if (!sws_) {
    sws_.reset(sws_alloc_context());
    if (!sws_) {
      throw PipelineError{"MediaProxyError", "Could not allocate the reference scaler"};
    }
    // Bilinear came closest to the device's own scaling (the picture it predicts from) on an iPad (A16).
    sws_->flags = SWS_BILINEAR;
    sws_->threads = ScalerThreads();
  }
  // A view of the decoder's picture: swscale writes straight into its buffer.
  Frame view(av_frame_alloc());
  if (!view) {
    throw PipelineError{"MediaProxyError", "Could not scale a reference picture"};
  }
  view->format = format;
  view->width = toWidth;
  view->height = toHeight;
  std::copy(std::begin(frame.data), std::end(frame.data), std::begin(view->data));
  std::copy(std::begin(frame.linesize), std::end(frame.linesize), std::begin(view->linesize));
  if (const int ret = sws_scale_frame(sws_.get(), view.get(), scratch_.get()); ret < 0) {
    throw Fatal("Could not scale a reference picture", ret);
  }
}

}  // namespace media_proxy
