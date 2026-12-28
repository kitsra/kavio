# Benchmark ledger

Historical single runs on Apple M1 Max, seconds. These are comparison points, not acceptance measurements.

| Workload | Kavio | HyperFrames | Remotion |
|---|---:|---:|---:|
| 1080p30 motion, 30 s | 7.62 | 13.10 | 83.93 |
| UHD30 motion, 10 s | 7.16 | 14.20 | 29.33 |
| 360p24 captions, 120 s | 40.08 | 42.37 | 274.21 |

The editor reused 24 scenes in 1.59 s and 23 in 3.30 s. See [editor methodology](local-editor.md) and [native measurements](../native/BENCHMARKS.md). Competitor figures above were supplied with the task. Rate control, font rasterization, startup and cache boundaries matter. These fixtures do not establish general performance.

## Paired motion regression · 27 December 2026

Apple M1 Max, FFmpeg 8.1.1, H.264 VideoToolbox with software fallback disabled. The reference is the local release executable saved before this work, not a tagged release. The candidate includes the required hardware decoder option. Neither binary decodes media for this fixture. The test uses only motion graphics. Both binaries use the same current TypeScript compiler and host pipeline.

| Motion fixture | Prior median | Candidate median | Range | Median absolute deviation | Change | Throughput | First RGB frame |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1080p30, 900 frames | 7.615 s | 7.708 s | 7.699–7.744 s | 0.009 s | +1.22% | 116.76 fps | 7.49 ms |
| UHD30, 300 frames | 7.745 s | 7.190 s | 7.152–7.261 s | 0.037 s | −7.17% | 41.73 fps | 18.19 ms |

[Machine-readable measurements](../benchmarks/results/m1-max-2026-12-27.json) include warmups, per-run timings and binary hashes. The 4K reference ranged from 6.954 to 11.772 s with MAD 0.790 s. Its last run was unusually slow. Do not interpret the median difference as a reliable improvement. Against the historical single runs the candidate took 1.16% longer at 1080p and 0.41% longer at 4K.

Each pair ran serially in alternating order after one warmup per binary. Three measured exports per binary and size. Every decoded frame count matched and paired FFmpeg SSIM was 1.000000. Neither median crossed the 5% regression threshold. Both throughput targets remain open. First-frame time starts at native process launch and ends at the first complete frame received, excluding scene compilation. Capture and encoding overlap.

```sh
KAVIO_BASELINE_BINARY=/absolute/path/to/previous/kavio-native node scripts/benchmark-motion.mjs --regression
```

The runner writes per-run stage timings, file sizes, effective container bitrates, binary hashes and summaries under .cache/motion-benchmark. Without a reference binary it compares against the historical single runs. Set KAVIO_BENCHMARK_OUT to keep runs separate.
The motion runner records a digest of each composition and checks executable
hashes before and after each timed export. A rebuild during the run invalidates
the comparison. Use a fresh output directory for each run.

## Native caption and PiP fixtures

Each row uses three serial measured exports after one warmup. The input is generated 640×360 H.264 test footage with a 48 kHz tone. A second 320×180 color-bar stream moves across the canvas for PiP. Every second has three timed words. The 1080p output numbers measure upscaling and compositing. They do not measure native-resolution camera footage, transcription or semantic lip sync.

| Fixture | Median | Range | Throughput |
|---|---:|---:|---:|
| 1080p30, 5 s, VideoToolbox | 1.276 s | 1.257–1.281 s | 117.58 fps |
| Same with moving PiP | 1.571 s | 1.552–1.619 s | 95.51 fps |

```sh
node scripts/benchmark-video.mjs --encoder=videotoolbox --seconds=5
node scripts/benchmark-video.mjs --encoder=videotoolbox --seconds=5 --pip
node scripts/benchmark-video.mjs --encoder=videotoolbox --height=720 --fps=24 --seconds=120 --sample-resources
```

Choose --height=720, 1080 or 2160, --fps=24, 30 or 60 and --seconds=120, 600 or 1800. Use --source=/absolute/path/to/clip.mp4 for a local file with audio long enough for the fixture. The 500 MiB source cap still applies. Default encoding is software. The optional 500 ms process-tree sample sums RSS including shared pages and samples OS CPU estimates. It introduces observer overhead. The video benchmark checks decoded frames and stream start and duration deltas. It does not check individual audio events. The motion benchmark also accepts `--sample-resources`. Both report null for sampled metrics if no interval completes. Both scripts accept `--sample-gpu` for a separate 500 ms macOS IOAccelerator device utilization sample. It records the busiest device at each tick across all processes. Missing counters yield null, and zero means an observed idle GPU. These readings include other applications and do not measure VideoToolbox encoder utilization. The samples add overhead. Historical runs without this flag have no GPU figures.

## Coverage limits

Existing companion runners cover [transition comparisons](../native/README.md), [Remotion](../benchmarks/remotion/README.md) and [editor cache changes](local-editor.md). Full-length paired HyperFrames and Remotion runs, full resolution and length sweeps, HTML and React throughput, general effects, preview pacing, encoder utilization and release-to-release comparisons remain open. Later entries document narrower checks including a VMAF smoke test.

### Two-minute native run

The 720p24 synthetic caption fixture ran in 11.215 s at the median (10.723–11.240 s), or 256.80 output fps. Each measured file contained 2,880 decoded video frames, 120 s on both streams and 123,007,069 bytes. The highest sampled process-tree RSS was 675,872 KiB. Mean sampled CPU per run was 307–314% across cores. These observations preceded the change to streaming output checksums. The fixture differs from the historical multi-scene editor benchmark above.

## Three-engine title study

Run `node benchmarks/remotion/motion.mjs`, then `node benchmarks/remotion/verify-motion.mjs` from the workspace. Requires the reviewed local Remotion project, Chrome and HyperFrames CLI. Override KAVIO_BENCHMARK_CHROME or HYPERFRAMES_CLI if needed. No install step is run. The default is 1280×720, 24 fps and 48 frames. Use --height=1080 --fps=30 --seconds=30 for a longer title workload. This is a separate fixture from the five-layer regression suite.

| Engine | Median | Measured range | SSIM vs Rust | PSNR vs Rust |
|---|---:|---:|---:|---:|
| Kavio Rust + VideoToolbox | 0.380 s | 0.349–1.079 s | Reference | Reference |
| HyperFrames 0.10.69 | 4.968 s | 3.982–6.797 s | 0.996019 | 34.50 dB |
| Remotion 4.0.535 | 6.161 s | 6.035–6.373 s | 0.996994 | 35.03 dB |

One warmup and three measured exports per engine in rotating serial order. Each uses the same bundled Inter file, title, size, background and sampled Kavio transforms. Hardware paths requested an 8 Mbps H.264 target. Kavio and Remotion used their Node APIs. HyperFrames includes CLI startup. Remotion selection is included and its one-time 5.883 s bundle is excluded. The short clip is startup-sensitive, the native timings varied substantially and silent audio handling differs. HyperFrames logged a non-blocking HTTP 404. Verification checked decoded frame counts and visible title positions at start, middle and end of the last run. No claim of identical typography or universal speed follows from these numbers.

## Required hardware decode comparison

Both runs used byte-identical synthetic 1920×1080 H.264 footage without B-frames, inline captions and hardware H.264 encoding. One warmup and three serial measurements per decoder. All outputs had 150 decoded frames and matching stream durations.

| Decoder | Median | Range | Throughput |
|---|---:|---:|---:|
| FFmpeg software | 1.188 s | 1.168–1.193 s | 126.30 fps |
| Required VideoToolbox | 1.584 s | 1.577–1.661 s | 94.72 fps |

The hardware path took 33% longer here. It still converts BGRA to RGBA and sends pixels through a pipe. The final exports compared at SSIM 0.972208. Investigate color conversion and frame alignment before enabling automatic hardware decoding. Nothing in this run isolates the cause of the pixel differences. The separate native cut integration test checks the onset of a tone against the first blue picture after trimming five frames, with one-frame tolerance.

```sh
node scripts/benchmark-video.mjs --encoder=videotoolbox --seconds=5 --matched-input --decoder=software
node scripts/benchmark-video.mjs --encoder=videotoolbox --seconds=5 --matched-input --decoder=videotoolbox
```

## FilmCraft integration check on Apple M1 Max, 2026-12-27

[All observations and warmups](../benchmarks/results/filmcraft-m1-max-2026-12-27.json) compare a saved pre-parity native binary with the build including reverse playback and text backgrounds. The synthetic motion fixture exercises the existing forward path. Serial alternating runs used one warmup per binary per size, VideoToolbox and the same FFmpeg 8.1.1 installation. Values are wall-clock seconds. MAD is median absolute deviation.

| Format | Samples per binary | Baseline median | Candidate median | Candidate MAD | Candidate fps | Change |
|---|---:|---:|---:|---:|---:|---:|
| 1080p30, 900 frames | 3 | 7.483 | 7.635 | 0.031 | 117.88 | +2.02% |
| 2160p30, 300 frames | 3 | 7.068 | 7.565 | 0.181 | 39.66 | +7.04% |
| 2160p30, repeat | 5 | 6.985 | 7.113 | 0.080 | 42.17 | +1.83% |

The initial 4K run crossed the 5% investigation threshold and included a 10.266 s sample. Repeating with `--height=2160 --runs=5` narrowed the candidate range to 7.004–7.194 s. The slowdown above 5% did not reproduce. Its cause remains unknown. Every measured pair had SSIM 1.0 and the expected decoded frame count. Neither throughput target was reached. This comparison does not measure new text effects, reverse decoding, editor responsiveness, audio sync or competitor performance.

## CPU blur microbenchmark on Apple M1 Max, 2026-12-27

[Five measured pairs plus one warmup pair](../benchmarks/results/blur-m1-max-2026-12-27.json) rendered twelve 1920×1080 RGB24 frames with a moving translucent 1600×840 rectangle and animated blur from 4 to 26 pixels. The previous column scan took a median 462.735 ms (MAD 7.848 ms). Parallel horizontal rows and contiguous vertical accumulation took 293.706 ms (MAD 2.927 ms), **36.5% less wall time**. All twelve runs produced identical RGB byte counts and SHA-256 hashes. The timing includes process startup and draining and hashing the output. It excludes video decoding, encoding and browser capture.

To reproduce, build the release binaries with the reviewed offline Rust toolchain, then run the following from the repository root.

```sh
KAVIO_BASELINE_BINARY=/path/to/old/kavio-native KAVIO_NATIVE_BINARY=/path/to/new/kavio-native node scripts/benchmark-blur.mjs
```

## Repeating editor measurements

Run `node scripts/benchmark-editor-snapshot.mjs .cache/editor-run-01` with a fresh destination after building the workspace. It copies built Kavio packages and editor files into that directory, links only the existing Playwright and FFmpeg dependencies, then runs the two-minute workload serially. Each of four rounds starts with an empty scene cache and performs a full render, unchanged re-export and one-word revision. Round zero is warmup. The runner checks actual decoded frames, timestamps, output hashes and expected scene reuse counts before reporting medians and MAD. Avoid rebuilding while the snapshot is being created.

