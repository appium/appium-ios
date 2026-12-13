#include "vaapi.h"

#include <chrono>
#include <map>
#include <mutex>
#include <utility>

extern "C" {
#include <libavutil/hwcontext.h>
#include <libavutil/opt.h>
}

#include "annexb.h"

namespace media_proxy {

namespace {

AVPixelFormat SelectDecodeFormat(AVCodecContext* ctx, const AVPixelFormat* formats) {
  for (const AVPixelFormat* format = formats; *format != AV_PIX_FMT_NONE; ++format) {
    if (*format == AV_PIX_FMT_VAAPI) {
      return *format;
    }
  }
  return avcodec_default_get_format(ctx, formats);
}

class VaapiEncoder final : public H264Encoder {
 public:
  VaapiEncoder(const AVCodec& codec, const H264Params& params, Sink sink, VaapiDevice& device)
      : sink_(std::move(sink)),
        ctx_(avcodec_alloc_context3(&codec)),
        frame_(av_frame_alloc()),
        packet_(av_packet_alloc()) {
    if (!ctx_ || !frame_ || !packet_) {
      throw Fatal("Could not allocate the VA-API H.264 encoder", AVERROR(ENOMEM));
    }
    ctx_->hw_device_ctx = device.NewRef();
    ctx_->hw_frames_ctx = av_hwframe_ctx_alloc(ctx_->hw_device_ctx);
    if (ctx_->hw_frames_ctx == nullptr) {
      throw Fatal("Could not allocate the VA-API frame pool", AVERROR(ENOMEM));
    }
    auto* frames = reinterpret_cast<AVHWFramesContext*>(ctx_->hw_frames_ctx->data);
    frames->format = AV_PIX_FMT_VAAPI;
    frames->sw_format = AV_PIX_FMT_NV12;
    frames->width = params.width;
    frames->height = params.height;
    Check(av_hwframe_ctx_init(ctx_->hw_frames_ctx), "Could not initialize the VA-API frame pool");

    ctx_->width = params.width;
    ctx_->height = params.height;
    ctx_->pix_fmt = AV_PIX_FMT_VAAPI;
    ctx_->time_base = {1, 1000000};
    ctx_->framerate = av_d2q(params.fps, 1000000);
    ctx_->bit_rate = params.bitrate;
    ctx_->rc_max_rate = params.bitrate;
    ctx_->gop_size = params.gopFrames;
    ctx_->max_b_frames = 0;
    ctx_->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
    ctx_->sample_aspect_ratio = {1, 1};
    ctx_->color_range = AVCOL_RANGE_MPEG;
    ctx_->colorspace = AVCOL_SPC_BT709;
    ctx_->color_primaries = AVCOL_PRI_BT709;
    ctx_->color_trc = AVCOL_TRC_BT709;
    Check(av_opt_set_int(ctx_->priv_data, "async_depth", 1, 0), "Could not set VA-API encoder queue depth");
    Check(avcodec_open2(ctx_.get(), &codec, nullptr), "Could not open the VA-API H.264 encoder");
    if (ctx_->extradata_size > 0) {
      ReadAnnexB(ctx_->extradata, ctx_->extradata_size, nullptr);
    }
  }

  void Encode(const AVFrame& nv12, bool forceKeyFrame) override {
    av_frame_unref(frame_.get());
    Check(av_hwframe_get_buffer(ctx_->hw_frames_ctx, frame_.get(), 0), "Could not allocate a VA-API surface");
    Check(av_hwframe_transfer_data(frame_.get(), &nv12, 0), "Could not upload the H.264 input to VA-API");
    frame_->pts = nv12.pts;
    frame_->pict_type = forceKeyFrame ? AV_PICTURE_TYPE_I : AV_PICTURE_TYPE_NONE;
    Check(avcodec_send_frame(ctx_.get(), frame_.get()), "Could not send a frame to the VA-API H.264 encoder");
    Drain();
  }

  void Flush() override {
    const int ret = avcodec_send_frame(ctx_.get(), nullptr);
    if (ret != AVERROR_EOF) {
      Check(ret, "Could not flush the VA-API H.264 encoder");
      Drain();
    }
  }

 private:
  static void Check(int result, const char* message) {
    if (result < 0) {
      throw Fatal(message, result);
    }
  }

  // The VA-API encoder emits Annex-B. Store parameter sets separately so all keyframes are independently decodable.
  void ReadAnnexB(const uint8_t* data, int size, EncodedUnit* unit) {
    ForEachAnnexBNal(data, static_cast<size_t>(size), [&](const uint8_t* payload, const uint8_t* limit) {
      const int type = *payload & 0x1f;
      if (type == 7 || type == 8) {
        auto& set = type == 7 ? sps_ : pps_;
        set.assign(kAnnexBStartCode.begin(), kAnnexBStartCode.end());
        set.insert(set.end(), payload, limit);
      } else if (unit != nullptr) {
        unit->data.insert(unit->data.end(), kAnnexBStartCode.begin(), kAnnexBStartCode.end());
        unit->data.insert(unit->data.end(), payload, limit);
      }
    });
  }

