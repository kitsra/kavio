#!/bin/sh
set -eu
[ "$#" = 4 ] || { echo "usage: $0 <h264-or-sdr-hevc-main-file> <width> <height> <fps>" >&2; exit 64; }
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
sh "$root/apple/build-vt-decode.sh"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
"$root/target/release/kavio-vt-decode" --input "$1" --width "$2" --height "$3" --fps "$4" >"$tmp/out.rgba" 2>"$tmp/diagnostics.json"
test -s "$tmp/out.rgba"; rg '"hardware":true' "$tmp/diagnostics.json" >/dev/null
