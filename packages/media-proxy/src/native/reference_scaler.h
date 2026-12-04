#pragma once

#include <memory>
#include <utility>
#include <vector>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavcodec/version_major.h>
#include <libavutil/frame.h>
#include <libswscale/swscale.h>
}

#include "ffmpeg_util.h"

namespace media_proxy {

// Writing into pictures the decoder still holds as references is not part of FFmpeg's API contract. It is sound with
// the pinned FFmpeg (scripts/ci/build-ffmpeg.sh): the software HEVC decoder, slice threading only, the buffers come
// from our get_buffer2 and output frames are plain references to them. Check that again before bumping FFmpeg.
static_assert(LIBAVCODEC_VERSION_MAJOR == 62, "ReferenceScaler relies on libavcodec 62 (FFmpeg 8.1); re-verify it");

// Some devices (an iPad (A16) on iPadOS 27.0) code stretches of the screen stream with the screen scaled into a
// smaller top-left part of the frame and switch back without a key frame. Their own decoder then predicts from the
// reference pictures scaled to the new size; a standard decoder uses them as they are, so the picture smears until the
// next key frame. ReferenceScaler gets every picture buffer the decoder allocates (through get_buffer2, so pictures
// that are never or not yet output are included), remembers the size of its content, and scales the pictures the
// decoder still holds before a picture of another size is decoded.
class ReferenceScaler {
 public:
  // Installs the get_buffer2 hook; call before avcodec_open2. The scaler must outlive the decoder.
  void Attach(AVCodecContext* decoder);

  // Tag for AVPacket::opaque (copied to the picture's frame by AV_CODEC_FLAG_COPY_OPAQUE) giving the content size of
  // the picture in the packet; 0 means the whole frame.
  static void* SizeTag(int width, int height);

  // Scales every picture the decoder still holds to a content size of width x height (0 means the whole frame).
  void Fit(int width, int height);

  // The size of the content of a decoded frame right now; the whole frame if its buffer is unknown.
  [[nodiscard]] std::pair<int, int> ContentSize(const AVFrame& frame) const;

  // Forgets pictures the decoder has released.
  void Prune();

 private:
  struct Reference {
    Frame frame;  // a reference to the decoder's picture, sized to the whole frame
    int width = 0;
    int height = 0;
  };
  struct SwsDeleter {
    void operator()(SwsContext* sws) const { sws_free_context(&sws); }
  };

  static int GetBuffer(AVCodecContext* ctx, AVFrame* frame, int flags);
  void Track(const AVCodecContext& ctx, const AVFrame& frame);
  void ScaleInPlace(AVFrame& frame, int fromWidth, int fromHeight, int toWidth, int toHeight);

  std::vector<Reference> references_;
  Frame scratch_;
  std::unique_ptr<SwsContext, SwsDeleter> sws_;
};

}  // namespace media_proxy
