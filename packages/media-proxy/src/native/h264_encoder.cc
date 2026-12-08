#include "h264_encoder.h"

#include <array>
#include <atomic>
#include <string>
#include <vector>

#include "openh264_encoder.h"
#ifdef __APPLE__
#include "videotoolbox_encoder.h"
#elif defined(_WIN32)
#include "mediafoundation_encoder.h"
#elif defined(__linux__)
#include "vaapi.h"
#endif

namespace media_proxy {

namespace {

using Factory = std::unique_ptr<H264Encoder> (*)(const H264Params&, const H264Encoder::Sink&, VaapiDevice&);
using Probe = void (*)(const H264Params&, VaapiDevice&);

template <auto Create>
std::unique_ptr<H264Encoder> CreateWithoutVaapi(const H264Params& params, const H264Encoder::Sink& sink,
                                                VaapiDevice& /*device*/) {
  return Create(params, sink);
}

struct Backend {
  const char* name;
  Factory create;
  std::atomic<bool> usable;
  Probe probe = nullptr;
};

// Best first: platform hardware, then OpenH264 (only once its library has been installed).
std::array<Backend, 2> g_backends{{
#ifdef __APPLE__
    {"h264_videotoolbox", CreateWithoutVaapi<CreateVideoToolboxEncoder>, false},
#elif defined(_WIN32)
    {"h264_mf", CreateWithoutVaapi<CreateMediaFoundationEncoder>, false},
#elif defined(__linux__)
    {"h264_vaapi", CreateVaapiEncoder, false, ProbeVaapiEncoder},
#else
    {"", nullptr, false},
#endif
    {"libopenh264", CreateWithoutVaapi<CreateOpenH264Encoder>, false},
}};

// Opening a throwaway session is the only reliable test (VMs and some machines have no usable encoder). Only a
// success is cached for backends with a fixed device. A custom probe manages its own cache policy.
// Failures can be transient, so the next call tries again.
bool Usable(Backend& backend, VaapiDevice& device, std::string* reason = nullptr) {
  if (backend.create == nullptr) {
    return false;
  }
  if (backend.probe == nullptr && backend.usable.load()) {
    return true;
  }
  constexpr H264Params kProbe{320, 240, 30, 1'000'000, 60};
  try {
    if (backend.probe != nullptr) {
      backend.probe(kProbe, device);
      return true;
    }
    const bool usable = backend.create(kProbe, [](EncodedUnit&&) {}, device) != nullptr;
    backend.usable.store(usable);
    return usable;
  } catch (const PipelineError& err) {
    if (reason != nullptr) {
      *reason = std::string(backend.name) + ": " + err.message;
    }
    return false;
  }
}

constexpr const char* kOverrideVariable = "MEDIA_PROXY_H264_ENCODER";

// The override restricts every lookup to one backend (diagnostics).
bool Selected(const Backend& backend, const std::optional<std::string>& forced) {
  return backend.create != nullptr && (!forced || *forced == backend.name);
}

constexpr const char* kDocsUrl =
    "https://github.com/appium/appium-ios/tree/main/packages/media-proxy#software-h264-openh264";

PipelineError Unavailable(std::vector<std::string> reasons, const std::optional<std::string>& forced) {
  if (forced) {
    std::string known;
    for (const Backend& backend : g_backends) {
      known += backend.create == nullptr ? "" : (known.empty() ? "" : ", ") + std::string(backend.name);
    }
    reasons.insert(reasons.begin(), std::string(kOverrideVariable) + "='" + *forced +
                                        "' restricts the choice to that encoder (known: " + known + ")");
  }
  std::string message = "No H.264 encoder is available";
  for (size_t i = 0; i < reasons.size(); ++i) {
    message += (i == 0 ? " (" : "; ") + reasons[i] + (i + 1 == reasons.size() ? ")" : "");
  }
  message += ". Use codec 'mjpeg', or install Cisco's OpenH264 and set MEDIA_PROXY_OPENH264_PATH to the library; see ";
  message += kDocsUrl;
  return {kEncoderUnavailableError, message};
}

}  // namespace

std::vector<std::string> H264EncoderNames(const std::optional<std::string>& forced, VaapiDevice& device) {
  std::vector<std::string> names;
  for (Backend& backend : g_backends) {
    if (Selected(backend, forced) && Usable(backend, device)) {
      names.emplace_back(backend.name);
    }
  }
  return names;
}

void RequireH264Encoder(const std::optional<std::string>& forced, VaapiDevice& device) {
  std::vector<std::string> reasons;
  for (Backend& backend : g_backends) {
    std::string reason;
    if (!Selected(backend, forced)) {
      continue;
    }
    if (Usable(backend, device, &reason)) {
      return;
    }
    reasons.push_back(std::move(reason));
  }
  throw Unavailable(std::move(reasons), forced);
}

std::unique_ptr<H264Encoder> CreateH264Encoder(const H264Params& params, const H264Encoder::Sink& sink,
                                               const std::optional<std::string>& forced, VaapiDevice& device) {
  std::vector<std::string> reasons;
  for (Backend& backend : g_backends) {
    if (!Selected(backend, forced)) {
      continue;
    }
    try {
      return backend.create(params, sink, device);
    } catch (const PipelineError& err) {
      reasons.push_back(std::string(backend.name) + ": " + err.message);
    }
  }
  throw Unavailable(std::move(reasons), forced);
}

}  // namespace media_proxy
