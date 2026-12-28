#!/bin/sh
set -eu
cd "$(dirname "$0")"
sh ../../native/metal/build.sh "$1"
cp "$1/kavio-metal" "$1/metal-sink"
