# Native renderer prototype benchmark

Measured 2026-10-16 on Apple M1 Max (arm64).

kavio-native 0.1.0 protocol=1 filmcraft=f03e21556d8e3a7155b91892d958debd5255d7af
ffmpeg version 8.1.1 Copyright (c) 2000-2026 the FFmpeg developers

Each scene: 960×540, 30 fps, 180 frames (six seconds), three measured renders after one warm-up. Backend order alternates. Both paths use the same software H.264/CRF18 FFmpeg settings and AAC silence. The native binary is a release build. The final run was executed without other Kavio test or benchmark jobs.

| Scene | Browser | Native | Speedup | Full-video SSIM |
| --- | ---: | ---: | ---: | ---: |
| static-text | 2.349s | 0.304s | 7.74× | 0.997692 |
| animated-text | 2.368s | 0.508s | 4.66× | 0.997462 |
| image-dissolve | 3.206s | 0.676s | 4.74× | 0.998296 |

ffprobe counted all 180 frames at the expected dimensions for both paths. Static text prepared one surface and composited once; animated text prepared one surface and composited 180 times; the image dissolve prepared two surfaces and composited 180 times.

These results support the retained-surface/native-rendering prototype for this subset. They do not establish performance or parity for video layers, captions, masks, effects, custom fonts, 4K media or WASM preview. Full-frame SSIM includes the background; text rasterization differs from Chromium. Peak process memory was not benchmarked, and the surface budget is not a whole-process RSS limit.

Reproduce with `node scripts/benchmark-native.mjs` after the builds described in [README.md](README.md). Per-run timings, output videos, fixture JSON and version metadata are written to `.cache/native-benchmark/`. `summary.json` and `runs.json` contain the machine-readable measurements.

## Scanline parallelism check, 2026-12-27

This focused renderer measurement compares the preserved release binary with the
release build containing scanline partitioning. It writes raw RGB24 frames to
`/dev/null`, so it measures the native producer and excludes FFmpeg encoding.
The scene is one animated, alpha-blended full-frame rectangle with a 4° rotation
and 0.98 scale. It forces transformed compositing on every frame.

| Scene | Baseline | Scanline build | Wall-time improvement |
| --- | ---: | ---: | ---: |
| 1920×1080, 30 frames | 0.48s | 0.10s | 4.8× |
| 3840×2160, 8 frames | 0.51s | 0.10s | 5.1× |

The prior executable was copied to `/tmp/kavio-native-baseline-20261227` before
the rebuild. An independent six-frame 1920×1080 transformed scene had byte-for-byte
identical RGB24 output from both executables. These figures are local, short
producer-only checks. Use the full benchmark suite for encoded-video and
browser-comparison claims.

Follow-up tuning changed frame reset from threaded per-pixel filling to a
single-threaded exponential RGB pattern copy. Direct blits retain a 512k-pixel
thread threshold. Transformed regions use a 100k-pixel threshold and allocate
one worker per 100k pixels, capped at eight. This avoids paying for eight scoped
threads for every panel in long 1080p motion renders.

## End-to-end motion exports, 2026-12-27

On an Apple M1 Max with FFmpeg 8.1.1, the final tuned build exported five
animated layers at 30 fps. A panel, title, accent and two-part lower third
move, rotate and scale throughout the clip. Timings cover one serial run per
configuration from the render API call through MP4 completion. Validation
and fixture creation are excluded. Both H.264 encoders received the same
target bitrate, 8 Mbps at 1080p and 32 Mbps at 4K.

| Scene | Previous Rust + x264 | Tuned Rust + x264 | Tuned Rust + VideoToolbox | Overall speedup | Hardware SSIM vs previous |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1080p, 30 s, 900 frames | 13.51 s | 8.21 s | 7.62 s | 1.77× | 0.999944 |
| 4K UHD, 10 s, 300 frames | 18.33 s | 8.58 s | 7.16 s | 2.56× | 0.999879 |

The tuned CPU compositor accounts for most of the gain. VideoToolbox reduced
the remaining export time by 7% and 16% respectively. The initial parallel
implementation took 16.07 s at 1080p. Changing frame clearing and scaling
the worker count with the transformed area resolved that regression.

ffprobe confirmed dimensions, H.264, duration and decoded frame counts for
all six files. Software SSIM was 1.000000 at both sizes. Hardware rate control
produced different file sizes even at the same target, 18.56 vs 15.85 MB at
1080p and 5.82 vs 9.90 MB at 4K. Full-frame SSIM includes the flat background.
The results describe these synthetic graphics on one Mac. Real footage,
speech, captions, browser overlays and GPU compositing are outside this test.

Run from the built workspace with a matching protocol-2 baseline executable.

```sh
KAVIO_BASELINE_BINARY=/path/to/previous/kavio-native node scripts/benchmark-motion.mjs
```

Omit the baseline variable to compare the current software and hardware
paths. Use `--quick` for a 12-frame smoke test or `--software-only` to skip
VideoToolbox. The script writes scene JSON, MP4s, executable digests, frame
rates, byte counts and SSIM to `.cache/motion-benchmark`. Set
`KAVIO_BENCHMARK_OUT` to retain separate runs. The [measured results](motion-results.json)
include both executable hashes.
