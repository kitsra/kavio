#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/kavio-decode-lab.XXXXXX")
trap 'rm -rf "$work"' EXIT
bin="$work/kavio-vt-metal"
KAVIO_DECODE_LAB_BIN="$bin" sh "$root/build.sh"
ffmpeg -v error -y -f lavfi -i color=c=black:s=64x64:r=30 -frames:v 1 -vf 'drawbox=x=0:y=0:w=64:h=32:color=red:t=fill,drawbox=x=0:y=32:w=64:h=32:color=blue:t=fill' -c:v libx264 -bf 0 -pix_fmt yuv420p "$work/stripes.mp4"
"$bin" --input "$work/stripes.mp4" --width 64 --height 64 --fps 30 --verify > "$work/output.bgra" 2> "$work/diagnostics.json"
test "$(wc -c < "$work/output.bgra" | tr -d ' ')" = 16384
rg '"frames":1,"iosurfaces":1,"cpu_pixel_locks":0,"gpu_readbacks":1' "$work/diagnostics.json" >/dev/null
set -- $(od -An -tu1 -j $((16 * 64 * 4 + 32 * 4)) -N 4 "$work/output.bgra")
test "$3" -gt 180; test "$1" -lt 80
set -- $(od -An -tu1 -j $((48 * 64 * 4 + 32 * 4)) -N 4 "$work/output.bgra")
test "$1" -gt 180; test "$3" -lt 80
echo 'decode-lab: verified IOSurface to Metal transfer and upright BGRA output'
# Eleven distinct input frames exercise wraparound and the final partial queue.
ffmpeg -v error -f lavfi -i testsrc2=s=160x90:r=24 -frames:v 11 -c:v libx264 -bf 0 -pix_fmt yuv420p "$work/motion.mp4"
set -- --input "$work/motion.mp4" --width 160 --height 90 --fps 24
"$bin" "$@" --rgba > "$work/sync"
"$bin" "$@" --async --rgba > "$work/async" 2> "$work/async.json"
cmp "$work/sync" "$work/async"
test "$(wc -c < "$work/async" | tr -d ' ')" = 633600
grep -q '"depth":4' "$work/async.json"
"$bin" "$@" --async > "$work/no-output" 2> "$work/device.json"
test ! -s "$work/no-output"
grep -q '"gpu_readbacks":0' "$work/device.json"
echo 'decode-lab: verified asynchronous order, drain and device-only path'