## Two-minute editor results on Apple M1 Max, 2026-12-27

[All runs including warmups and the interrupted live-build comparison](../benchmarks/results/editor-m1-max-2026-12-27.json). Three measured rounds per frozen build. Each cell gives the median and median absolute deviation in seconds. The 640×360, 24 fps fixture contains two synthetic sources, 360 timed words and 24 five-second scenes. The unchanged and revised cases reused 24 and 23 scenes respectively.

| Build | Empty cache | Unchanged | One word changed |
|---|---:|---:|---:|
| Corrected join timestamps | 40.388 ± 0.022 | 1.646 ± 0.045 | 3.496 ± 0.089 |
| Also reuse encoded soundtrack | 40.599 ± 0.207 | 0.278 ± 0.001 | 2.097 ± 0.066 |
| Also reuse identical caption frames | 23.804 ± 0.034 | 0.272 ± 0.002 | 1.348 ± 0.010 |

All 36 frozen exports decoded to 2,880 frames with 120 seconds of audio and zero reported start offset. The initial rerun on the live workspace was excluded because concurrent changes invalidated all scene keys. The first frozen build's revision median was 6% slower than the historical 3.30 s run. Encoding the same audio again on visual edits consumed much of the revision time. The final three revisions took 1.338–1.371 s.

Separating the audio mux changed container hashes. The first full measured exports before and after that change had matching encoded video and AAC stream hashes and matching decoded audio hashes. Caption reuse then preserved the complete MP4 SHA-256 on all twelve corresponding exports. These are browser-overlay and FFmpeg editor timings. They do not measure Rust caption speed or the competing products.

## DOM playback and sampled native fidelity

Run `node scripts/benchmark-preview.mjs` with the built workspace and a local native release executable. [M1 Max measurements](../benchmarks/results/preview-m1-max-2026-12-27.json) use headless Chromium 133, eight moving rectangles at 1280×720 and 60 fps for two seconds. Each mode had one warmup and three measured playbacks. The observer counts distinct playhead frames sampled on browser animation callbacks. This is a presentation scheduling test, not a physical display measurement.

The interval scheduler reached a median 56.72 fps (MAD 0.44). Switching to animation callbacks reached 59.56 fps (MAD below 0.01). Five sampled preview PNGs compared with decoded native H.264 frames produced SSIM 0.999869–0.999938 and PSNR 62.11–67.87 dB. The fixture excludes video decoding, audio and typography, so these results do not establish a 60 fps guarantee for media-heavy projects.

## Software decode prefetch with native captions

[Paired M1 Max results](../benchmarks/results/prefetch-m1-max-2026-12-27.json) use a synthetic five-second 1080p30 H.264 source, inline word highlights and a VideoToolbox H.264 encoder. Each path ran one warmup and three measured samples in alternating order. Synchronous decoding took a median 1.339 s (MAD 0.018 s, 112.04 fps). One-frame software prefetch took 0.943 s (MAD 0.015 s, 159.13 fps). Both paths decoded 150 output frames, reported zero stream duration difference and produced matching decoded video hashes in every pair. The short sampling interval provides too few RSS observations for a peak-memory conclusion. This is a different fixture from the 30-second motion graphics target.

```sh
node scripts/benchmark-video.mjs --encoder=videotoolbox --matched-input --seconds=5 --compare-prefetch --sample-resources
```

## Local HTML and React effects

Run `node scripts/benchmark-authoring.mjs` after building the workspace. The default clip animates a masked gradient with a drop shadow and blur over two seconds at 720p24. Use `--height=1080 --fps=30 --seconds=10` to vary the workload. Both paths use the same local Chromium capture and software H.264 CRF 18 pipeline. Driver construction, browser startup and rendering are included. Validation runs after timing.

[The M1 Max measurements](../benchmarks/results/authoring-m1-max-2026-12-27.json) alternate order with one warmup and three measured exports per mode. Local CSS animation took 0.995 s median (MAD 0.002 s) and React static frame markup took 1.078 s (MAD 0.024 s). All 48 decoded frames were distinct and their hashes repeated within each mode. CSS transform sampling and inline React transforms did not match exactly. Every cross-mode pair measured SSIM 0.999273 and PSNR 59.25 dB. The checks require SSIM of at least 0.995 and PSNR of at least 45 dB for this fixture.

## Motion regression with interference checks

[Raw results including all slow runs, warmups and the retried sample](../benchmarks/results/motion-isolation-m1-max-2026-12-27.json) use a frozen candidate with software prefetch support and the saved local pre-parity executable. The fixture uses no video input or rounded borders. These figures predate the native text motion change. Both executables ran with the same host and alternating serial order. Run the existing motion regression command with `--check-isolation` to sample other media, test and build jobs once per second. It waits for a quiet interval and records overlapped samples in `excluded.json` before retrying them. Short-lived work and unrelated system load can escape detection.

| Test | Measured runs per binary | Prior median | Candidate median | Candidate MAD | Change |
|---|---:|---:|---:|---:|---:|
| 1080p30 | 3 | 7.398 s | 7.654 s | 0.0004 s | +3.45% |
| UHD30 initial | 3 | 7.080 s | 8.755 s | 1.741 s | +23.66% |
| UHD30 repeat during external workspace tests | 5 | 7.295 s | 9.351 s | 2.303 s | +28.18% |
| UHD30 with isolation checks | 3 | 7.335 s | 7.441 s | 0.016 s | +1.45% |

Two concurrent workspace test runs were observed during the five-pair repeat. The monitored comparison retried a candidate render of 8.094 s after detecting another media process. The large slowdown did not reproduce under the monitor. The initial outlier's precise cause remains unknown. All monitored pairs measured SSIM 1.0. Across initial and repeat runs SSIM ranged from 0.999901 to 1.0. All frame counts matched. Throughput was 117.59 fps at 1080p and 40.32 fps for the monitored UHD run. Both speed targets remain open.

## Thirty-minute native caption planning

`node scripts/benchmark-caption-plan.mjs` compiles a 1080p60 timeline with 1,800 cues and 5,400 distinct word states. It measures the TypeScript scene compiler alone. It does not decode or export a thirty-minute video. [M1 Max measurements](../benchmarks/results/caption-plan-m1-max-2026-12-27.json) use a warmup and five serial samples per version. Evaluating at fixed caption boundaries reduced median planning time from 360.33 ms (MAD 7.82 ms) to 49.62 ms (MAD 1.82 ms). All twelve native scene hashes were identical. Animated captions and transition overlaps still use frame-by-frame evaluation.

## Motion regression after the native shape mask changes

The [full measurements and rejected samples](../benchmarks/results/motion-shape-masks-m1-max-2026-12-27.json) compare a frozen shape-mask build with the saved pre-parity executable on the M1 Max. Each binary used the same TypeScript host and VideoToolbox H.264 encoding. The standard motion fixture exercises the CPU compositor. It does not contain masks. This run predates the later Metal color and end-trim changes.

| Fixture | Baseline median | Candidate median | Candidate MAD | Change | Candidate throughput |
|---|---:|---:|---:|---:|---:|
| 1080p30, 900 frames | 7.795 s | 8.144 s | 0.041 s | +4.48% | 110.51 fps |
| UHD30, 300 frames | 7.190 s | 7.401 s | 0.025 s | +2.94% | 40.54 fps |

One warmup and three measured runs per binary and size ran serially in alternating order. The isolation monitor excluded nine overlapping attempts. All accepted pairs had SSIM 1.0 and complete decoded frame counts. Neither speed target was met. The 1080p result is 6.88% slower than the historical 7.62 s single run. The paired baseline itself ran slower than that historical observation. The paired slowdown remains below 5% and merits continued tracking.

The motion script now probes stream start and duration deltas, video bitrate, SSIM and PSNR outside the timed interval. Add `--vmaf` to a paired comparison when FFmpeg provides libvmaf. A separate 12-frame 1080p smoke run exercised these new probes with one warmup and three measured pairs. It reported SSIM 1, infinite PSNR, VMAF 98.794364 and zero start and duration deltas. The soundtrack is silent, so these deltas measure container timing only.

## CPU transform specialization

The Rust scanline renderer now selects the plain transform loop once per layer. When a layer has no effects, this skips mask, reveal, filter and blur checks inside the pixel loop and skips blending invisible samples. Tests compare against the general kernel with a full-coverage mask for solid and translucent surfaces.

[Paired M1 Max results](../benchmarks/results/motion-plain-transform-m1-max-2026-12-27.json) use a snapshot immediately before the loop change as the reference. This comparison isolates the optimization. It does not establish a release-to-release or cross-engine improvement. The frozen executables predate the caption scale extension.

| Fixture | Before median | After median | After MAD | Wall time change | After fps |
|---|---:|---:|---:|---:|---:|
| 1080p30, 900 frames | 8.236 s | 7.388 s | 0.006 s | −10.31% | 121.82 |
| UHD30, 300 frames | 7.407 s | 6.798 s | 0.056 s | −8.23% | 44.13 |

Each resolution used one warmup and three measured pairs with alternating render order. The combined run reached the isolation retry limit after finishing 1080p. A separate UHD run used the same two binary hashes and settings. The report retains the 11 overlapping attempts and incomplete UHD warmups separately. Every accepted pair had SSIM 1 and infinite PSNR, with exact frame counts and zero audio/video stream start and duration differences. Neither throughput target was reached.

Run `node scripts/benchmark-motion.mjs --regression --runs=3 --check-isolation` with `KAVIO_BASELINE_BINARY` and `KAVIO_NATIVE_BINARY` pointing to the two builds. Use `--height=2160` to repeat just UHD. Set `KAVIO_BENCHMARK_OUT` to a new directory for each run.

## Decoded audio and video event alignment

`node scripts/benchmark-sync.mjs` generates a 720p black clip with a white frame every half-second and an independent 48 kHz WAV with a 10 ms tone at the same instants. Two consecutive cuts use different nonzero offsets. Each export checks every flash against the expected timeline and measures the first decoded mono sample reaching 25% of peak amplitude for each tone. The test rejects extra or missing events and differences of 5 ms or more.

[Apple M1 Max results](../benchmarks/results/sync-m1-max-2026-12-27.json) use native software decoding and VideoToolbox H.264 encoding, one warmup and three measured exports per frame rate. Each output contains four flash and tone pairs.

| Rate | Frames | Median wall time | MAD | Largest absolute event offset |
|---|---:|---:|---:|---:|
| 24 fps | 50 | 0.396 s | 0.006 s | 0.083 ms |
| 30 fps | 62 | 0.423 s | 0.004 s | 0.104 ms |
| 60 fps | 122 | 0.607 s | 0.004 s | 0.104 ms |

These are short synthetic cuts. The threshold crossing includes the tone attack and AAC encoding. It does not measure long-form drift, transition mixing, device playback latency or performance on production footage.

## Two-minute simultaneous video, caption and repeatability check

The [720p24 measurements](../benchmarks/results/media-pip-720p-m1-max-2026-12-27.json) use a synthetic 640×360 moving source with a 48 kHz tone, a second 320×180 color-bar source moving across the frame and 360 word highlights. Native CPU compositing used one-frame software prefetch with H.264 VideoToolbox export. Fixture generation, decoded checks and probing ran outside the timed interval.

