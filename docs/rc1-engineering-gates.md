# RC1 engineering qualification

The local source snapshot has Git tree `c062fb17ec6f2804ae4e8d58c3fd510146d6f841`.
The original package manifest identifies a dirty checkout of `a4cb922`.
Use the frozen worktree for media runs. The following evidence tooling is
kept outside that snapshot so it cannot change the engine under test.

## Linux ARM64 CPU

The [offline build script](../scripts/build-linux-arm64.sh) expects the pinned
Rust version on PATH, its rust-lld linker, the matching
`aarch64-unknown-linux-musl` Rust standard library, and the age-reviewed
crate sources described in the [native guide](../native/README.md#build).
It does not install a target or change a Cargo lockfile. Supply an absolute
path to a fresh output directory and to the unpacked, built source tree.
The two builds use separate target directories. A byte mismatch stops the
script before it produces the candidate executable.

```sh
scripts/build-linux-arm64.sh "$BUILD" "$RC"
(cd "$BUILD" && shasum -a 256 -c SHA256SUMS)
file "$BUILD/kavio-native"
```

Review the build inputs, file type and digest. Record the approved SHA-256
separately. Configure an immutable local ARM64 image ID and Chromium path as
in [Linux qualification](editor-compatibility.md#linux-native-cpu-qualification).
Run the strict check from the built RC worktree.

```sh
cd "$RC"
export KAVIO_TEST_LINUX_NATIVE="$BUILD/kavio-native"
export KAVIO_TEST_LINUX_NATIVE_SHA256="$REVIEWED_SHA256"
node scripts/verify-composition-linux.mjs --qualify
```

Require the complete named matrix, zero skips and successful CPU playback.
A portable pass or matching pair of build hashes alone cannot close this gate.

## Encoder repeatability

Run on an idle Apple Silicon host with the native release renderer and
FFmpeg. Use a fresh directory per encoder. For each profile the benchmark
renders one warmup and three measured exports. The isolation monitor rejects
samples that overlap another build or media job. Retain the exclusion list.
Do not compare file hashes between software and hardware codecs.

```sh
export KAVIO_BENCHMARK_OUT="$EVIDENCE"
node scripts/benchmark-video.mjs --height=720 --fps=24 --seconds=240 --pip \
  --decoder=software-prefetch --encoder=videotoolbox --hash-yuv \
  --check-isolation --retain-all --verify-repeatability
node scripts/encoder-repeatability.mjs \
  "$EVIDENCE/720p24-240s-pip-videotoolbox/results.json" \
  "$EVIDENCE/recheck.json" --require-bitstream
```

Repeat with `--encoder=software` and the corresponding directory suffix.
The [retained-output verifier](../scripts/encoder-repeatability.mjs) decodes
the four exports independently and compares packet timestamps and payloads
against the warmup. Its default requires identical RGB, planar YUV and decoded
video. Add `--require-bitstream` to require matching compressed video packets.
The verifier writes diagnostic results before returning a failed repeatability
verdict. Missing evidence, invalid timing and changed files fail validation.

Keep new test videos at or below 300 seconds. Use 10 seconds for a smoke
check and 60 seconds for the routine comparison. The historical 30-minute
reproduction omitted `--retain-all` to bound storage. The [rolling check](../scripts/encoder-observation.mjs)
records ordered video packet timestamps and payload digests before each
output is reused. It compares all four stages including the warmup. This
mode keeps the last video and the per-round observations. It cannot provide
independent redecoding of the earlier outputs. Neither check establishes
audio sample identity, metadata identity or cross-host determinism.

## Local evidence on 28 December 2026

The Apple M1 Max run used 720p24 H.264, software prefetch, two simultaneous
videos, captions and the same fixture digest for both encoders. Each output
contained 5,760 frames. Every accepted round had zero start and duration
drift. Three overlapping attempts were excluded across both profiles.

| Four-minute profile | Native RGB | Planar YUV | AVC picture slices | Decoded frames | Complete video packets |
| --- | --- | --- | --- | --- | --- |
| Software H.264 | Same | Same | Same | Same | Same |
| VideoToolbox H.264 | Same | Same | Same | Same | Different |

Each of the three measured hardware exports differed from warmup in exactly
one packet, at index zero. The first AVC packet contained an unregistered
user-data SEI message (NAL type 6, payload type 5) and an IDR slice. The
SEI bytes changed while the IDR slice matched. FFmpeg packet-copy hashing
of types 1–5 also matched across the four complete videos. This diagnostic
does not remove metadata from the exports. Keep strict packet verification
enabled for reproducible outputs. The historical 30-minute mismatch involved
different decoded pictures and cannot be explained by this short-run result.

### Linux ARM64 result

The static musl executable built from the frozen source has SHA-256
`e3bd98a027a79ee8a898b1ef4b33357ef858d7d64c1bd61b0c81979904597535`.
It matched across two clean targets and a third build in a different
checkout directory after remapping source paths. The original build before
path remapping also passed the full matrix.

The approved Rust 1.95.0 ARM64 musl standard library archive dated
2026-04-16 matched SHA-256
`f6710416ed9a7d5cf2a15efa761eb79a1deeb43f9961bbe05cc97bec4ef9064a`.
The build used 23 locked registry crates, verified against the existing
age audit and checksums. No package versions changed.

The local Linux ARM64 image
`sha256:bc526499c6f17854227e39032c94939e823d52d13015fafcc8c77824e6611f17`
ran the complete 90-test matrix with no skips. It covered 20 browser
presets, the poster, two native presets and nine CPU playback and semantics
cases. Linux Rust passed 67 tests. The Metal test now requires Linux to
report the unsupported platform and macOS to report the stale protocol.
Both must produce the expected CPU fallback pixel. The four macOS Metal
integration tests passed. These results cover ARM64 only.

### Long-form hardware result

[VideoToolbox evidence](../benchmarks/results/rc1-encoder-videotoolbox-1800s.json)
reproduced the historical failure with the same fixture digest on the M1 Max.
All four runs passed isolation with zero excluded attempts. Each used the
same RC1 native binary and produced 43,200 frames. The native RGB stream
and the planar YUV frame hashes matched across all four exports. Start
and duration drift were zero. There were four different compressed packet
digests, three AVC picture digests and three decoded video digests.

| Compared with warmup | Changed video packets | AVC picture slices | Decoded video |
| --- | ---: | --- | --- |
| Run 1 | 1 | Same | Same |
| Run 2 | 43,199 | Different | Different |
| Run 3 | 43,199 | Different | Different |

These observations put the first picture divergence after the YUV split
and before playback decoding. They do not distinguish FFmpeg's hardware
bridge, the driver, rate control or hardware scheduling. Treat hardware
encoding as an explicit performance option. Removing supplemental metadata
does not solve the long-form failure.

Run the [profile check](../scripts/verify-encoder-profile.mjs) on saved
reports. Supply the duration in seconds as the last argument for short tests.
The following command checks archived 30-minute evidence only. Select the intended encoder explicitly
and use the independently recorded native and fixture hashes. A mismatch
at any stage must fail even when the file plays successfully.

```sh
node scripts/verify-encoder-profile.mjs "$RESULTS" software \
  bb9ec7a7fd88cee2d607cbde0e92a1f075be1c251c99b5b37ab8a57ecee93af7 \
  a2416d68b861fb7a49ef79a3a9295db4ec1406ed094c67f11cd13393b503ca0b
```

### Short regression fixture

For new checks use the 10-second 720p24 PiP fixture first. It reproduced a
hardware picture difference in one of four isolated exports. Run the command
above with `--seconds=10` in a new directory per encoder. The stable software
check for that fixture is:

```sh
node scripts/verify-encoder-profile.mjs "$EVIDENCE/720p24-10s-pip-software/results.json" software \
  bb9ec7a7fd88cee2d607cbde0e92a1f075be1c251c99b5b37ab8a57ecee93af7 \
  996aeb55fafc09bfbdc38afd8a24bbe084fd580462e3a8f2bc89e86637a189ba 10
```

With `--retain-all`, run `node scripts/compare-retained-video.mjs DIRECTORY NEW_JSON --include-warmup`
to locate the first and worst changed frames. Inspect the complete packet
and picture digests even when the PSNR comparison finds no changed frames.

| Fixture | Software H.264 | VideoToolbox H.264 |
| --- | --- | --- |
| 10 seconds | [All four matched](../benchmarks/results/rc1-encoder-software-10s.json) | [Two decoded outputs](../benchmarks/results/rc1-encoder-videotoolbox-10s.json). Run 2 differed on 239 of 240 frames, starting at frame 1. |
| 60 seconds | [All four matched](../benchmarks/results/rc1-encoder-software-60s.json) | [Two decoded outputs](../benchmarks/results/rc1-encoder-videotoolbox-60s.json). Warmup differed from the three matching measurements on 700 of 1,440 frames, starting at frame 740. |

All 16 exports were isolated. The software comparisons include the warmup,
all measured runs, complete video packets and decoded pictures. All software
runs also had zero audio/video start and duration drift. The 60-second fixture
digest is `b1524a9765a0252dd3baa00efc1f53c99dbfee1fc94b4dd4c7c7876861280b20`.
The long software run was stopped when the clip limit changed. It supplies
no release evidence. Use the existing software default for repeatable jobs.
Strict hardware repeatability remains open.
