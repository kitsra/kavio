#!/bin/sh
# Build the engine and lab from a single private snapshot. No shared Cargo target.
set -eu
cd "$(dirname "$0")"
root=$(cd ../.. && pwd)
out=${1:?pass an empty absolute build directory}
case "$out" in /*) ;; *) exit 2;; esac
mkdir -p "$out"
mkdir "$out/engine"
for item in src vendor .cargo Cargo.lock Cargo.toml rust-toolchain.toml; do
    cp -R "$root/native/$item" "$out/engine/"
done
cp bridge.rs "$out/engine/src/"
printf '\nmod bridge;\n' >> "$out/engine/src/lib.rs"
cat >> "$out/engine/src/transitions.rs" <<'RS'

pub(super) fn lab_inverse(l: &Layer, s: &State) -> Option<[[f32;3];3]> {
    inverse(matrix(l, s, &Effects::default()))
}
RS
mkdir "$out/engine/src/bin"
cp driver.rs "$out/engine/src/bin/metal-lab.rs"
if [ -x "$root/.cache/rust-1.95.0/toolchain/bin/cargo" ]; then
    export PATH="$root/.cache/rust-1.95.0/toolchain/bin:$PATH"
fi
(cd "$out/engine" && CARGO_TARGET_DIR="$out/target" cargo build --bins --release --locked --offline)
cp "$out/target/release/kavio-native" "$out/target/release/metal-lab" "$out/"
sh compile-metal.sh "$out"
