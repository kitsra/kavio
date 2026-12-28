#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
out=${1:-"$root/../target/release"}
mkdir -p "$out"
stage=$(mktemp -d "$out/.metal-build.XXXXXX")
trap 'rm -rf "$stage"' EXIT
xcrun --sdk macosx clang -O3 -Wall -fobjc-arc -framework CoreGraphics -framework Foundation -framework Metal -framework AVFoundation \
    -framework VideoToolbox -framework CoreVideo -framework CoreMedia -framework IOSurface \
    -Wno-deprecated-declarations "$root/sink.m" "$root/device-video.m" -o "$stage/kavio-metal"
cp "$root/composite.metal" "$stage/"
mv "$stage/composite.metal" "$out/"
mv "$stage/kavio-metal" "$out/"
