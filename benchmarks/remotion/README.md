# Remotion comparison

An isolated benchmark, outside Kavio's production workspace dependencies. It
compares Kavio browser capture, Kavio's Rust prototype, and genuine Remotion
transition presets using the same images, resolution, frame rate, overlap
durations, software H.264 CRF18 / YUV420p, and silent stereo AAC output.

The pinned Remotion release is 4.0.535. Dependencies use the same 4320-minute
minimum age as Kavio, with strict checking and lifecycle scripts disabled.
`resolutionMode: time-based` requests the publication metadata required by this
pnpm version; the age gate is retained. All 224 locked package versions were
also checked against registry publication dates during setup.

```sh
cd benchmarks/remotion
corepack pnpm install --frozen-lockfile --ignore-scripts
cd ../..
corepack pnpm build
node benchmarks/remotion/run.mjs
node benchmarks/remotion/run.mjs --hd --rounds=3
```

Build the optional [native renderer](../../native/README.md) first. Existing
FFmpeg, ffprobe, and Chrome are required. Advanced Remotion HTML-in-canvas
presets need Chromium 149 or newer. On this Mac the benchmark uses the existing
Chrome 155 at `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`.
Set `KAVIO_BENCHMARK_CHROME` for a different executable; the identical path is
passed to both browser renderers and every Kavio capture worker. No browser is
downloaded by the benchmark.

Results go to `.cache/remotion-comparison` or `.cache/remotion-comparison-1080p`:
`runs.json` records each render, `summary.json` records medians and settings,
and `index.html` offers three players with a transition selector. Individual
clips and full videos are retained. `KAVIO_REMOTION_OUT` changes the output
folder. `--modes=browser-overlay,native` limits the renderer set for diagnostics.

The default 192×128 / 24fps scene contains 12 transition families, 576 frames
(24 seconds). The 1080p / 30fps scene contains six common DOM transition
families, 144 frames (4.8 seconds). Each example includes a hold before and after
its overlap. Source images are generated locally with existing FFmpeg.

Renders run serially with rotated order; the first run per mode is warmup.
The default has three measured runs; `--rounds=3` has two measured runs. Browser
startup is included. Remotion bundling and initial composition discovery are
prepared once and excluded, as Kavio's TypeScript/Rust builds are also excluded.
Kavio uses its default four capture processes; Remotion is tested with one and
with its automatic concurrency, recorded as `resolvedConcurrency`.

This is a comparison of the supplied recipes and pipelines, not proof that the
libraries perform identical work. Remotion's book flip, zoom blur and dreamy
zoom use shader presentations; Kavio's versions are simpler approximations.
Remotion linear timing reaches its endpoint at `duration`; Kavio uses
`duration - 1`. Fade explicitly fades both scenes to match Kavio; direction,
perspective and cut midpoint are set where appropriate. Other Remotion preset
parameters keep their defaults. Different bundled/system FFmpeg versions are
recorded in the summary. Verify visible output before treating a fast run as
valid; frame counts alone cannot establish correct animation.

An early diagnostic run was discarded: Kavio forks initially didn't inherit
the browser override. The benchmark also now supplies an explicit opaque export
background to avoid mixing RGB and RGBA PNG frames in Chrome 155's image pipe.
That transparent-frame pipeline issue is outside the scope of this fixture;
this benchmark does not establish support for those mixed streams.

## Measured 1080p result (Apple M1 Max)

Six common transitions, 144 frames / 4.8 seconds, 1920×1080 at 30fps. Two
measured renders per mode after one warmup, performed serially with rotated
order. Browser startup included; one-time bundling excluded.

| Renderer | Median wall time |
| --- | ---: |
| Kavio browser, four capture processes | 4.647s |
| Kavio Rust prototype | 8.550s |
| Remotion, one worker | 9.843s |
| Remotion, automatic five workers | 15.154s |

Kavio browser and native decoded output scored SSIM 0.999342 over all 144
frames. Remotion output was checked for exact frame counts/dimensions and
reviewed visually; the transition recipes and progress endpoints differ.
PNG capture was requested for both browser pipelines. Remotion's default JPEG
capture is a different speed/quality tradeoff and was not measured here.
The system FFmpeg was 8.1.1; Remotion bundled FFmpeg n7.1. These results apply
only to this test, not arbitrary compositions or Remotion's fastest settings.

This reverses the tiny-image result: the CPU Rust prototype is slower than
Kavio's browser at 1080p. Retain the browser backend and profile native image
reuse and per-pixel compositing before proposing a complete rewrite. More
Remotion concurrency also did not improve this workload.

The 12-family small player includes genuine advanced Remotion presets as visual
references. Its earlier Remotion diagnostic timing rows were excluded from the
final conclusions. Use the 1080p summary for the controlled three-engine result.

API references: [renderMedia](https://www.remotion.dev/docs/renderer/render-media),
[presentations](https://www.remotion.dev/docs/transitions/presentations/), and
[transition timing](https://www.remotion.dev/docs/transitions/timings/lineartiming).
