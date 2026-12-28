#!/bin/sh
set -eu
cd "$(dirname "$0")"
out=${1:-../target/release}
mkdir -p "$out"
exec xcrun --sdk macosx clang -fobjc-arc -O2 -Wall -Wextra -Werror -Wno-deprecated-declarations \
  async-decode.m -framework Foundation -framework AVFoundation -framework CoreMedia \
  -framework CoreVideo -framework IOSurface -framework Metal -framework VideoToolbox \
  -o "${KAVIO_DECODE_LAB_BIN:-$out/kavio-vt-async}"