One warmup and three serial exports produced 2,880 frames each. Median wall time was 12.610 s (MAD 0.005 s, range 12.605–15.594 s), or 228.39 fps. All start and duration deltas were zero. Across measured runs, peak sampled process-tree RSS reached 479,776 KiB and mean CPU samples ranged from 282% to 311% on a per-core scale. Video bitrates ranged from 7.92 to 8.00 Mb/s. Resource sampling adds overhead. These timings did not use the isolation monitor.

The first measured export had a different decoded video hash. The two retained later exports had SSIM 1 and infinite PSNR. The differing file was overwritten before comparison, so its visual difference and the cause remain unknown. Four separate pre-encoder RGB streams each yielded 7,962,624,000 bytes with identical SHA-256. Those checks establish repeatability for the tested native streams. They cannot establish identical encoded output. Use `--retain-all` to keep distinct encoded files for future investigations.

```sh
node scripts/benchmark-video.mjs --encoder=videotoolbox --decoder=software-prefetch --height=720 --fps=24 --seconds=120 --sample-resources --pip --retain-all
node scripts/benchmark-native-repeat.mjs .cache/video-benchmark/720p24-120s-pip-videotoolbox/composition.json .cache/native-repeat.json software-prefetch
```

The [retained repeat](../benchmarks/results/media-pip-repeat-m1-max-2026-12-27.json) produced the same decoded SHA-256 for the warmup and three measured exports. That hash also matched three of the four original exports. The measured median was 12.605 s (MAD 0.015 s, range 12.590–20.371 s), or 228.48 fps. The slowest run is included. This repeat did not reproduce or explain the original mismatch.

Run the following after a retained benchmark to localize any differing measured hashes to decoded frames and report the worst PSNR. Supply a new report path for each comparison.

```sh
node scripts/compare-retained-video.mjs .cache/video-benchmark/720p24-120s-pip-videotoolbox .cache/retained-report.json
```

For new media runs, `--check-isolation` waits for a quiet start and retries samples that overlap detected media, test or build processes. Exclusions go to `excluded.json`. The process monitor can miss short jobs. `progress.json` contains completed samples, including the warmup. It does not resume a render. The media runner counts decoded video frames and computes the video hash in a single FFmpeg pass with timestamp passthrough. FFprobe still reports stream metadata. Use `--include-warmup` on the retained comparison command to include distinct warmup hashes in pixel checks without adding them to the timing median.

## Ten-minute captioned PiP export on the M1 Max

The [720p24 long-form report](../benchmarks/results/media-pip-10min-m1-max-2026-12-28.json) extends the synthetic two-source test to 600 seconds with 1,800 word highlights. It uses software prefetch, CPU composition and VideoToolbox H.264. The frozen executable predates the native subject crop and glyph coverage changes. The fixture and binary digests were calculated from the retained files after measurement.

One warmup preceded three serial measured exports. Median time was 72.891 s (MAD 7.487 s, range 65.404–115.844 s), or 197.55 fps. Median first RGB frame latency was 76.15 ms from native process launch. Peak sampled process-tree RSS reached 544,560 KiB. Measured bitrates ranged from 7.986 to 8.004 Mb/s. Each export decoded to 14,400 frames and had zero stream start and duration differences. These checks do not measure event drift within the recording. Other processes were active, including concurrent development work. Treat this as a long-form functional check with timing observations. No performance regression gate was applied.

```sh
node scripts/benchmark-video.mjs --encoder=videotoolbox --decoder=software-prefetch --height=720 --fps=24 --seconds=600 --sample-resources --pip --retain-all
node scripts/compare-retained-video.mjs .cache/video-benchmark/720p24-600s-pip-videotoolbox .cache/ten-minute-comparison.json --include-warmup
```

The first and third measured exports had identical decoded hashes. Against the first, the second differed on 11,194 of 14,400 frames starting at zero-based frame 3,206. The worst frame was 3,316 at 46.14 dB PSNR. The warmup differed on 14,029 frames starting at frame 371, with a minimum 46.41 dB. Approximate aggregate PSNR was 54.12 dB and 53.68 dB respectively, derived from rounded per-frame readings. This reproduces variation in decoded hardware exports. No ten-minute pre-encoder capture was collected, so the responsible stage remains unresolved.

### Compare media runs across builds

Use `--baseline=/path/to/previous/results.json` with a single decoder profile. Keep the prior result outside the new run directory. The media runner checks source content, composition settings, CPU model, FFmpeg version, timing, decoder, encoder and sampling options before comparing measured medians. It requires a warmup and at least three measured samples per run. A slowdown above 5% sets `regression.investigate`. Retain the actual previous release report and executable separately. A same-build smoke check cannot establish a release regression.

Use `--hash-native` on a native video benchmark to hash the exact RGB24 bytes passed to FFmpeg on each run. This mode checks the input byte count and retains the decoded-output hash separately. It adds work during the timed interval. Compare only reports with the same observer settings. Shared Metal device surfaces have no CPU RGB stream and are outside this test.

The [two-minute same-run diagnostic](../benchmarks/results/media-pip-dual-hash-m1-max-2026-12-28.json) retained one warmup and three measured exports. Each run delivered 7,962,624,000 bytes of RGB24 to FFmpeg with identical SHA-256. All decoded exports also matched each other. Median instrumented time was 17.742 s (MAD 0.426 s, range 17.317–21.411 s). All 143 device-utilization samples reported zero on the CPU compositor path with VideoToolbox encoding. This counter does not represent the video encoder. The shorter fixture did not reproduce the ten-minute variation.

```sh
node scripts/benchmark-video.mjs --encoder=videotoolbox --decoder=software-prefetch --height=720 --fps=24 --seconds=120 --sample-resources --sample-gpu --hash-native --pip --retain-all
```

## Ten-minute paired frame hashes on the M1 Max

The [paired report](../benchmarks/results/media-pip-10min-dual-hash-m1-max-2026-12-28.json)
covers the same synthetic fixture digest as the earlier ten-minute run.
Two simultaneous inputs, moving inset, 1,800 word highlights, 720p24,
software prefetch and VideoToolbox H.264 produced 14,400 decoded frames each.
One warmup and three serial measurements all agreed on the SHA-256 of
39,813,120,000 RGB bytes per render and on the decoded video digest.
The earlier differences did not recur, so the responsible stage remains unknown.

Measured wall times were 80.311, 89.366 and 125.111 s. Median 89.366 s,
MAD 9.055 s, 161.14 fps. Measured first RGB frame took 61.9–68.2 ms.
Maximum sampled process-tree RSS was 523,904 KiB. Stream starts and durations
agreed to the measured precision. Those checks cannot establish event-level
sync. Input hashing adds work and the host was shared during the run, so
these results are diagnostic and unsuitable for a release regression gate.

```sh
node scripts/benchmark-video.mjs --encoder=videotoolbox --decoder=software-prefetch --height=720 --fps=24 --seconds=600 --sample-resources --sample-gpu --hash-native --pip --retain-all
node scripts/compare-retained-video.mjs .cache/video-benchmark/720p24-600s-pip-videotoolbox .cache/video-benchmark/comparison.json --include-warmup
```

## Retaining divergent video outputs

Use a fresh benchmark output directory and choose `--retain-distinct` to
keep one representative per decoded video hash, including warmup. Rows
point to the retained filename, so a measured row may reuse a warmup
artifact. This mode saves disk space when repeated decodes match. It cannot
establish identical bitstreams, metadata or audio. Use `--retain-all` when
the investigation needs every encoded file. Compare the retained videos
using `scripts/compare-retained-video.mjs` after measurement. The media
runner records the native binary digest and checks it between samples.

## Thirty-minute paired frame hashes on the M1 Max

The [complete report](../benchmarks/results/media-pip-30min-dual-hash-m1-max-2026-12-28.json)
covers a synthetic 720p24 composition with two simultaneous video inputs,
animated picture-in-picture, 5,400 caption words, software decode prefetch,
CPU composition and VideoToolbox H.264. The runner used a fixed copy of the
release binary made before the later caption layout cache and Metal changes.
The report includes its SHA-256.

| Sample | Wall seconds | First RGB ms | Peak sampled RSS KiB | Decoded picture group |
|---|---:|---:|---:|---|
| Warmup | 248.791 | 559.43 | 561,024 | A |
| 1 | 397.807 | 66.91 | 608,544 | B |
| 2 | 239.660 | 85.12 | 635,376 | B |
| 3 | 462.645 | 113.05 | 590,608 | C |

Median 397.807 seconds, MAD 64.838 seconds, throughput 108.60 fps.
Each export decoded to 43,200 frames. The audio and video streams matched
on reported start and duration. No event-level lip-sync measurement was
made. Video bitrate ranged from 7.957 to 8.004 Mbps. Resource samples
include system-wide GPU counters and process-tree CPU and memory. Hardware
encoder occupancy was unavailable. The measurements ran serially with
concurrent development and tests on the host. Hashing adds work. The
variation and host load make this unsuitable for a release regression gate.

All four 119,439,360,000-byte RGB streams had the same digest at the input
to FFmpeg. Three decoded hashes appeared including warmup. We retained
measured exports 2 and 3. Across those 43,200 frames FFmpeg found 38,127
changed pictures, first at zero-based frame 4,706 and last at 43,199. The
lowest frame PSNR was 46.57 dB at frame 4,730. Aggregate PSNR reconstructed
from the rounded per-frame values was approximately 53.88 dB. FFmpeg SSIM
was 0.999202. This measures repeatability between two exports. It does not
measure fidelity to original footage. The difference occurred after the
Rust RGB output. Conversion, encoding and decode still need separate checks.

Reproduce with a fresh output directory and retain representative files.

```sh
export KAVIO_BENCHMARK_OUT="$(mktemp -d)"
node scripts/benchmark-video.mjs --encoder=videotoolbox --decoder=software-prefetch --height=720 --fps=24 --seconds=1800 --sample-resources --sample-gpu --hash-native --pip --retain-distinct
dir="$KAVIO_BENCHMARK_OUT/720p24-1800s-pip-videotoolbox"
node scripts/compare-retained-video.mjs "$dir" "$dir/comparison.json" --include-warmup
```

## Two-minute caption layout regression check

The [before and after report](../benchmarks/results/media-pip-layout-pair-m1-max-2026-12-28.json)
compares the fixed binary from the 30-minute diagnostic with a local build
including caption layout reuse and geometric Metal reveal support. This
test uses the CPU compositor. It does not measure Metal or isolate the cost
of any one code change. Both runs used synthetic moving picture-in-picture,
word highlights, 720p24, software prefetch, VideoToolbox H.264, RGB hashing
and CPU, memory and system GPU samples on the M1 Max.

| Local binary | Median wall s | MAD s | Range s | Throughput fps | Peak sampled RSS KiB |
|---|---:|---:|---:|---:|---:|
| Earlier | 16.354 | 0.032 | 16.322–16.635 | 176.10 | 534,848 |
| Current | 16.398 | 0.005 | 16.315–16.403 | 175.63 | 568,800 |

