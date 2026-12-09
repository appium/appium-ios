#include "h264_encoder.h"

#include <array>
#include <atomic>
#include <string>
#include <vector>

#include "h264_selection.h"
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

struct Backend {
  const char* name;
  std::function<std::unique_ptr<H264Encoder>(const H264Params&, const H264Encoder::Sink&)> create;
  std::atomic<bool>* usable;
  std::function<void(const H264Params&)> probe;
};

// Only the VA-API factories need to capture pipeline state.
std::array<Backend, 2> Backends(H264Selection& selection) {
  static std::atomic<bool> softwareUsable{false};
#if defined(__APPLE__) || defined(_WIN32)
  static std::atomic<bool> platformUsable{false};
#endif
  return {{
#ifdef __APPLE__
      {"h264_videotoolbox", CreateVideoToolboxEncoder, &platformUsable, {}},
#elif defined(_WIN32)
      {"h264_mf", CreateMediaFoundationEncoder, &platformUsable, {}},
#elif defined(__linux__)
      {"h264_vaapi",
       [&selection](const H264Params& params, const H264Encoder::Sink& sink) {
         return CreateVaapiEncoder(params, sink, selection.device);
       },
       nullptr, [&selection](const H264Params& params) { ProbeVaapiEncoder(params, selection.device); }},
#else
      {"", {}, nullptr, {}},
#endif
      {"libopenh264", CreateOpenH264Encoder, &softwareUsable, {}},
  }};
}

// Fixed backends remember successful opens. Device-bound probes manage their own expiring results.
bool Usable(const Backend& backend, std::string* reason = nullptr) {
  if (backend.usable != nullptr && backend.usable->load()) {
    return true;
  }
  constexpr H264Params kProbe{320, 240, 30, 1'000'000, 60};
  try {
    if (backend.probe != nullptr) {
      backend.probe(kProbe);
      return true;
    }
    const bool usable = backend.create(kProbe, [](EncodedUnit&&) {}) != nullptr;
    backend.usable->store(usable);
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

PipelineError Unavailable(std::vector<std::string> reasons, H264Selection& selection) {
  const auto& forced = selection.forced;
  if (forced) {
    std::string known;
    for (const Backend& backend : Backends(selection)) {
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

std::vector<std::string> H264EncoderNames(H264Selection& selection) {
  std::vector<std::string> names;
  for (const Backend& backend : Backends(selection)) {
    if (Selected(backend, selection.forced) && Usable(backend)) {
      names.emplace_back(backend.name);
    }
  }
  return names;
}

void RequireH264Encoder(H264Selection& selection) {
  std::vector<std::string> reasons;
  for (const Backend& backend : Backends(selection)) {
    std::string reason;
    if (!Selected(backend, selection.forced)) {
      continue;
    }
    if (Usable(backend, &reason)) {
      return;
    }
    reasons.push_back(std::move(reason));
  }
  throw Unavailable(std::move(reasons), selection);
}

std::unique_ptr<H264Encoder> CreateH264Encoder(const H264Params& params, const H264Encoder::Sink& sink,
                                               H264Selection& selection) {
  std::vector<std::string> reasons;
  for (const Backend& backend : Backends(selection)) {
    if (!Selected(backend, selection.forced)) {
      continue;
    }
    try {
      return backend.create(params, sink);
    } catch (const PipelineError& err) {
      reasons.push_back(std::string(backend.name) + ": " + err.message);
    }
  }
  throw Unavailable(std::move(reasons), selection);
}

}  // namespace media_proxy
