#!/usr/bin/env bash
# Compile the parameter set cache directly against the same FFmpeg as the Linux addon.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
ffmpeg_dir="$PWD/third_party/ffmpeg/linux-$(node -p 'process.arch')"
temp=$(mktemp -d)
trap 'rm -f "$temp/hevc-headers-test"; rmdir "$temp"' EXIT
"${CXX:-c++}" -std=c++17 -I"$ffmpeg_dir/include" -Isrc/native \
  src/native/hevc_headers.cc test/native/hevc_headers_test.cc \
  -L"$ffmpeg_dir/lib" -Wl,-rpath,"$ffmpeg_dir/lib" -lavcodec-appium -lavutil-appium \
  -o "$temp/hevc-headers-test"
"$temp/hevc-headers-test"