Each binary ran one warmup followed by three accepted measurements, in
separate serial blocks. The isolation monitor excluded one additional
19.680 s candidate render during overlapping Node work and retried it.
All eight accepted runs matched on the input RGB digest and decoded video
digest, including warmups. Each had 2,880 decoded frames. Median wall time
rose 0.27%. The maximum sampled process-tree memory rose 6.35%. These are
sampled peaks across several processes, and the cause of the higher maximum
has not been isolated. See the report for the individual runs.

For a repeat, use a fresh output directory for each binary with the
30-minute command above, change the duration to `--seconds=120`, add
`--check-isolation` and pass the earlier `results.json` as `--baseline=PATH`
to the second run. The performance flag compares medians. The independent
fidelity check includes warmups and distinguishes changed native pixels
from downstream changes when both runs captured RGB hashes.

### Reading process memory breakdowns

New `--sample-resources` motion and video runs include `rssAtPeakKiB`
for the sample with the highest total RSS. `runner` is the benchmark Node
process. `native` matches the basename of the selected renderer binary.
`ffmpegChild` and `ffmpegNested` distinguish direct children of the
benchmark from FFmpeg processes lower in the tree. Other descendants are
grouped under `other`. Assignments use process names and parentage, so a
wrapper or a renamed FFmpeg may appear under `other`. The breakdown does
not include local paths. `independentRolePeaksKiB` reports each category's
own peak across samples. These can occur at different times and should
not be added together. Sampling can miss transient allocations and count
shared pages more than once.

## Integrated native motion regression on 28 December

[Paired M1 Max results](../benchmarks/results/motion-integrated-m1-max-2026-12-28.json)
compare the saved pre-parity executable with the integrated native build.
Both used the same composition compiler, CPU compositor and VideoToolbox
H.264 settings. This reference is a local executable. The comparison does
not represent a tagged release. The harness alternated order across one
warmup and three measured pairs per size with resource sampling enabled.

| Motion fixture | Reference median | Integrated median | Integrated MAD | Change | Throughput | First RGB frame |
|---|---:|---:|---:|---:|---:|---:|
| 1080p30, 900 frames | 8.778 s | 8.235 s | 0.001 s | −6.19% | 109.29 fps | 7.91 ms |
| UHD30, 300 frames | 8.249 s | 7.876 s | 0.108 s | −4.52% | 38.09 fps | 19.99 ms |

The isolation monitor rejected four UHD attempts with competing processes.
All eight accepted pairs had SSIM 1 and infinite PSNR. Every decoded frame
count matched. Both instrumented medians improved relative to the local
reference and exceeded the historical single-run times. Neither throughput
target was reached. The measurements include the cost of collecting resource
samples. Compare a repeat without those samplers before drawing conclusions
about changes from historical wall times.

[Short memory follow-up](../benchmarks/results/media-pip-rss-m1-max-2026-12-28.json)
used the same two local binaries on a 15-second 720p24 PiP variant with
RGB hashing and isolation checks. Each binary ran a warmup and three
measurements. The highest measured total was 561,840 KiB before and
561,328 KiB after. At the latter peak, the Node runner accounted for
244,512 KiB, Rust 20,432 KiB, direct FFmpeg 169,584 KiB and nested
FFmpeg 126,800 KiB. Independent Rust peaks ranged from 19,152 to
19,200 KiB before and 19,184 to 20,432 KiB after. This smaller test did
not reproduce the two-minute increase in total RSS and cannot explain
it retrospectively. Repeat the longer fixture with the role breakdown
before attributing the difference to a specific component.

[Integrated repeat without CPU and GPU samplers](../benchmarks/results/motion-integrated-no-samplers-m1-max-2026-12-28.json)
used the same binary and kept the isolation monitor enabled. Seven overlapping
attempts were excluded. The historical comparison is descriptive because
the supplied reference times are single measurements.

| Fixture | Median | MAD | Range | First RGB | Throughput | Historical |
|---|---:|---:|---:|---:|---:|---:|
| 1080p30 | 7.305 s | 0.000095 s | 7.305–7.362 s | 8.18 ms | 123.20 fps | 7.62 s |
| UHD30 | 7.159 s | 0.099 s | 7.060–7.310 s | 19.97 ms | 41.90 fps | 7.16 s |

These medians meet the supplied timings. They remain below the engineering
targets of 150 and 60 fps. Run order and host load can also influence the
difference between these and the instrumented measurements.

## Thirty-minute compressed packet follow-up

