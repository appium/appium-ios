#pragma once

#include <memory>
#include <utility>
#include <vector>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavcodec/version.h>
#include <libavcodec/version_major.h>
#include <libavutil/frame.h>
#include <libswscale/swscale.h>
}

#include "ffmpeg_util.h"

namespace media_proxy {

// Relies on libavcodec behaviour that is not API (decode.c and hevc/refs.c), verified with the pinned FFmpeg 8.1
// (scripts/ci/build-ffmpeg.sh, libavcodec 62.28): ff_decode_frame_props copies AVPacket::opaque to the frame before
// get_buffer2 runs; writing into pictures the decoder still holds as references is sound (software HEVC decoder,
// slice threading only, buffers from our get_buffer2, output frames are plain references to them). If the opaque copy
// moved after get_buffer2, every picture would silently count as full size and the smear would return, so any other
// libavcodec 62.x fails the build until it is re-verified (with the picture-size integration tests).
static_assert(LIBAVCODEC_VERSION_INT >= AV_VERSION_INT(62, 28, 100) &&
                  LIBAVCODEC_VERSION_INT < AV_VERSION_INT(62, 29, 0),
              "ReferenceScaler is verified with libavcodec 62.28 (FFmpeg 8.1) only; re-verify it for this version");

// Some devices (an iPad (A16) on iPadOS 27.0) code stretches of the screen stream with the screen scaled into a
// smaller top-left part of the frame and switch back without a key frame. Their own decoder then predicts from the
// reference pictures scaled to the new size; a standard decoder uses them as they are, so the picture smears until the
// next key frame. ReferenceScaler gets every picture buffer the decoder allocates (through get_buffer2, so pictures
// that are never or not yet output are included), remembers the size of its content, and scales the pictures the
// decoder still holds before a picture of another size is decoded. Only 8-bit 4:2:0 pictures (what the devices send)
// are followed; others are decoded as they are.
class ReferenceScaler {
 public:
  // Install before avcodec_open2, including when FFmpeg may negotiate VA-API or software. The hook
  // tracks only writable software pictures, and the scaler must outlive the decoder.
  void Attach(AVCodecContext* decoder);

  // Tag for AVPacket::opaque (copied to the picture's frame by AV_CODEC_FLAG_COPY_OPAQUE) giving the content size of
  // the picture in the packet; 0 means the whole frame.
  static void* SizeTag(int width, int height);

  // Scales every picture the decoder still holds to a content size of width x height (0 means the whole frame).
  void Fit(int width, int height);

  // The size of the content of a decoded frame right now; the whole frame if its buffer is unknown. Matched on the
  // shared buffer, not data[0], which the decoder shifts for a left or top conformance window.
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
