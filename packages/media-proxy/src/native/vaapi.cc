#include "vaapi.h"

#include <algorithm>
#include <cstdlib>
#include <utility>

extern "C" {
#include <libavutil/hwcontext.h>
#include <libavutil/mem.h>
#include <libavutil/opt.h>
}

namespace media_proxy {

namespace {

AVBufferRef* OpenDevice() {
  const char* device = std::getenv("MEDIA_PROXY_VAAPI_DEVICE");
  const char* path = device != nullptr && *device != '\0' ? device : "/dev/dri/renderD128";
  AVBufferRef* ref = nullptr;
  const int ret = av_hwdevice_ctx_create(&ref, AV_HWDEVICE_TYPE_VAAPI, path, nullptr, 0);
  if (ret < 0) {
    throw Fatal(std::string("Could not open VA-API render device ") + path, ret);
  }
  return ref;
}

AVPixelFormat SelectDecodeFormat(AVCodecContext* ctx, const AVPixelFormat* formats) {
  for (const AVPixelFormat* format = formats; *format != AV_PIX_FMT_NONE; ++format) {
    if (*format == AV_PIX_FMT_VAAPI) {
      return *format;
    }
  }
  return avcodec_default_get_format(ctx, formats);
}

const uint8_t* FindStartCode(const uint8_t* data, const uint8_t* end) {
  for (; end - data >= 3; ++data) {
    if (data[0] == 0 && data[1] == 0 && data[2] == 1) {
      return data;
    }
  }
  return end;
}

class VaapiEncoder final : public H264Encoder {
 public:
  VaapiEncoder(const AVCodec& codec, const H264Params& params, Sink sink)
      : sink_(std::move(sink)),
        ctx_(avcodec_alloc_context3(&codec)),
        frame_(av_frame_alloc()),
        packet_(av_packet_alloc()) {
    if (!ctx_ || !frame_ || !packet_) {
      throw Fatal("Could not allocate the VA-API H.264 encoder", AVERROR(ENOMEM));
    }
    ctx_->hw_device_ctx = OpenDevice();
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
    if (sps_.empty() || pps_.empty()) {
      throw PipelineError{kEncoderUnavailableError, "The VA-API driver does not supply H.264 sequence headers"};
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
    const auto* end = data + size;
    for (const auto* start = FindStartCode(data, end); start != end;) {
      const auto* payload = start + 3;
      start = FindStartCode(payload, end);
      const auto* limit = start;
      while (limit > payload && limit[-1] == 0) {
        --limit;
      }
      if (limit == payload) {
        continue;
      }
      const int type = *payload & 0x1f;
      if (type == 7 || type == 8) {
        auto& set = type == 7 ? sps_ : pps_;
        set.assign(kAnnexBStartCode.begin(), kAnnexBStartCode.end());
        set.insert(set.end(), payload, limit);
      } else if (unit != nullptr) {
        unit->data.insert(unit->data.end(), kAnnexBStartCode.begin(), kAnnexBStartCode.end());
        unit->data.insert(unit->data.end(), payload, limit);
      }
    }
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

}  // namespace

void VaapiHevcHeaders::Track(const std::vector<uint8_t>& accessUnit) {
  if (accessUnit.empty()) {
    return;
  }
  constexpr size_t kMaxParameterBytes = 256U * size_t{1024};
  const auto* end = accessUnit.data() + accessUnit.size();
  for (const auto* start = FindStartCode(accessUnit.data(), end); start != end;) {
    const auto* payload = start + 3;
    start = FindStartCode(payload, end);
    const auto* limit = start;
    while (limit > payload && limit[-1] == 0) {
      --limit;
    }
    const auto length = static_cast<size_t>(limit - payload);
    if (length < 2 || length + kAnnexBStartCode.size() > kMaxParameterBytes) {
      continue;
    }
    const int type = (*payload >> 1) & 0x3f;
    if (type < 32 || type > 34) {
      continue;
    }
    std::vector<uint8_t> set(kAnnexBStartCode.begin(), kAnnexBStartCode.end());
    set.insert(set.end(), payload, limit);
    // Keep the latest order if a set is reissued. Changed sets with the same ID must be applied last.
    const auto existing = std::find(sets_.begin(), sets_.end(), set);
    if (existing != sets_.end()) {
      size_ -= existing->size();
      sets_.erase(existing);
    }
    size_ += set.size();
    sets_.push_back(std::move(set));
    while (size_ > kMaxParameterBytes) {
      size_ -= sets_.front().size();
      sets_.pop_front();
    }
  }
}

void VaapiHevcHeaders::Apply(AVCodecContext& decoder) const {
  if (size_ == 0) {
    return;
  }
  decoder.extradata = static_cast<uint8_t*>(av_mallocz(size_ + AV_INPUT_BUFFER_PADDING_SIZE));
  if (decoder.extradata == nullptr) {
    throw Fatal("Could not allocate HEVC parameter data", AVERROR(ENOMEM));
  }
  decoder.extradata_size = static_cast<int>(size_);
  auto* output = decoder.extradata;
  for (const auto& set : sets_) {
    output = std::copy(set.begin(), set.end(), output);
  }
}

bool ConfigureVaapiDecoder(AVCodecContext& decoder) {
  for (int i = 0;; ++i) {
    const AVCodecHWConfig* config = avcodec_get_hw_config(decoder.codec, i);
    if (config == nullptr) {
      return false;
    }
    if (config->device_type == AV_HWDEVICE_TYPE_VAAPI &&
        (config->methods & AV_CODEC_HW_CONFIG_METHOD_HW_DEVICE_CTX) != 0) {
      try {
        decoder.hw_device_ctx = OpenDevice();
        decoder.get_format = SelectDecodeFormat;
        return true;
      } catch (const PipelineError& error) {
        av_log(&decoder, AV_LOG_VERBOSE, "%s\n", error.message.c_str());
        return false;
      }
    }
  }
}

std::unique_ptr<H264Encoder> CreateVaapiEncoder(const H264Params& params, const H264Encoder::Sink& sink) {
  const AVCodec* codec = avcodec_find_encoder_by_name("h264_vaapi");
  if (codec == nullptr) {
    throw PipelineError{kEncoderUnavailableError, "This FFmpeg build does not include h264_vaapi"};
  }
  return std::make_unique<VaapiEncoder>(*codec, params, sink);
}

}  // namespace media_proxy
