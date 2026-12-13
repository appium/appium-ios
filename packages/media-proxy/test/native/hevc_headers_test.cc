#include "hevc_headers.h"

#include <algorithm>
#include <cassert>
#include <cstdint>
#include <vector>

#include "ffmpeg_util.h"

using media_proxy::CodecContext;
using media_proxy::HevcHeaders;

namespace {

std::vector<uint8_t> Nal(int type, uint8_t marker) { return {0, 0, 0, 1, static_cast<uint8_t>(type << 1), 1, marker}; }

void Append(std::vector<uint8_t>& out, const std::vector<uint8_t>& nal) {
  out.insert(out.end(), nal.begin(), nal.end());
}

void CheckReplay(const HevcHeaders& headers, const std::vector<uint8_t>& expected) {
  CodecContext decoder(avcodec_alloc_context3(nullptr));
  assert(decoder);
  headers.Apply(*decoder);
  assert(decoder->extradata_size == static_cast<int>(expected.size()));
  assert(std::equal(expected.begin(), expected.end(), decoder->extradata));
  assert(std::all_of(decoder->extradata + expected.size(),
                     decoder->extradata + expected.size() + AV_INPUT_BUFFER_PADDING_SIZE,
                     [](uint8_t value) { return value == 0; }));
}

void ChecksOrderingAndDeduplication() {
  const auto vps = Nal(32, 1);
  const auto sps = Nal(33, 2);
  const auto changedSps = Nal(33, 3);
  const auto pps = Nal(34, 4);
  HevcHeaders headers;
  assert(!headers.Track(pps));
  assert(!headers.Track(vps));
  assert(!headers.Track(changedSps));
  assert(!headers.Track(sps));
  assert(!headers.Track(changedSps));
  assert(!headers.Track(vps));
  // Mixed start codes, extra zero padding and a VCL in the same access unit.
  auto packet = Nal(34, 4);
  packet.erase(packet.begin());
  packet.push_back(0);
  Append(packet, Nal(19, 5));
  assert(headers.Track(packet));
  std::vector<uint8_t> expected;
  Append(expected, vps);
  Append(expected, sps);
  Append(expected, changedSps);
  Append(expected, pps);
  CheckReplay(headers, expected);
}

void CapsTheNumberOfStoredSets() {
  HevcHeaders headers;
  assert(!headers.Track(Nal(32, 1)));
  std::vector<uint8_t> expected;
  for (int i = 1; i <= 128; ++i) {
    const auto nal = Nal(34, static_cast<uint8_t>(i));
    assert(!headers.Track(nal));
    Append(expected, nal);
  }
  CheckReplay(headers, expected);
}

void CapsTheStoredBytes() {
  HevcHeaders headers;
  auto first = Nal(32, 1);
  first.resize(150000, 1);
  auto second = Nal(33, 2);
  second.resize(150000, 2);
  assert(!headers.Track(first));
  assert(!headers.Track(second));
  CheckReplay(headers, second);
}

}  // namespace

int main() {
  ChecksOrderingAndDeduplication();
  CapsTheNumberOfStoredSets();
  CapsTheStoredBytes();
}
