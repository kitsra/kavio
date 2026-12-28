# Kavio native renderer prototype

The optional Rust renderer prepares retained text/image/rectangle surfaces and dynamic local video and caption surfaces and
streams opaque RGB24 frames into Kavio's existing FFmpeg encoding/audio pipeline.
It does not launch Chromium, capture PNG screenshots, or implement codecs.
It is an explicit experimental render mode, not the default renderer.

See [Metal compositing and async hardware decoding](metal/README.md) for the optional macOS helpers, shared H.264 export and CPU fallback.

## Build

Requires Rust **1.95.0**, Python **3.11+**, and an existing FFmpeg binary. Nothing
in the preparation script installs a toolchain or executes dependency code.

```sh
python3 scripts/prepare-native-deps.py
cd native
cargo build --release --locked --offline
cargo test --locked --offline
```

The source preparation script reads `Cargo.lock`, verifies every registry
archive against its lockfile SHA-256, checks each publication date against
`pnpm-workspace.yaml`'s `minimumReleaseAge`, and prepares an ignored local source
directory. Cargo is configured to stay offline. A blocked version is an error;
the script never relaxes the age gate or selects an alternative source.
The audit is written to `.cache/native-dependency-audit.json`.

Use an already installed toolchain. If one is unavailable, arrange an approved
toolchain setup separately; do not run a remote installer to inspect a package.

## Use

After building the existing TypeScript packages:

```sh
node bin/kavio.js render examples/native-renderer/composition.json --render-mode native --out renders/native-demo
```

`renderComposition(document, { preset, renderMode: "native" })` uses the same
mode. MCP `render` and `plan_render` accept `renderMode: "native"`. Set
`KAVIO_NATIVE_BINARY` to an explicit executable path when using an installed npm
package or an external build. The npm package does not bundle a native binary.
The default development path is `native/target/release/kavio-native`.

## Supported subset

- Opaque sRGB outputs through the existing MP4/WebM/MOV encoders.
- [Rectangles and circles](../docs/native-shapes.md) with inside strokes, rounded rectangle corners and optional gradients.
- Local image files decoded once per layer using existing FFmpeg, with cover,
  contain, or fill fitting. No remote asset fetching is introduced.
- Plain wrapped text and captions with an explicit font family. Inter,
  JetBrains Mono, and Noto Serif use vendored bundled faces. Other faces must
  be declared as exact local font assets. Explicit text boxes must fit their
  content. Missing glyphs and font substitutions are refused. See
  [native local fonts](../docs/native-fonts.md).
- Position, uniform scale, rotation, opacity and numeric keyframes evaluated by
  the existing Kavio evaluator, including its easing behavior.
