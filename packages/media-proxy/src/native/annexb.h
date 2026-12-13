#pragma once

#include <cstddef>
#include <cstdint>

namespace media_proxy {

// Visits each nonempty NAL payload without its Annex-B start code or trailing_zero_8bits.
template <typename Visitor>
void ForEachAnnexBNal(const uint8_t* data, size_t size, Visitor visit) {
  if (size == 0) {
    return;
  }
  const auto* end = data + size;
  const auto findStartCode = [end](const uint8_t* cursor) {
    for (; end - cursor >= 3; ++cursor) {
      if (cursor[0] == 0 && cursor[1] == 0 && cursor[2] == 1) {
        return cursor;
      }
    }
    return end;
  };
  for (const auto* start = findStartCode(data); start != end;) {
    const auto* payload = start + 3;
    start = findStartCode(payload);
    const auto* limit = start;
    while (limit > payload && limit[-1] == 0) {
      --limit;
    }
    if (limit > payload) {
      visit(payload, limit);
    }
  }
}

}  // namespace media_proxy