  void Drain() {
    for (;;) {
      const int ret = avcodec_receive_packet(ctx_.get(), packet_.get());
      if (ret == AVERROR(EAGAIN) || ret == AVERROR_EOF) {
        return;
      }
      Check(ret, "Could not receive a VA-API H.264 packet");
      EncodedUnit unit;
      unit.timestampMicros = packet_->pts;
      unit.isKeyFrame = (packet_->flags & AV_PKT_FLAG_KEY) != 0;
      if (packet_->size > 0) {
        ReadAnnexB(packet_->data, packet_->size, &unit);
      }
      av_packet_unref(packet_.get());
      if (unit.data.empty()) {
        throw PipelineError{"MediaProxyError", "The VA-API H.264 encoder returned an empty Annex-B packet"};
      }
      if (unit.isKeyFrame) {
        // Drivers without packed sequence headers can provide SPS and PPS in the IDR packet itself.
        if (sps_.empty() || pps_.empty()) {
          throw PipelineError{kEncoderUnavailableError, "The VA-API H.264 keyframe did not supply SPS and PPS"};
        }
        unit.data.insert(unit.data.begin(), pps_.begin(), pps_.end());
        unit.data.insert(unit.data.begin(), sps_.begin(), sps_.end());
      }
      sink_(std::move(unit));
    }
  }

  Sink sink_;
  CodecContext ctx_;
  Frame frame_;
  Packet packet_;
  std::vector<uint8_t> sps_;
  std::vector<uint8_t> pps_;
};

std::unique_ptr<H264Encoder> OpenEncoder(const H264Params& params, const H264Encoder::Sink& sink, VaapiDevice& device) {
  const AVCodec* codec = avcodec_find_encoder_by_name("h264_vaapi");
  if (codec == nullptr) {
    throw PipelineError{kEncoderUnavailableError, "This FFmpeg build does not include h264_vaapi"};
  }
  return std::make_unique<VaapiEncoder>(*codec, params, sink, device);
}

using ProbeClock = std::chrono::steady_clock;

struct ProbeResult {
  ProbeClock::time_point started;
  ProbeClock::time_point expires;
  std::optional<PipelineError> error;
  bool deviceUnavailable;
};

// Protect only the result table. Driver initialization runs outside this lock, including for other selections.
std::mutex g_probeMutex;
std::map<std::string, ProbeResult> g_probeResults;

std::optional<ProbeResult> CachedProbe(const std::string& selection) {
  const std::scoped_lock lock(g_probeMutex);
  const auto it = g_probeResults.find(selection);
  if (it != g_probeResults.end() && ProbeClock::now() < it->second.expires) {
    return it->second;
  }
  return std::nullopt;
}

void RecordProbe(const VaapiDevice& device, ProbeClock::time_point started, std::optional<PipelineError> error) {
  const auto now = ProbeClock::now();
  const std::scoped_lock lock(g_probeMutex);
  for (auto it = g_probeResults.begin(); it != g_probeResults.end();) {
    if (it->second.expires <= now) {
      it = g_probeResults.erase(it);
    } else {
      ++it;
    }
  }
  const auto it = g_probeResults.find(device.Selection());
  if (it == g_probeResults.end() || it->second.started <= started) {
    g_probeResults.insert_or_assign(
        device.Selection(), ProbeResult{started, now + std::chrono::seconds(2), std::move(error), !device.IsOpen()});
  }
}

}  // namespace

AVBufferRef* VaapiDevice::NewRef() {
  if (!device_) {
    AVBufferRef* ref = nullptr;
    const int ret = av_hwdevice_ctx_create(&ref, AV_HWDEVICE_TYPE_VAAPI,
                                           selection_.empty() ? nullptr : selection_.c_str(), nullptr, 0);
    if (ret < 0) {
      throw Fatal(selection_.empty() ? "Could not auto-detect a VA-API render device"
                                     : "Could not open VA-API render device " + selection_,
                  ret);
    }
    device_.reset(ref);
  }
  AVBufferRef* ref = av_buffer_ref(device_.get());
  if (ref == nullptr) {
    throw Fatal("Could not reference the VA-API render device", AVERROR(ENOMEM));
  }
  return ref;
}

bool VaapiDevice::ConfigureDecoder(AVCodecContext& decoder) {
  for (int i = 0;; ++i) {
    const AVCodecHWConfig* config = avcodec_get_hw_config(decoder.codec, i);
    if (config == nullptr) {
      return false;
    }
    if (config->device_type == AV_HWDEVICE_TYPE_VAAPI &&
        (config->methods & AV_CODEC_HW_CONFIG_METHOD_HW_DEVICE_CTX) != 0) {
      try {
        decoder.hw_device_ctx = NewRef();
        decoder.get_format = SelectDecodeFormat;
        return true;
      } catch (const PipelineError& error) {
        av_log(&decoder, AV_LOG_VERBOSE, "%s\n", error.message.c_str());
        return false;
      }
    }
  }
}

void ProbeVaapiEncoder(const H264Params& params, VaapiDevice& device) {
  if (const auto cached = CachedProbe(device.Selection())) {
    if (cached->error) {
      throw PipelineError(*cached->error);
    }
    return;
  }
  const auto started = ProbeClock::now();
  try {
    OpenEncoder(params, [](EncodedUnit&&) {}, device);
  } catch (const PipelineError& error) {
    RecordProbe(device, started, error);
    throw;
  }
  RecordProbe(device, started, std::nullopt);
}

std::unique_ptr<H264Encoder> CreateVaapiEncoder(const H264Params& params, const H264Encoder::Sink& sink,
                                                VaapiDevice& device) {
  // A size-specific rejection must not exclude another output size or an already opened device.
  if (!device.IsOpen()) {
    if (const auto cached = CachedProbe(device.Selection()); cached && cached->deviceUnavailable && cached->error) {
      throw PipelineError(*cached->error);
    }
  }
  const auto started = ProbeClock::now();
  try {
    return OpenEncoder(params, sink, device);
  } catch (const PipelineError& error) {
    if (!device.IsOpen()) {
      RecordProbe(device, started, error);
    }
    throw;
  }
}

AVFrame* VaapiFrameDownloader::SoftwareFrame(AVFrame* frame) {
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
  return frame;
}

}  // namespace media_proxy
