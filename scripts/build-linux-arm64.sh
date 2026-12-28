#!/bin/sh
# Build the same locked native source twice. No network or toolchain installation.
# Usage: scripts/build-linux-arm64.sh NEW_OUTPUT_DIRECTORY [SOURCE_ROOT]
set -eu
[ "$#" -ge 1 ] && [ "$#" -le 2 ] || { echo "Expected a new output directory and optional source root" >&2; exit 2; }
root=$(CDPATH= cd -- "${2:-$(dirname "$0")/..}" && pwd)
target=aarch64-unknown-linux-musl
version=$(sed -n 's/^channel = "\(.*\)"/\1/p' "$root/native/rust-toolchain.toml")
# Do not let a rustup proxy download a missing toolchain.
export RUSTUP_AUTO_INSTALL=0 CARGO_NET_OFFLINE=true
case "$(rustc --version)" in
  "rustc $version "*) ;;
  *) echo "Use the Rust version pinned in native/rust-toolchain.toml" >&2; exit 1 ;;
esac
sysroot=$(rustc --print sysroot)
host=$(rustc -vV | sed -n 's/^host: //p')
lld="$sysroot/lib/rustlib/$host/bin/rust-lld"
[ -x "$lld" ] && [ -f "$sysroot/lib/rustlib/$target/lib/self-contained/libc.a" ] || {
  echo "Missing rust-lld or the approved $target Rust standard library" >&2; exit 1;
}
[ -d "$root/native/vendor/registry" ] || { echo "Missing reviewed offline crate sources" >&2; exit 1; }
mkdir -- "$1"
out=$(CDPATH= cd -- "$1" && pwd)
cd "$root/native"
rustc -vV > "$out/compiler.txt"
cargo -V >> "$out/compiler.txt"
# Target flags apply to the cross build only. Host build scripts use the host linker.
unset RUSTFLAGS CARGO_ENCODED_RUSTFLAGS
export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER="$lld"
# Use separate arguments so absolute source paths containing spaces stay intact.
# The explicit target keeps these flags off the host build scripts.
sep=$(printf '\037')
export CARGO_ENCODED_RUSTFLAGS="-Clinker-flavor=ld.lld${sep}-Clink-self-contained=yes${sep}--remap-path-prefix=$root/native=/kavio/native"
for pass in first second; do
  cargo build --release --locked --offline --target "$target" --target-dir "$out/$pass"
done
binary="$target/release/kavio-native"
cmp "$out/first/$binary" "$out/second/$binary"
cp "$out/first/$binary" "$out/kavio-native"
cd "$out"
shasum -a 256 kavio-native > SHA256SUMS
cat SHA256SUMS