- 36 [catalog transitions](../docs/transitions.md), including perspective flips,
  skew, nonuniform scale, masks, blur and color washes. Rebuild for diagonal masks and grayscale. Transition-track
  overlaps require one clip per layer with matching clip/layer timing.
  Washes accept [flat colors](../docs/native-shapes.md#flat-colors). Transition blur is limited to 48px.
- Explicit integer layer dimensions and stable layer/z ordering.

Use sRGB image assets; embedded ICC/HDR color management is outside this prototype.

- Up to eight local video layers with explicit boxes, cover/contain/fill, animated transforms, z order, layer transitions and [overlapping track transitions](../docs/rendering.md#native-video-track-transitions). Audio comes from explicit tracks. Asset trimStartFrames and layer offsetFrames add together. Rate 0 freezes the selected picture. Positive rates up to 16× use sequential sampling. Unexpected EOF fails the render. Asset trimEndFrames is exclusive. Shorter declared source ranges hold the last sample selected at the requested playback rate. Subject cover crops can follow eased focus keyframes. [Video repeats](../docs/rendering.md#looped-footage) use bounded windows. Transition-track video retiming remains unsupported.
- Inline caption cues with [safe areas and bounded automatic height](../docs/native-caption-scale.md), bundled or declared local fonts, word or line highlight colors and layer animation. [Highlight scale](../docs/native-caption-scale.md) ranges from zero to four. Use explicit height with [line and character limits](../docs/native-fonts.md#explicit-line-breaks). Word timing is relative to the caption layer.

The CPU supports [bounded layer effects](../docs/native-effects.md). Both native compositors support [shape masks](../docs/native-masks.md) and [type-on motion](../docs/native-text-motion.md). Asset and procedural masks, other text motion, line clamping and transparent final output
are outside this prototype. Known unsupported features fail preflight; text
fit/glyph coverage and image decoding are checked by the native process before
it emits frames. There is no silent automatic fallback. The previous render
modes remain available.

The native text rasterizer differs from Chromium. Text output is not claimed
to be pixel-identical. Browser comparisons must load the same bundled font;
the native demo uses built-in fonts without depending on system installation.
Declared local fonts are accepted only with an exact family, normalized
weight, and style match. Native loading allows regular local TTF, OTF, TTC,
and OTC files, limits a font to 32 MiB and selected fonts to 128 MiB, and
checks that the face selected by shaping has the declared bytes. It does not
search system fonts or synthesize missing custom styles.

## Boundaries and limits

`native-scene.ts` compiles the existing TypeScript frame evaluation into one
internal protocol-2 scene. Consecutive identical transform/opacity/effect samples are
coalesced. This keeps animation semantics in one evaluator for the prototype;
it is not a second implementation of Kavio easing in Rust.

Rust rasterizes static content once, updates video and caption surfaces, and reuses the last
frame for unchanged scenes. Untransformed integer-aligned surfaces use a direct
blit; other surfaces use inverse transforms and alpha-aware bilinear sampling.
Perspective uses an inverse plane homography. Transition blur uses three
sliding box passes in premultiplied alpha with transparent padding; it
approximates the browser Gaussian. Compositing uses display-encoded RGB to approximate current browser behavior.
This prototype does not adopt Filmcraft's full linear-light compositor.

Frame clearing uses an exponential in-place RGB pattern copy, avoiding per-pixel
work. Direct blits use scoped standard-library scanline threads from 512k
affected pixels. Transformed and effect compositing begins at 100k pixels and
scales from one to eight workers in 100k-pixel increments. Layers retain z
order, so this changes CPU throughput without changing blend order or pixels.
The native unit suite includes serial-versus-parallel comparisons. Run the
existing benchmark after a release build for a machine's actual 1080p or 4K
result.

The coarse process boundary passes one scene file and streams raw frames.
Backpressure is shared with the existing bounded FFmpeg queue. Native output
byte counts and protocol/revision statistics are checked. Failures, cancellation,
timeouts and downstream closure terminate the producer; POSIX process groups
also stop its image decoder children. Temporary scene files are removed.

Limits: 3840×2160 per surface, 216,000 frames, 512 layers, 256 MiB of retained
surface budget, 100,000 changed animation states, 64 MiB scene JSON, and a
120-second default native generation deadline (SDK nativeTimeoutMs). Blur scratch images are capped at
9,437,184 padded pixels (two 16-byte-per-pixel buffers at peak). These are prototype ceilings, not
throughput promises. Testing so far is on macOS arm64; no cross-platform release
or WASM build is shipped.

## Verification and benchmarks

```sh
corepack pnpm --filter @kitsra/kavio-render test:native
node scripts/benchmark-native.mjs
node scripts/compare-transitions.mjs
node scripts/compare-transitions.mjs --tracks
node scripts/compare-transitions.mjs --variants
```

The opt-in integration suite requires existing FFmpeg, ffprobe, Chromium and a
built native renderer. It checks decoded frame counts and SSIM for rectangles,
transforms/fades, images/crossfades, and bundled text, and verifies cancellation,
deadlines, missing binaries, input pixel budgets and cleanup. Pure compiler/preflight tests run in
the ordinary render package test suite without native binaries.

The benchmark alternates backend order, excludes one warm-up, measures three
runs at 960×540/30 fps/180 frames per scene, and records versions, timings,
SSIM and native reuse counters under `.cache/native-benchmark/`. `--quick`
reduces duration, dimensions and measured runs. It compares the same FFmpeg
software encoder settings; it is not a benchmark of Filmcraft's encoders.
See [BENCHMARKS.md](BENCHMARKS.md) for the measured prototype results and limits.

## Upstream reuse and eventual deletion

Only Filmcraft text/color and their seven bundled font files are vendored,
pinned to v0.8.0 commit `f03e21556d8e3a7155b91892d958debd5255d7af`.
`vendor/filmcraft/UPSTREAM-FILES.json` records original hashes, and
`vendor/filmcraft/KAVIO-PATCHES.md` records the small manifest/optional-font
changes. Upstream licenses, font licenses and attribution are retained.
Registry sources are ignored and reproducible from the reviewed Cargo lock.
The npm dependency graph and lockfile are unchanged.

The prototype deliberately retains the existing renderer as the comparison
oracle. Before retiring it, extend representative parity tests to video,
captions, masks, effects, text layout, real media and resource limits. A shared
native/WASM preview is a later validation gate. Retirement targets are the
Playwright capture driver, localhost export harness, Chromium worker pool,
PNG transport and redundant visual implementations; none has been removed yet.

The transition comparison creates a local player, per-transition clips, contact
sheet and per-frame RGB errors in `.cache/transitions`. See
[transition catalog and verification](../docs/transitions.md) for the recipes,
measurements, and Remotion comparison. Rebuild the binary after protocol changes.

### Required hardware decoding

Software decoding uses a local FFmpeg process per video layer. Build the optional [Apple helper](apple/README.md) beside the release binary with `sh native/apple/build-vt-decode.sh`. Select `--render-mode native --decoder videotoolbox` or the SDK options `renderMode: "native", decoder: "videotoolbox"`. Encoder selection is independent. The helper verifies an actual hardware session and accepts local H.264 and [tagged 8-bit SDR HEVC Main](apple/README.md) at constant or variable frame rates with bounded frame reordering. For standalone hardware decode, Rust probes the coded size with ffprobe, requests that exact raster and fits the decoded pixels into the layer. The shared Metal route reads source geometry through AVFoundation and fits directly on the GPU. Both support cover, fill, contain and natural size. CPU compositing still requires pixel copies. Reverse playback uses [bounded standalone windows](apple/README.md#reverse-windows). Unsupported hardware requests fail.

See [reverse video and compositor selection](../docs/render-backend-capabilities.md#reverse-video) for buffer limits. Native title and caption backgrounds, padding, strokes and shadows are experimental, limited to 64 pixels for stroke width and blur, and 512 pixels for shadow offsets.

## Frame windows

For RGB output add `--start-frame 30 --end-frame 45` to emit the half-open
interval [30,45) with absolute scene timing. The process confirms the
interval in `frameWindow` on stderr. Shared-video output requires the full
timeline. See [SDK frame ranges](../docs/rendering.md#native-frame-ranges)
and [resumable CPU rendering](../docs/native-checkpoints.md).