The [retained comparison](../benchmarks/results/media-pip-30min-dual-hash-m1-max-2026-12-28.json)
includes video packet hashes from measured runs 2 and 3. FFprobe found
43,200 packets per output and matching presentation and decode timestamps.
38,169 payloads differed, beginning at packet zero. Equal decoded pictures
can have different packet representations. The first decoded pixel difference
was at frame 4,706. The output files already differ before playback decode,
while the RGB bytes delivered to FFmpeg matched. Conversion and hardware
encoding remain to be distinguished. See [packet checks](hardware-encoding.md#checking-compressed-video-before-decoding).

### Metal blur on M1 Max, 2026-12-28

Run `node scripts/benchmark-blur.mjs --metal` after rebuilding the release
renderer and matching helper. [Recorded samples](../benchmarks/results/metal-blur-m1-max-2026-12-28.json)
alternate CPU and strict Metal serially, one warmup and five measured runs each.
The 12-frame 1080p fixture moves a translucent 1600 × 840 panel and changes
blur radius each frame. Times include process startup, RGB readback and hashing.
CPU median was 304.72 ms (MAD 5.97 ms, 39.38 fps) and Metal median was
190.89 ms (MAD 4.60 ms, 62.87 fps). Output hashes repeated within each backend.
Warmup CPU versus Metal raw RGB had peak channel error 1 and PSNR 69.53 dB.
This exercise excludes encoding, decoding and browser work. It measures only
this particular changing-radius workload.

### Isolating encoder variation

Add `--hash-yuv` to `scripts/benchmark-video.mjs` to record three stages in
one run. This enables native RGB hashing, splits the existing planar YUV420P
filter output immediately before encoding, and retains the decoded-output
hash. FFmpeg writes SHA-256 frame records to a new local subdirectory each
run. The verifier checks the rate, timestamps, frame sizes, dimensions and
count before accumulating a digest over the ordered binary frame hashes.
Each measured row reports how many planar frames differ from that decoder's
warmup and the first and last differing frame, indexed from zero.

Only compare matching observation modes. Splitting and hashing add work and
can alter scheduling. Matching YUV with different decoded pixels narrows a
discrepancy to the steps after that split. It does not identify a particular
encoder, driver or hardware component as the cause.

[Short M1 Max fidelity check](../benchmarks/results/media-pip-10s-triple-hash-m1-max-2026-12-28.json)
used `--height=720 --fps=24 --seconds=10 --pip --decoder=software-prefetch --encoder=videotoolbox --hash-yuv`.
The warmup and three serial exports each contained 240 frames and agreed at
all three hash stages. The isolation monitor had timed out during a separate
local corpus test. This follow-up validates the observation path only. Its
wall times are excluded from regression comparisons. The earlier 30-minute
variation remains unresolved.

[Isolated repeat on the same M1 Max](../benchmarks/results/media-pip-10s-triple-hash-isolated-m1-max-2026-12-28.json)
added `--check-isolation` with the same fixture digest. The warmup and three
measured exports matched all three previous hashes. A/V start and duration
deltas were zero for all four exports. Median time was 1.376 seconds with
a 0.015 second MAD for 240 frames. This is a short synthetic 720p24 PiP
diagnostic with hashing enabled. It cannot establish long-form repeatability
or real footage throughput.

### Fragment motion integration and historical references

The [initial motion check](../benchmarks/results/motion-fragments-m1-max-2026-12-28.json)
used Rust CPU compositing and VideoToolbox H.264. Six overlapping attempts
were excluded. With one warmup and three measured samples per resolution,
1080p took 7.996 s (MAD 0.252 s, +4.93% against 7.62 s) and UHD took
8.332 s (MAD 0.027 s, +16.38% against 7.16 s). The UHD result exceeded
the investigation threshold.

The [alternating comparison](../benchmarks/results/motion-fragments-pair-m1-max-2026-12-28.json)
used the exact saved executable from the earlier integrated no-sampler run,
identified by its SHA-256 digest. It compared that build with the fragment
motion implementation before the subsequent baseline and glyph phase corrections.
Run `node scripts/benchmark-motion.mjs --regression --runs=3 --check-isolation`
with `KAVIO_BASELINE_BINARY` pointing to the saved build. Four overlapping
attempts were excluded.

| Fixture | Saved median ± MAD | Candidate median ± MAD | Change | Candidate fps |
|---|---:|---:|---:|---:|
| 1080p30, 900 frames | 8.132 ± 0.131 s | 8.082 ± 0.134 s | −0.60% | 111.35 |
| UHD30, 300 frames | 7.963 ± 0.153 s | 7.989 ± 0.260 s | +0.33% | 37.55 |

All eight paired comparisons, including warmups, had SSIM 1 and infinite
PSNR. Frame counts matched and A/V start and duration deltas were zero.
The slowdown against the historical UHD number also affected the saved
build. This test did not isolate its cause. Both throughput targets remain open.

## Animated text alignment on M1 Max, 28 December 2026

Run `node scripts/benchmark-native.mjs --fragment-motion --check-isolation`
after building the release renderer and packages. The five rows exercise
cascade, tracking, sweep, type-on and scramble with the same bundled Inter
face. Both backends encode 180 frames at 960×540, 30 fps, using software
H.264 CRF 18. One warmup per backend precedes three measured runs in
alternating order. The isolation check excluded one attempt.

| Backend | Median wall time | Median absolute deviation | Frames/s |
|---|---:|---:|---:|
| Chromium overlay | 2423.411 ms | 27.999 ms | 74.28 |
| Rust CPU | 397.576 ms | 29.791 ms | 452.74 |

Decoded full-frame SSIM rose from 0.982230 to 0.991111 after correcting
baseline rounding and to 0.991974 after horizontal glyph rounding. The
existing 0.99 threshold passed. PSNR was 30.584 dB. The dark background
contributes to SSIM. Searching within four pixels of each text row found
a one-pixel vertical displacement on every settled row before correction
and zero displacement afterward. Rasterization differences remain.
The [samples, exclusions and row measurements](../benchmarks/results/typography-fragments-m1-max-2026-12-28.json)
cover this short typography fixture only.

## Motion exports after text alignment, 28 December 2026

[Paired M1 Max measurements](../benchmarks/results/motion-after-alignment-m1-max-2026-12-28.json)
compare the native executable immediately before the text placement changes
with the build used for the animated typography comparison. Both used the
same composition, Rust CPU compositor and H.264 VideoToolbox export. The
serial regression command above used `--runs=3 --check-isolation` with
one warmup for each build and resolution. Six overlapping attempts were
excluded. These builds predate explicit paragraph direction.

| Size | Before, median ± MAD | After, median ± MAD | Change | After fps | Paired SSIM | PSNR |
|---|---:|---:|---:|---:|---:|---:|
| 1080p30, 900 frames | 7.274 ± 0.046 s | 7.340 ± 0.066 s | +0.91% | 122.61 | 0.997786 | 37.89 dB |
| UHD30, 300 frames | 6.900 ± 0.015 s | 6.894 ± 0.018 s | −0.09% | 43.52 | 0.998712 | 40.86 dB |

Both medians were below the historical single runs. Variation across
sessions still warrants investigation. Neither throughput goal was met.
The pixel differences are expected after the glyph placement correction.
All decoded frame counts matched and stream start and duration deltas were
zero. This graphics fixture cannot measure speech synchronization.

## Motion and caption preview on M1 Max, 28 December 2026

Run `node scripts/benchmark-preview.mjs --editor-motion --check-isolation`.
The [recorded samples](../benchmarks/results/editor-motion-preview-m1-max-2026-12-28.json)
use headless Chromium at 1280×720 and 60 fps. Eight moving circles, a
cascading title and five word highlights share a two-second timeline. The
preview and native CPU export use the same local Inter font.

After a warmup, all three playback runs observed all 120 distinct frame
indices. Median playback was 59.72 fps with MAD 0.15 fps. The 95th percentile
gap between updates ranged from 18.4 to 19.3 ms. Five screenshots at frames
0, 23, 59, 80 and 119 compared with the corresponding decoded H.264 frames
at SSIM 0.995586–0.998074 and PSNR 34.20–38.36 dB. The playback probe samples
controller state on animation callbacks. It does not measure physical display
presentation, interaction latency or decoding under multitrack video load.

## Two-video preview on M1 Max, 28 December 2026

Run `node scripts/benchmark-preview.mjs --multitrack-video --check-isolation`.
Add `--rounded-webm` for the original timestamp fixture. The motion and
caption scene above now includes a synthetic 640×360 VP8 background and
a moving 320×180 VP8 inset. The [full measurements](../benchmarks/results/multitrack-video-preview-m1-max-2026-12-28.json)
separate animation callbacks from distinct media timestamps reported by
Chromium's video frame callbacks. Each profile includes a warmup and three
measured playbacks. The two corrected profiles each excluded one overlapping
attempt.

| Media serving and timestamp rule | Median controller fps ± MAD | Distinct timestamps reported per video per measured run | Five screenshot SSIM range |
|---|---:|---:|---:|
| Original harness, nearest ms | 59.70 ± 0.12 | 0 | 0.884884–0.956366 |
| Byte ranges, nearest ms | 59.81 ± 0.08 | 80 | 0.949384–0.956366 |
| Byte ranges, floor to ms | 59.90 ± 0.04 | 119 | 0.949493–0.956021 |

The original harness kept showing frame zero. At frame 59 its source
timecode read 0.000 s while the native export read 0.983 s. Serving byte
ranges fixed seeking. The first two runs used regenerated WebM files.
Container digests differed but FFmpeg packet hashes and timestamps matched
for each corresponding video stream.

Rounding WebM timestamps up to the nearest millisecond places every third
picture after its intended frame boundary. FFmpeg independently counted
80 distinct pictures using Kavio's presentation-time selection rule.
Flooring source timestamps in the second fixture made all 120 eligible.
Both videos reached 1.983 s in each measured run. The observer starts
after the initial seek and can miss the first presentation. This test
does not establish 60 unique physical display updates per second.
The remaining image differences warrant separate color and scaling tests.

## Video color metadata and preview fidelity

The [color metadata comparison](../benchmarks/results/preview-color-tags-m1-max-2026-12-28.json)
uses the two-video fixture above. Run it with and without `--tagged-srgb`,
keeping `--multitrack-video --check-isolation` on both runs. The tagged
variant remuxes each synthetic VP8 source and verifies its matrix
(SMPTE 170M), primaries (BT.709) and transfer (IEC 61966-2-1) with FFprobe.
The digest for each input hashes FFmpeg's video packet framehash rows.
Hashes including timestamps matched across the two containers. The initial
libvpx encode alone dropped primaries and transfer, so the script verifies
the remux before timing playback.

| Frame | Untagged SSIM | Tagged SSIM | Untagged PSNR | Tagged PSNR |
|---|---:|---:|---:|---:|
| 0 | 0.956021 | 0.992686 | 23.77 | 38.47 |
| 23 | 0.955021 | 0.991305 | 23.78 | 36.41 |
| 59 | 0.952046 | 0.990049 | 23.48 | 35.34 |
| 80 | 0.949493 | 0.988831 | 23.46 | 35.40 |
| 119 | 0.951474 | 0.989968 | 23.51 | 35.83 |

Each profile used one warmup, three serial measured playbacks and one
excluded overlapping attempt. Median controller rates were 59.90 fps
untagged and 59.69 fps tagged. The tagged samples had zero MAD at the
recorded precision. Both sources presented 119 new timestamps after
seeking frame zero on every measured playback. These synthetic bars
isolate the effect of metadata on Chromium. Untagged real footage still
needs an explicit interpretation policy. Production inputs remain unchanged.

## Serial media matrix

Run `node scripts/benchmark-matrix.mjs` to print the 54 planned jobs.
The grid crosses 720p, 1080p and 2160p with 24, 30 and 60 fps, durations of
120, 600 and 1800 seconds, and a single video or two simultaneous videos.
Each fixture includes timed words and audio. The inset moves across the
frame. Sources are synthetic and generated locally at their target sizes.
Matched H.264 inputs omit B-frames by default. `--bframes` generates reordered
H.264 and checks it with ffprobe. Use `--hash-native` to capture pre-encoder
RGB digests or `--hash-yuv` for both RGB and planar YUV digests. Both modes
still hash decoded output. The matrix includes the warmup when locating
the first difference and rejects baselines with a different observation mode.
These synthetic fixtures do not measure arbitrary camera footage or VFR media.

For a short local check after building the renderer, choose an unused output
directory and run the following command.

```sh
KAVIO_BENCHMARK_OUT=.cache/grid-check node scripts/benchmark-matrix.mjs \
  --run --height=720 --fps=24 --seconds=1 --profile=pip
```

Omit the filters for the full grid, which requires substantial time and
disk space. One second is available only as an explicit smoke test.
Numeric filters accept comma-separated subsets. Select `--profile=single`,
`--profile=pip` or the default `both`. Software encoding and decoding are
the defaults. Select `--encoder=videotoolbox` or `--decoder=videotoolbox`
explicitly on compatible hosts. Software prefetch uses
`--decoder=software-prefetch`.

Each job runs a warmup and three measured exports serially. The driver
checks isolation, binary identity, decoded frame count, stream timing,
median wall time and median absolute deviation before publishing each
entry to `matrix.json`. Detailed samples stay in each job directory.

Add `--sample-resources` for process-tree CPU and resident memory or
`--sample-gpu` for the busiest system GPU on supported macOS hosts. Both
options add overhead and must match the comparison run. Sampling every
500 ms can miss short spikes. GPU activity includes unrelated work and
does not measure hardware encoder occupancy. Unavailable aggregates are
`null`. The matrix reports medians and median absolute deviations for
first-frame latency, capture, encoding, output bytes, video bitrate and
available resource counters. Capture and encoding overlap. The largest
absolute start and duration offsets exclude warmup. The picture check
includes warmup and flags differences even without a previous grid.
Host checks include competing Docker and Podman test and codec commands
visible in the client process list.

Pass `--baseline=PATH` to compare with a previous grid on the same host.
Incompatible fixtures fail comparison. A slowdown above 5% or changed
decoded pictures is flagged for review. Stream timestamps alone do not
establish event sync. Use `scripts/benchmark-sync.mjs` for flash and tone
alignment across cuts.

## Paired motion check after text gradient integration

The [28 December M1 Max results](../benchmarks/results/motion-ink-m1-max-2026-12-28.json)
compare local native binaries `ad5fe731` and `691444f0` using the same
Inter motion fixture and VideoToolbox settings. The latter predates the
line-limit changes. This fixture exercises conventional animated text,
not gradient fills. Each resolution used one warmup and three measured
runs per binary, alternating order. Three attempts overlapped other local
jobs and were excluded and repeated.

| Frame size and duration | Baseline median ± MAD | Candidate median ± MAD | Change | Candidate fps | First native frame |
|---|---:|---:|---:|---:|---:|
| 1080p, 30 s | 7.298 ± 0.002 s | 7.313 ± 0.031 s | +0.20% | 123.08 | 7.97 ms |
| 2160p, 10 s | 6.994 ± 0.220 s | 6.971 ± 0.047 s | −0.32% | 43.03 | 20.19 ms |

All exports decoded to 900 or 300 frames at 30 fps. Audio and video
start times and durations agreed. Against the older binary, decoded
SSIM and PSNR were 0.997786 and 37.89 dB at 1080p, 0.998712 and
40.86 dB at 2160p, identical to the earlier text alignment comparison.
Neither workload crossed the 5% regression threshold. Both remain below
the 150 and 60 fps engineering goals. These are local build comparisons,
not a previous-release qualification or a comparison with other engines.

### Matrix runner smoke check

On 28 December, [two 720p24 checks](../benchmarks/results/media-matrix-smoke-m1-max-2026-12-28.json)
ran the one-second picture-in-picture fixture using the same local build
and software codec settings. All eight exports, including warmups, decoded
to 24 frames with the same hash. This exercises the baseline reader and
serial runner. It does not qualify the long-form grid.

### Two-minute hardware decode and encode with a moving inset

On the M1 Max, [build 9aba8148 and its four accepted samples](../benchmarks/results/matrix-720p24-pip-vt-m1-max-2026-12-28.json)
used the rebuilt line-limit renderer. Reproduce in a new directory with

```sh
KAVIO_BENCHMARK_OUT=.cache/grid-pip-vt node scripts/benchmark-matrix.mjs \
  --run --height=720 --fps=24 --seconds=120 --profile=pip \
  --decoder=videotoolbox --encoder=videotoolbox
```

With CPU compositing and VideoToolbox decode and encode, wall time was
22.118 s median, 0.042 s MAD, range 21.966–22.160 s, or 130.21 fps.
Median time to first native frame was 127.27 ms. Output measured
122,914,097 bytes and 7,995,697 video bits/s at the median. One warmup
overlapped another job and was repeated. All accepted runs decoded to the
same 2,880 pictures with zero stream start and duration differences.
This is one synthetic matrix case. It does not measure the 1080p camera
footage target, event sync, GPU occupancy or the other 53 combinations.

## Masked motion graphics on M1 Max, 2026-12-28

The [raw measurements](../benchmarks/results/masked-graphics-m1-max-2026-12-28.json)
cover six seconds at 960×540, 30 fps. Three moving gradient shapes use
linear, radial and repeating scanline masks with blur and a shadowed Inter
title. Both paths use software H.264 at CRF 18. Each comparison alternated
Chromium and native rendering serially after one warmup per path. All three
measured pairs per comparison passed isolation and decoded to 180 frames.
Times are median ± median absolute deviation. Fidelity compares the last
decoded pair in each run.

| Native compositor | Native wall time (ms) | Native fps | Chromium wall time (ms) | SSIM | PSNR (dB) |
|---|---:|---:|---:|---:|---:|
| CPU | 2911.64 ± 11.96 | 61.82 | 2863.96 ± 2.24 | 0.991056 | 39.49 |
| Metal | 678.44 ± 14.72 | 265.32 | 2857.93 ± 6.42 | 0.991045 | 39.48 |

The 405-pixel-high layer sits between output rows. Interpolating scanline
coverage at that offset raised CPU SSIM from 0.969938 in the diagnostic
run. This synthetic fixture excludes video decoding, image mattes and
hardware encoding. It does not establish 1080p or UHD throughput.

```sh
KAVIO_BENCHMARK_OUT=.cache/procedural-full-cpu node scripts/benchmark-native.mjs --masked-graphics --check-isolation
KAVIO_BENCHMARK_OUT=.cache/procedural-full-metal node scripts/benchmark-native.mjs --masked-graphics --metal --check-isolation
```

## 1080p30 timed captions on M1 Max, 28 December 2026

[Verified samples and exclusions](../benchmarks/results/matrix-1080p30-captions-m1-max-2026-12-28.json)
for build `10972615` use a local 120-second H.264 test pattern with no
B-frames, a 48 kHz tone and 120 three-word Inter cues. Kavio highlights
one word at a time. VideoToolbox handles decode and H.264 encode with
CPU compositing. Reproduce in a fresh directory after the offline build.

```sh
KAVIO_BENCHMARK_OUT=.cache/grid-caption-vt-cluster node scripts/benchmark-matrix.mjs \
  --run --height=1080 --fps=30 --seconds=120 --profile=single \
  --decoder=videotoolbox --encoder=videotoolbox --sample-resources --sample-gpu
```

The warmup took 38.988 s. Three serial measured renders took 39.383,
39.755 and 47.549 s. The median was **39.755 s** with 0.372 s median
absolute deviation, or **90.55 fps** (3.02× real time). The third run
was 19.6% above the median. No competing process was detected during
that run and its slowdown remains unexplained. It stays in the results.
The runner excluded four overlapping attempts. An earlier build had two
excluded warmups and timed out without an accepted sample.

| Metric | Median | Median absolute deviation |
|---|---:|---:|
| First native frame | 118.29 ms | 2.43 ms |
| Capture | 39.645 s | 0.368 s |
| Encoding | 39.687 s | 0.367 s |
| Sampled process-tree peak RSS | 559.33 MiB | 6.64 MiB |
| Mean CPU (100% per logical core) | 127.87% | 2.54 percentage points |
| Output | 123,446,913 bytes | 0 |
| Video bitrate | 8,030,338 bit/s | 0 |

Capture and encoding overlap. The system GPU counter reported 0% on
all accepted runs. Hardware codec occupancy was unavailable. All four
outputs decoded to 3,600 frames with one common SHA-256 digest and zero
stream start or duration difference. The digest covers decoded pictures.
The tone and timestamps do not verify lip sync. Input generation and
post-render verification are outside wall time. This synthetic case
exceeds real time. It does not qualify camera footage, the historical
360p caption comparison or a previous-release regression gate.

## Animated hardware crop on M1 Max

The [raw results](../benchmarks/results/hardware-crop-m1-max-2026-12-28.json) compare three VideoToolbox transports on synthetic upright 30 fps H.264 with no B-frames, an eased cover crop, overlay and audio. Run `node scripts/benchmark-zero-copy.mjs --subject-crop --check-isolation` with the [local helpers](../native/metal/zero-copy.md). Each transport had one warmup and three serial measured runs in rotating order. Times are median seconds ± median absolute deviation.

| Source → square | Frames | Synchronous RGBA | Async RGBA | Shared Metal | Mean frame SSIM vs either RGBA |
|---|---:|---:|---:|---:|---:|
| 1920×1080 → 1080 | 90 | 3.0471 ± 0.0032 | 3.0484 ± 0.0002 | 0.6218 ± 0.0022 | 0.998694 |
| 3840×2160 → 2160 | 45 | 5.6449 ± 0.0029 | 5.2993 ± 0.0203 | 0.7028 ± 0.0068 | 0.996100 |

All outputs decoded to the requested count with zero measured stream start and duration differences. Final decoded audio matched. These checks do not measure lip sync inside a clip. This sample predates the tighter reorder queue budget. It does not measure long-form performance or the established full-width motion graphics fixtures.

### Instrumented crop rerun

The [instrumented report](../benchmarks/results/hardware-crop-instrumented-m1-max-2026-12-28.json) includes the revised queue limits, native and helper hashes, output size, measured bitrate, first-frame handoff and Metal command-buffer time. Two asynchronous RGBA samples overlapped other local work. The report retains those attempts under `excluded` and uses three measured replacements or unaffected runs per path after warmup. Timing definitions are in [Metal diagnostics](../native/metal/zero-copy.md#timing-and-memory-diagnostics).

| Output | Transport | Seconds ± MAD | Frames/s | First handoff ms | GPU ms | Change from initial crop run |
|---|---|---:|---:|---:|---:|---:|
| 1080 square | Sync RGBA | 3.2140 ± 0.0051 | 28.00 | 273.81 | 31.05 | +5.5% |
| 1080 square | Async RGBA | 3.2965 ± 0.0249 | 27.30 | 334.59 | 31.60 | +8.1% |
| 1080 square | Shared | 0.6749 ± 0.0107 | 133.35 | 240.73 | 53.23 | +8.5% |
| 2160 square | Sync RGBA | 5.7115 ± 0.0855 | 7.88 | 390.88 | 144.98 | +1.2% |
| 2160 square | Async RGBA | 5.4326 ± 0.0513 | 8.28 | 436.47 | 123.38 | +2.5% |
| 2160 square | Shared | 0.7024 ± 0.0009 | 64.06 | 252.45 | 75.56 | −0.1% |

All three 1080 paths crossed the 5% investigation threshold. These runs differ in build and timing instrumentation. The comparison cannot assign a cause. Frame counts, mean SSIM, decoded audio agreement and stream timing checks were unchanged. The short square scenes do not replace the full-width release regression suite.

To compare compatible isolated runs, pass the two JSON paths to
`node scripts/compare-video-transports.mjs previous.json current.json`.
The command checks matching fixtures and transport sets, checks recorded frame counts and timing fields, and derives medians and deviations from measured rows. It flags slowdowns above 5% for review.

### Same-build 1080 crop control

The combined repeat timed out waiting for a quiet window before its last
2160 sample. That attempt is excluded. The [separate 1080 control](../benchmarks/results/hardware-crop-control-1080-m1-max-2026-12-28.json)
used `--subject-crop --check-isolation --height=1080`. The Rust executable,
Metal helper, shader, RGBA helpers and input fixture hashes match the
instrumented report. Each mode had a warmup and three measured samples,
with no overlaps detected. All decoded counts, stream clocks, audio agreement
and mean SSIM checks matched the previous run.

| Transport | Seconds ± MAD | First handoff ms | Change from initial crop run |
|---|---:|---:|---:|
| Sync RGBA | 3.0456 ± 0.0028 | 255.83 | −0.05% |
| Async RGBA | 3.2169 ± 0.0030 | 320.78 | +5.53% |
| Shared Metal | 0.6246 ± 0.0017 | 219.38 | +0.45% |

The shared and synchronous slowdowns did not reproduce above 5%. The
asynchronous compatibility path remains over that threshold. The two
instrumented runs alone cannot explain the difference. Compare decoder
callback, GPU readback and pipe stalls against a retained earlier helper
before attributing it to the queue changes. The initial run recorded the
Rust hash only. This check compares a new fixture across development
builds and cannot establish a release regression.

### Paired VideoToolbox readback on M1 Max, 2026-12-28

The candidate renders RGBA directly into a Metal texture and reuses a single
readback buffer. The reference converts BGRA to RGBA on the CPU. Each pair
used identical Rust, Metal compositor and shader hashes. The shared texture
route is a separate control. Run with both release directories intact.

```sh
KAVIO_REFERENCE_BINARY=/path/to/reference/kavio-native \
KAVIO_NATIVE_BINARY=/path/to/candidate/kavio-native \
node scripts/benchmark-zero-copy.mjs --paired-async --subject-crop --check-isolation --height=1080
```

Repeat with `--height=2160`. Each mode had one warmup and three measured
runs in rotating order. Entries are median wall seconds ± median absolute
deviation. Raw reports include first frame, GPU time, frame count, bitrate,
output bytes and all measured samples.

| Source → square crop | Previous helper | Direct RGBA | Change in time | Shared texture |
|---|---:|---:|---:|---:|
| [1080p, 90 frames](../benchmarks/results/paired-async-fit-1080-m1-max-2026-12-28.json) | 3.0507 ± 0.0027 | 3.2076 ± 0.0868 | +5.14% | 0.5960 ± 0.0092 |
| [1080p repeat](../benchmarks/results/paired-async-fit-1080-repeat-m1-max-2026-12-28.json) | 3.0858 ± 0.0384 | 2.9824 ± 0.0104 | −3.35% | 0.5945 ± 0.0008 |
| [UHD, 45 frames](../benchmarks/results/paired-async-fit-2160-m1-max-2026-12-28.json) | 5.3413 ± 0.0080 | 5.3141 ± 0.0297 | −0.51% | 0.6603 ± 0.0212 |

One overlapping media job triggered a retry in the first 1080p run. The
first measured slowdown exceeded the 5% threshold. It did not repeat, and
its cause remains unresolved. The data do not establish a speedup. The
async path remains opt-in. Final decoded video hashes matched between
helpers in each comparison. Mean frame SSIM against shared texture output
was 0.998694 at 1080p and 0.996100 at UHD for both helpers. Final decoded
audio matched. All counted outputs had the expected frames and zero measured
A/V start and duration differences. These short H.264 crops test transport
and placement. They do not establish full-length export or lip-sync parity.

### HEVC Main transport on M1 Max, 2026-12-28

[Raw run](../benchmarks/results/hevc-main-1080-m1-max-2026-12-28.json) for
90 frames at 1920 × 1080 and 30 fps. The synthetic input uses BT.709,
8-bit 4:2:0 and no reordered frames. All three paths use VideoToolbox decode,
Metal composition and HEVC hardware encode. Reproduce with
`KAVIO_BENCH_CODEC=hevc node scripts/benchmark-zero-copy.mjs --hevc-input --height=1080 --check-isolation`.
One warmup preceded three measured rotations. No samples were excluded.

| Transport | Median seconds ± MAD | Frames/s | First handoff ms | GPU ms |
|---|---:|---:|---:|---:|
| Sync RGBA | 0.9146 ± 0.0058 | 98.40 | 239.93 | 142.82 |
| Async RGBA | 0.9955 ± 0.0001 | 90.41 | 281.76 | 148.56 |
| Shared Metal | 0.7048 ± 0.0010 | 127.70 | 200.78 | 97.91 |

All runs decoded to 90 frames with no measured difference in stream starts
or durations. Median output size was 3,006,432 bytes at 7.81 Mbit/s for each
transport. Final decoded audio hashes matched and every frame scored SSIM
1.0 against the shared route. This compares the three output paths on a
short, full-frame fixture. It does not measure source fidelity, a prior
release, or performance with many simultaneous streams.

### Presentation clock regression on M1 Max, 2026-12-28

The previous shared Metal helper assumed a constant source rate matching the
output. Its replacement selects pictures by presentation time. The comparison
uses identical Rust and shader hashes, different Metal helper hashes and a
30 fps H.264 source at the export resolution. Run with the two release
directories intact and change height to 2160 for the second case.

```sh
KAVIO_REFERENCE_BINARY=/path/to/previous/kavio-native \
KAVIO_NATIVE_BINARY=/path/to/current/kavio-native \
node scripts/benchmark-zero-copy.mjs --paired-metal --check-isolation --height=1080
```

| Source | Previous seconds ± MAD | Current seconds ± MAD | Change |
|---|---:|---:|---:|
| [1920 × 1080, 90 frames](../benchmarks/results/metal-clock-1080-m1-max-2026-12-28.json) | 0.6762 ± 0.0114 | 0.6817 ± 0.0161 | +0.81% |
| [3840 × 2160, 45 frames](../benchmarks/results/metal-clock-2160-m1-max-2026-12-28.json) | 0.8879 ± 0.0024 | 0.8941 ± 0.0171 | +0.70% |

Each helper received one warmup and three measured runs in alternating
order. A concurrent test triggered one UHD retry. Final decoded video hashes
matched in both comparisons with SSIM 1.0 on every frame. Final decoded
audio matched and all sampled files had the requested count and zero
measured stream start or duration differences. These are short transport
checks. Variable-rate correctness is tested separately by comparing decoded
gray levels with the presentation time of each input picture.

A separate single-run memory check used `/usr/bin/time -l` on each standalone
decoder writing 1280 × 720 RGBA to /dev/null. Increasing an H.264 solid-color
input from 60 to 600 frames changed peak resident size from 19,808,256 to
19,955,712 bytes for sync and from 41,730,048 to 42,074,112 bytes for async.
These are process measurements and exclude external GPU and driver allocation.

### Motion regression and instrumentation cost on M1 Max, 2026-12-28

The [first paired run](../benchmarks/results/motion-clock-m1-max-2026-12-28.json)
compares the release executable saved before the clock work with the build
after display sizing changed. Both use the same scene, CPU compositor and
VideoToolbox encoder. Neither motion fixture decodes video. These runs
include the original synchronous process and GPU probes every 500 ms.

| Fixture | Previous seconds ± MAD | Current seconds ± MAD | Change | Current fps |
|---|---:|---:|---:|---:|
| 1080p30, 900 frames | 8.1825 ± 0.0003 | 8.1381 ± 0.0048 | −0.54% | 110.59 |
| UHD30, 300 frames | 7.7817 ± 0.0212 | 7.7999 ± 0.1075 | +0.23% | 38.46 |

The measured pairs were within 5% of each other. Both current times exceeded
the historical single-run figures by more than 5%. The earlier benchmark
did not collect these resource readings. Synchronous process probes pause
the JavaScript task that forwards frames to the encoder. The harness now
runs each counter asynchronously, skips overlapping polls and discards late
results after cancellation. Reproduce the measurement control without a
baseline binary using the following command at heights 1080 and 2160.

```sh
node scripts/benchmark-motion.mjs --sampling-control --sample-resources \
  --sample-gpu --check-isolation --runs=3 --height=1080
```

[Same-binary control data](../benchmarks/results/motion-control-m1-max-2026-12-28.json)
use the current executable and the same two fixture hashes from the paired
run. The baseline row disables CPU and GPU sampling. The hardware row enables
both asynchronous probes. Isolation checks remain enabled for all runs.

| Fixture | Probes off, seconds ± MAD | Probes on, seconds ± MAD | Cost | Fps off / on | First native frame off / on |
|---|---:|---:|---:|---:|---:|
| 1080p30 | 7.3004 ± 0.0085 | 7.4297 ± 0.0044 | +1.77% | 123.28 / 121.14 | 8.17 / 8.19 ms |
| UHD30 | 6.9295 ± 0.0275 | 7.0637 ± 0.0742 | +1.94% | 43.29 / 42.47 | 21.81 / 19.53 ms |

Each comparison used one warmup and three measured samples per condition,
alternating order. Four overlapping UHD attempts were discarded and retried
in the first comparison. No control samples were excluded. The asynchronous
probes reported median sampled process-tree peak RSS of 370.6 MiB and
535.0 MiB and mean CPU activity of 125.6% and 165.1% respectively, where
one full core is 100%. RSS can count shared mappings more than once.
The device-wide GPU counter does not measure video encoder utilization.

Every pair had decoded SSIM 1.0 and infinite PSNR. All exports had the
expected frame counts and zero measured stream start and duration differences.
The 1080p files measured 16,170,186 bytes with video at 4.30 Mbit/s and
UHD measured 6,636,591 bytes at 5.30 Mbit/s. These timings and the earlier
synchronous probe results are consistent with significant instrumentation
overhead. The two comparisons ran at different times. Neither control
crossed the 5% threshold or achieved the 150 and 60 fps engineering goals.

## Caption planning on M1 Max, 28 December 2026

[Recorded samples](../benchmarks/results/caption-boxes-m1-max-2026-12-28.json)
cover 1,800 cues and 5,400 words over 30 minutes at 60 fps. Run
`node scripts/benchmark-caption-plan.mjs` once per row with the indicated
flag. Each invocation discards one warmup and measures five serial compilations.
All six scene hashes matched within each variant.

| Option | Samples in scene | Median | Median absolute deviation |
| --- | ---: | ---: | ---: |
| Default, continuous explicit height | 5,400 | 49.74 ms | 1.08 ms |
| `--gaps`, explicit height | 7,200 | 75.07 ms | 4.52 ms |
| `--intrinsic`, inferred height with gaps | 7,200 | 74.19 ms | 2.80 ms |

Both gap cases use the same timed words and five silent frames per second.
Their median difference falls within run variability. This measures compilation
only and says nothing about glyph painting, decoding, encoding or export speed.

## Motion regression after variable caption boxes, 28 December 2026

[Samples, binary hashes and RGB control](../benchmarks/results/motion-caption-boxes-m1-max-2026-12-28.json)
compare the local build before variable caption boxes with the updated
renderer on the same M1 Max. Each uses the same planner, CPU compositor
and VideoToolbox H.264 encoder. The paired test predates the subsequent
hardware reverse changes. It measures the established motion fixture.
It does not exercise caption painting or reverse playback.

| Fixture | Previous median ± MAD | Updated median ± MAD | Change | Updated throughput |
| --- | ---: | ---: | ---: | ---: |
| 1080p30, 900 frames | 7.204 ± 0.016 s | 7.264 ± 0.034 s | +0.84% | 123.89 fps |
| UHD30, 300 frames | 6.911 ± 0.028 s | 6.977 ± 0.035 s | +0.95% | 43.00 fps |

One warmup and three measured runs per binary alternated execution order.
The harness discarded and retried a UHD warmup that overlapped another job.
Neither median crossed the 5% regression threshold. Both throughput targets
remain open. Seven decoded pairs matched exactly. The last UHD pair had
SSIM 0.999947 and PSNR 65.75 dB. A separate raw RGB replay of the same
two binaries produced identical SHA-256 digests over 7,464,960,000 bytes
each. The source of the encoded variation remains unresolved.

```sh
KAVIO_BASELINE_BINARY="$previous" KAVIO_NATIVE_BINARY="$candidate" \
  KAVIO_BENCHMARK_OUT=.cache/paired-motion \
  node scripts/benchmark-motion.mjs --regression --runs=3 --check-isolation
node scripts/compare-motion-frames.mjs .cache/paired-motion/2160.json "$previous" "$candidate"
```

## Reverse playback and decoder color metadata on M1 Max

The [serial measurements](../benchmarks/results/reverse-hardware-m1-max-2026-12-28.json)
use a two-second synthetic 1080p30 H.264 clip with no B-frames, timed word
highlights and a forward 48 kHz tone. The CPU composites both decoders and
VideoToolbox encodes both outputs. Each row represents one warmup followed by
three measured exports with resource sampling and isolation checks. There
were no exclusions. Each export yielded 60 decoded frames and matching
audio and video start times and durations.

| Source and decoder | Median ± MAD | Throughput | Median sampled peak RSS across processes |
| --- | ---: | ---: | ---: |
| Untagged, software | 0.905 ± 0.035 s | 66.27 fps | 441 MiB |
| Untagged, VideoToolbox | 1.713 ± 0.004 s | 35.04 fps | 476 MiB |
| BT.709, software | 0.897 ± 0.010 s | 66.88 fps | 450 MiB |
| BT.709, VideoToolbox before batching | 1.686 ± 0.022 s | 35.59 fps | 479 MiB |
| BT.709, VideoToolbox with batching | 1.684 ± 0.127 s | 35.64 fps | 459 MiB |
| BT.709, batched helper with window verification | 1.543 ± 0.050 s | 38.88 fps | 475 MiB |

The input had no color tags. Changing only H.264 and container metadata
to BT.709 raised agreement between the last software and hardware exports
from 0.972957 SSIM and 26.00 dB PSNR to 0.990797 and 42.33 dB. The batched
helper yielded 0.991181 and 42.44 dB against the same tagged software export.
One tagged hardware export before batching differed from its other three
decoded hashes. All four batched exports agreed. A later run with the verified window header reproduced that hash on all four exports. Its separate timing does not isolate a speed effect from adding the header. These comparisons show
sensitivity to matrix selection. They do not determine the correct colors
for an unknown input. The renderer leaves original media unchanged.

The standalone sync helper now batches 16 scanlines and swaps BGRA to RGBA
using Arm NEON for upright pixels. In a separate alternating comparison with
one warmup and five samples per helper, decoding the tagged file to a null
sink took 370.94 ± 6.89 ms before and 299.61 ± 7.54 ms after. All 60 raw
frames matched byte for byte. The end-to-end reverse medians above were
within the observed variability. The software decoder remains faster for
this short reversal. Source-origin decoding on each cache miss limits
scalability for long clips.

```sh
export KAVIO_VT_ASYNC=0
for decoder in software videotoolbox
do
  KAVIO_BENCHMARK_OUT=.cache/reverse-media node scripts/benchmark-video.mjs \
    --reverse --matched-input --height=1080 --seconds=2 --fps=30 \
    --encoder=videotoolbox --decoder="$decoder" --check-isolation --sample-resources
done
ffmpeg -i .cache/reverse-media/*-matched-software/source.mp4 -map 0 -c copy \
  -bsf:v h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1 \
  -colorspace bt709 -color_primaries bt709 -color_trc bt709 .cache/reverse-media/tagged.mp4
node scripts/benchmark-vt-readback.mjs .cache/reverse-media/tagged.mp4 "$oldHelper" "$newHelper"
```

For tagged exports, repeat the loop in a separate output directory with
`--source=.cache/reverse-media/tagged.mp4`. Compare the two final MP4s
with FFmpeg’s SSIM and PSNR filters. The batched comparison reuses the
tagged software measurements.

## Reverse picture-in-picture repeatability

[The 720p24 results](../benchmarks/results/reverse-pip-m1-max-2026-12-28.json)
use a two-second reversed main picture, a forward moving inset, forward
word highlights and a forward tone. The CPU composites two VideoToolbox
decoders. Hardware H.264 encoding follows. Each profile includes one warmup
and three measured exports. The renderer and helper hashes matched across
profiles. All 48 pictures decoded in every accepted run. Audio and video
start times and durations agreed.

| Observation | Median ± MAD | Distinct decoded hashes including warmup | Retried samples |
| --- | ---: | ---: | ---: |
| Process sampling | 1.059 ± 0.071 s | 2 | 1 |
| Native RGB and YUV hashing | 0.901 ± 0.003 s | 1 | 0 |
| Process sampling and both hashes | 0.910 ± 0.001 s | 1 | 1 |

The first run produced two decoded outputs. Both hashing runs reproduced
only the second output. Native RGB and planar YUV hashes each agreed
across all eight instrumented exports. The initial difference remains
unexplained because neither pre-encoder digest was captured in that run.
Timing instrumentation can change scheduling. Do not infer a speedup
from enabling hashes.

```sh
export KAVIO_VT_ASYNC=0
KAVIO_BENCHMARK_OUT=.cache/reverse-pip-matrix node scripts/benchmark-matrix.mjs \
  --reverse --height=720 --fps=24 --seconds=2 --profile=pip \
  --decoder=videotoolbox --encoder=videotoolbox --sample-resources --run
KAVIO_BENCHMARK_OUT=.cache/reverse-pip-yuv node scripts/benchmark-video.mjs \
  --reverse --pip --height=720 --fps=24 --seconds=2 --matched-input \
  --decoder=videotoolbox --encoder=videotoolbox --check-isolation --hash-yuv --retain-distinct
```

For the last row add `--sample-resources` to the second command and choose
a fresh output directory. Both retries discarded an overlap with another
local test process.

## Standalone presentation order on M1 Max, 28 December 2026

[Samples, exclusions and hashes](../benchmarks/results/standalone-bframes-m1-max-2026-12-28.json)
cover two distinct tests. On the existing tagged 1080p30 fixture without
B-frames, the synchronous readback helper emitted byte-identical RGBA before
and after the clock change. With one warmup each and five alternating serial
measurements, median time moved from 372.01 ms (MAD 9.95) to 356.87 ms
(MAD 7.41). An earlier pair overlapped a build or test and was discarded.
This isolates readback and excludes the encoder.

The new matrix option generates matched H.264 with three B-frames enabled
and checks for reordering with ffprobe. The two-second reverse fixture uses
a CPU compositor, animated word captions, forward audio and VideoToolbox
decode and encode. Reproduce in a fresh directory with the release helpers.

```sh
KAVIO_BENCHMARK_OUT=.cache/reordered-matrix KAVIO_VT_ASYNC=0 \
  node scripts/benchmark-matrix.mjs --bframes --reverse --height=1080 \
  --fps=30 --seconds=2 --profile=single --encoder=videotoolbox \
  --decoder=videotoolbox --sample-resources --run
```

Each row has one warmup and three serial measurements. MAD is median
absolute deviation. Hash instrumentation adds work to the pipeline.

| Standalone helper | Hash instrumentation | Median | MAD | Frames/s |
|---|---|---:|---:|---:|
| Sync, matrix | Decoded output only | 1.491 s | 0.042 s | 40.24 |
| Sync | RGB, YUV and decoded | 1.698 s | 0.009 s | 35.34 |
| Async | RGB, YUV and decoded | 1.723 s | 0.011 s | 34.82 |

The matrix reported 409 ms median time to first frame. All exports decoded
60 frames with zero container start and duration differences between tracks.
These checks do not measure lip sync. Both instrumented paths matched every
RGB, YUV and decoded digest across eight runs including warmups. Two
overlapping sync attempts were excluded. The instrumented jobs used
`--source` with the same synthetic file digest as the generated matrix job.
Their synthetic and B-frame switches indicate generator selection only.
To repeat them, run `scripts/benchmark-video.mjs` with the same media and
encoder flags, replacing `--run --profile=single` with `--hash-yuv --matched-input`
and selecting `KAVIO_VT_ASYNC=0` then `1` in separate directories.
GPU and hardware encoder utilization were not measured in this run.

### Final shared clock and short-clip correction

The [final run](../benchmarks/results/standalone-bframes-final-m1-max-2026-12-28.json)
supersedes the preceding development measurements. Both standalone helpers
and shared Metal now use the last sample's own duration. A container clock
rounded upward had allowed an 11-frame source to supply frame 12. The
regression now asserts exactly 11 pictures and rejects the extra request.

On the same non-reordered control, the final synchronous helper retained
the baseline RGBA digest. Five alternating measurements after warmup took
354.11 ms (MAD 9.41) before and 356.85 ms (MAD 7.91) after, a 0.77% increase.
This comparison is against the local pre-change build.

| Final 1080p30 reverse fixture | Median | MAD | Frames/s |
|---|---:|---:|---:|
| Sync, decoded output only | 1.550 s | 0.018 s | 38.72 |
| Sync, RGB and YUV instrumentation | 1.675 s | 0.017 s | 35.81 |
| Async, RGB and YUV instrumentation | 1.702 s | 0.011 s | 35.25 |

One run was abandoned when no quiet window became available for three
minutes. The clean restart used one warmup and three serial measurements
per row with no exclusions. Each output had 60 decoded frames and zero
stream start or duration difference. The instrumented paths matched all
three digests across both warmups and all six measured exports. To repeat,
use the matrix command above with fresh directories and add `--hash-yuv`
for the instrumented rows.

For the first row the median first frame was 414 ms, sampled peak process
tree RSS was 483,808 KiB and mean sampled CPU was 45.3%. Median video bitrate
was 7.54 Mbit/s for 1,936,368 output bytes. Capture and encode overlap.
GPU and hardware encoder utilization were unavailable. Results concern this
short fixture and do not establish long-form throughput.

## Trimmed video repeats on the M1 Max

The [samples and hashes](../benchmarks/results/video-loops-m1-max-2026-12-28.json)
cover two seconds of generated 1080p30 B-frame footage with a ten-frame repeat,
captions and continuous audio. Each profile ran serially with one warmup and
three measured exports. Times show median and median absolute deviation.
The CPU compositor and VideoToolbox encoder were common to both profiles.

| Decoder | Wall time | Frames/s | First picture | Sampled peak RSS | Mean CPU, median |
|---|---:|---:|---:|---:|---:|
| Software | 0.909 ± 0.004 s | 66.0 | 92 ms | 440 MiB | 143% |
| Standalone VideoToolbox | 1.047 ± 0.001 s | 57.3 | 206 ms | 400 MiB | 56% |

All runs decoded 60 frames with zero measured stream start or duration drift.
Native RGB, YUV and decoded hashes repeated within each profile. The last
exports differed between decoders, with SSIM 0.991117 and PSNR 41.42 dB.
Software was faster on this short cached interval. The hardware decoder used
less sampled CPU. GPU and encoder utilization were unavailable. Capture and
encode overlap. These measurements do not establish long-form throughput.

A separate reverse control during integration took 1.457 ± 0.009 s against
the prior local 1.550 ± 0.018 s with the same decoded hash. This comparison
predates the final cache allocation guard and is not a release baseline.

From the repository root, use a distinct output directory for each decoder.
Run the command again with both instances of `software` changed to `videotoolbox`.

```sh
KAVIO_BENCHMARK_OUT=.cache/loops-grid-software KAVIO_VT_ASYNC=0 \
  node scripts/benchmark-matrix.mjs --bframes --loop-frames=10 --height=1080 \
  --fps=30 --seconds=2 --profile=single --encoder=videotoolbox \
  --decoder=software --sample-resources --hash-yuv --run
```

## Short forward loops on shared Metal surfaces

[Raw samples, helper hashes and timings](../benchmarks/results/metal-loops-m1-max-2026-12-28.json)
compare three VideoToolbox decode paths on the Apple M1 Max. Each used Metal
compositing, hardware H.264 output, a moving rectangle and a continuous audio
track. A generated 30 fps source repeated over 10 pictures at 1080p and three
at 2160p. Runs were serial, with a rotating order, one warmup and three measured
samples per mode. No samples were excluded. Wall time is median ± MAD.

| Export | Synchronous RGBA | Asynchronous RGBA | Shared textures | Shared fps | First picture, shared |
|---|---:|---:|---:|---:|---:|
| 1080p, 90 frames | 0.8856 ± 0.0138 s | 0.8982 ± 0.0083 s | 0.6771 ± 0.0050 s | 132.9 | 190.0 ms |
| 2160p, 45 frames | 1.0756 ± 0.0077 s | 1.0916 ± 0.0082 s | 0.9043 ± 0.0020 s | 49.8 | 198.9 ms |

All outputs had the expected picture count and zero measured stream start
and duration differences. The last exports had matching decoded audio and
mean frame SSIM of 1 at FFmpeg's reported precision. These short repeats
exercise cache reuse. They do not measure long-form decoding or establish the
motion graphics targets. GPU time is included in the samples. Peak RSS and
hardware encoder utilization were not measured in this comparison.

A separate 90-frame 1080p run without repeats paired the pre-change Metal
helper with the new one using identical Rust and shader builds. The median
changed from 0.6742 ± 0.0005 s to 0.6812 ± 0.0032 s (+1.04%). Decoded video
hashes matched. This control isolates the Metal helper change.

```sh
node scripts/benchmark-zero-copy.mjs --check-isolation --height=1080 --loop-frames=10
node scripts/benchmark-zero-copy.mjs --check-isolation --height=2160 --loop-frames=3
KAVIO_REFERENCE_BINARY=/path/to/reference/kavio-native node scripts/benchmark-zero-copy.mjs --check-isolation --height=1080 --paired-metal
```

## Multilingual caption paint on M1 Max, 2026-12-28

[Raw samples and input hashes](../benchmarks/results/caption-graphemes-m1-max-2026-12-28.json)
compare the native release binary saved before the grapheme change with
the rebuilt binary. Both received the same compiled 640×144 scene with
180 frames at 30 fps, alternating Arabic and Hebrew cues in local Arial.
Each binary had one warmup and five serial measurements in alternating
order. The isolation monitor excluded no samples. All 12 RGB streams
matched byte for byte by SHA-256.

| CPU renderer | Median wall time | Median absolute deviation | Median first frame | Frames/s |
|---|---:|---:|---:|---:|
| Before | 69.67 ms | 1.53 ms | 4.70 ms | 2,584 |
| With grapheme handling | 67.49 ms | 0.14 ms | 4.60 ms | 2,667 |

The median fell 3.13% on this small fixture. The timer includes process
startup, RGB transfer and hashing. It excludes scene compilation, video
decode, encoding and audio. This result cannot establish full-resolution
export speed or visual parity across different fonts.

To repeat after building the workspace and native release binary, point
the runner at a saved, protocol-compatible baseline executable.

```sh
KAVIO_REFERENCE_BINARY=/path/to/previous/kavio-native node scripts/benchmark-caption-graphemes.mjs
```

Set `KAVIO_CAPTION_FONT` and `KAVIO_CAPTION_FAMILY` together to use a
different local face. Compare the recorded font hash before comparing runs.
