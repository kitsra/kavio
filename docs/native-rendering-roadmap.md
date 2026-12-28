# Native rendering milestones

1. Feed local timestamped media into retained surfaces. Check moving overlapping layers with a known color sequence, offset, frame count, explicit audio, early EOF and cancellation. Keep decoder memory separate from the retained pixel budget.
2. Use core caption evaluation to drive text changes. Compare boundary frames against DOM output before expanding fonts, shaping and karaoke. Reject unrepresentable styles.
3. Probe codecs by opening a real session. Explicit hardware selection must fail closed. Measure decode, transfer and composite cost independently. The RGB pipe requires host copies. The experimental [Apple surface path](../native/metal/zero-copy.md) shares buffers across VideoToolbox and Metal for eligible inputs. Extend codec coverage and measure memory pressure before changing defaults. wgpu offers portable compute but adds a dependency and does not by itself solve codec interop.
4. The [static hybrid path](hybrid.md) has decoded comparisons with Chromium and a moving native plane between two browser graphics. Extend coverage to animated groups. Preserve z order and alpha semantics. Avoid splitting blend/matte groups that depend on the backdrop.
5. The parallel horizontal blur and row-based vertical pass have [paired RGB checks and timings](benchmark-results.md). [Shape masks](native-masks.md) have CPU, browser and Metal sample checks. Retained image masks support inversion and have CPU, Metal and shared decode tests. Gate transparent native exports and further color processing on pixel tests, scratch memory bounds and serial performance comparisons. Keep CPU as reference. Treat long-form deadlines and cache recovery as separate release gates.

## Integration notes for 28 December

- [Buffered video loops](rendering.md#looped-footage) share the reverse cache budget. Keep testing long intervals and high-rate 4K footage. [Shared decode](../native/metal/zero-copy.md#short-forward-loops) now retains short forward loops. Reverse and long intervals still need a device-side refill strategy.

- [Animated subject crop](schema.md#subject-crop) reframes after selecting the source picture. VideoToolbox supports oriented cover crops on both [RGBA and shared Metal paths](../native/metal/zero-copy.md). Mirrored matrices, arbitrary rotation and HDR remain outside this coverage.
- [Glyph coverage checks](native-fonts.md#glyph-coverage-diagnostics) run before the first surface. The next multilingual tests need deterministic declared fallback chains and glyph placement comparisons across script runs.
- [Metal protocol 12](native-effects.md) supports transition washes, inset wipes, circle and diamond irises, diagonal and clock wipes, bars, grids and tiles. GPU blur has raw RGB checks and a [paired microbenchmark](benchmark-results.md). Compound reveal and transform coverage remains partial.
- [Ten-minute paired hashes](benchmark-results.md#ten-minute-paired-frame-hashes-on-the-m1-max) matched before and after encoding on all four exports. Earlier decoded variation remains unexplained. Retain both hashes when reproducing it.

See [resuming a native CPU export](native-checkpoints.md) for opt-in range reuse, limits and cache storage.

- [Thirty-minute paired hashes](benchmark-results.md#thirty-minute-paired-frame-hashes-on-the-m1-max)
  localize one repeatability issue downstream of the Rust compositor.
  Compare pre-encoder YUV and encoded packet digests under controlled load.
- [Local caption files](subtitle-conversion.md#rendering-subtitle-files)
  now enter the shared inline evaluator. [Seeded scramble](native-text-motion.md#seeded-scramble)
  reuses that renderer's timed text surfaces. Validate additional script
  coverage and shaping before expanding automatic routing.

## Standalone and shared video inputs

The [standalone hardware decoders](../native/apple/README.md) handle H.264
and explicitly tagged 8-bit SDR HEVC Main with bounded B-frame reordering. Sync and
async readback share the format checks. The [shared Metal transport](../native/metal/zero-copy.md)
also handles bounded reordering. [Reverse windows](../native/apple/README.md#reverse-windows)
use standalone hardware decoding, including VFR, frame ranges and subject
crop. Arbitrary rotation and HDR color management remain open. Compare the three transports
with `KAVIO_BENCH_CODEC=hevc node scripts/benchmark-zero-copy.mjs --hevc-input --height=1080 --check-isolation`.

## Native overlap and transcript coverage

- [Overlapping video tracks](rendering.md#native-video-track-transitions)
  share clip-local timing with the core evaluator. All 36 presentations
  have compiler checks. A real crossfade has CPU, Metal and timed audio
  checks. Additional pixel comparisons across the catalog remain open.
- [Timed multilingual words](native-fonts.md#timed-multilingual-words) preserve separators in both renderers. Extend the pixel corpus beyond the tested Hebrew, Arabic and Japanese faces before broadening coverage claims.
- [Variable caption boxes](native-caption-scale.md#changing-cue-heights-and-gaps)
  handle no-wrap transcript cues and silent frames on CPU and Metal.
  Automatic wrapped height, scaled word layout and masks on changing boxes
  still require work.
- [Reverse playback and color metadata](benchmark-results.md#reverse-playback-and-decoder-color-metadata-on-m1-max)
  showed faster standalone readback from batched scanlines, with no clear
  end-to-end reversal improvement. Measure persistent sessions and bounded
  keyframe seek windows against the origin-based reference before enabling
  either. Preserve exact active-picture selection across VFR cuts.
