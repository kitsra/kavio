#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
mkdir -p "$root/target/release"
exec xcrun --sdk macosx clang -fobjc-arc -O2 -Wall -Wextra -Werror -Wno-deprecated-declarations "$root/apple/kavio-vt-decode.m" -framework Foundation -framework AVFoundation -framework CoreMedia -framework CoreVideo -framework VideoToolbox -o "$root/target/release/kavio-vt-decode"
