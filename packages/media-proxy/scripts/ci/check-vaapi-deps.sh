#!/usr/bin/env bash
# Verify the dynamic dependencies of the Linux FFmpeg libraries being installed or bundled.
set -euo pipefail

mode="$1"
shift
dynamic="$(readelf -d "$@")"
for library in libva libva-drm; do
  if grep -Eq "\(NEEDED\).*\[${library}\.so(\.[0-9]+)*\]" <<<"$dynamic"; then
    if [ "$mode" = absent ]; then
      echo "Software FFmpeg must not depend on $library. Rebuild with MEDIA_PROXY_BUILD_VAAPI=0." >&2
      exit 1
    fi
  elif [ "$mode" = required ]; then
    echo "VA-API FFmpeg is missing a dynamic dependency on $library." >&2
    exit 1
  fi
done
