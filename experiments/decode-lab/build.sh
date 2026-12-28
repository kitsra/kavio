#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export KAVIO_DECODE_LAB_BIN=${KAVIO_DECODE_LAB_BIN:-"$root/kavio-vt-metal"}
exec sh "$root/../../native/metal/build-async.sh" "$(dirname "$KAVIO_DECODE_LAB_BIN")"
