# Rendering Status

Kavio ships an early end-to-end render path for browser-backed exports. The CLI
captures browser-rendered overlay frames with Playwright, composites them with
FFmpeg, writes the output file, and records render metadata.

```bash
node packages/cli/dist/index.js render examples/basic-json/composition.json
```

Supported final formats in the current render pipeline are opaque `mp4`,
`webm`, `mov`, `gif`, transparent `webm`/`mov`, still-image `png`, and
`png-sequence` (both opaque or transparent). Still images select one zero-based composition
frame (default 0). Browser exports with no footage write PNG captures directly.
For video layers FFmpeg combines the selected footage with the corresponding
browser graphics. Browser footage and graphics follow the document stacking order for the built-in Kavio stage. Both native CPU
and Metal can stream RGB into the PNG encoder without a video intermediate.

The SDK function `inspectRenderBackends(document, { props, nativeConfigured })`
resolves template props and applies each preset before evaluating support.
It returns `{ ok, presets }` or `{ ok: false, errors }`. The default native
configuration follows `KAVIO_NATIVE_BINARY`. This static check does not probe
hardware, read assets or guarantee available memory.

## Native frame ranges

`streamNativeFrames({ scene, frameWindow: [30, 45], onChunk })` emits frames
30 through 44 as packed RGB24 with the original composition clock. Chunks
can span frame boundaries. Validate the returned `native.frameWindow` and
expect 15 × width × height × 3 bytes. A native still requests one such frame.
A range bounds output and compositing. Source decoding may still need earlier
pictures. Shared-video encoding requires a full render. Use a matching rebuilt
Rust binary for ranges.

## PNG Sequences

A `png-sequence` export writes a new directory containing zero-based,
five-digit files named `frame-00000.png`, `frame-00001.png`, and so on. The API
result uses `outputPath` for the directory and `outputPattern` for the exact
`frame-%05d.png` path pattern. Render metadata also points to the directory;
its SHA-256 checksum covers the ordered concatenation of all captured frame
bytes, and its byte count is the sequence total. Codecs are `null`, FFmpeg is
recorded as `not-used`, and `encodeMs` is zero.

The default directory is the preset name under `outDir`. Existing stable batch
names end in `.zip`; render strips that suffix because the output is a directory,
not an archive. For example, a batch `outputName` of `001-frames.zip` produces
`<outDir>/001-frames/`. A custom `outputName` must be one directory name with no
path separators; use `outDir` for its parent. The destination must not already
exist, which prevents stale frames and accidental deletion. Failed captures
remove the incomplete directory, and `continueOnFrameError` is rejected because
a successful sequence must contain every frame.

CLI text prints `Rendered <outputPath> (browser-overlay)`. CLI JSON returns that
directory in `outputs[].outputPath`; its `outputs[].outputName` remains the
stable logical batch name and may retain `.zip` for compatibility. The
`renderComposition` API additionally returns `outputPattern`.

Browser-overlay can concatenate contiguous full-canvas video. Gaps, inset
clips and overlaps use timed planes in stacking order. Each plane
starts at its own source sample, follows the shared x/y easing and uses the
layer's resolved size and anchor. The [video plane limits](render-backend-capabilities.md#browser-video-planes)
cover expression budgets, alpha export and unsupported transforms. Native
rendering supports interleaved video and graphics. The builder's `pictureInPicture(...)` helper creates responsive
corner geometry with percentage units, a muted source, and elevated stacking;
raw JSON can continue to specify `position`, `anchor`, `size`, and `z`
directly. PiP audio is mixed only when it is declared as an audio track.

## Render Modes

The default render mode is `browser-overlay`: Kavio captures every frame in
Chromium and pipes PNG frames into FFmpeg. Use it for text, masks, transitions,
keyframes, mixed compositing, and anything visually rich.

For the experimental [Rust renderer](../native/README.md), select
`--render-mode native` and supply the separately built executable. It streams
opaque RGB frames to FFmpeg for supported images, text, rectangles, local video and inline captions. Both
planning and rendering check surface memory and animation limits. Unsupported
features return an error. An explicit native decoder in `auto` mode selects native preflight. It fails if the requested decoder cannot run.

With default decoding, use `auto` to select FFmpeg-direct when `getDirectRenderSupport` reports the
resolved composition is eligible. Otherwise it checks native support if configured, then uses browser-overlay.

```bash
node packages/cli/dist/index.js render composition.json --render-mode auto
```

For simple static slideshows, use the explicit fast path:

```bash
node packages/cli/dist/index.js render composition.json --render-mode ffmpeg-direct
```

`ffmpeg-direct` skips Chromium and browser PNG capture. Today it supports:

- Shape-only compositions using static rectangular shapes with [flat colors](native-shapes.md#flat-colors).
- Image-only compositions where every image layer has a full-frame box.
  Images must be contiguous or represented by one transition track covering
  the full duration. All four fit modes are supported.
- Transition-track image handoffs when the overlap exactly matches a linear
  `transitionFromPrevious`. FFmpeg `xfade` supports `fade`, `crossfade`,
  directional `wipe`, `slide`, and `push`, circular `iris` / `expandMask`, and
  the default clockwise `clockWipe`. It also supports default-strength `zoom`,
  `blurDissolve`, `squeeze`, and `letterboxReveal`, black/white `dip` and
  `colorDissolve`, explicitly white `filmFlash`, directional `cover` / `reveal`,
  corner-based `diagonalWipe`, `grayscaleDissolve`, and default-count `barWipe`.
- Composition inspection reports browser and FFmpeg-direct support for every
  transition window, including the selected `xfade` filter when native.
- Optional image-layer `transitionIn` / `transitionOut` when the transition type
  is `fade`, the timing is linear, and `durationFrames` is present.
- Optional image-layer `keyframes.scale` when it describes a simple linear
  push-in from `1` to a value up to `10`, with later keyframes holding that value.
  The zoom keeps the layer anchor fixed. Transparent pixels blend with the
  export background before zooming. Transparent output requires browser rendering.

Linear fades and crossfades reach their end value on the final transition
frame. A one-frame crossfade shows the incoming image immediately.

For reel-style slide handoffs, prefer a top-level transition track with
overlapped `transitionFromPrevious` clips. Adjacent layer `transitionOut` /
`transitionIn` fade pairs fade through the background and are useful for
entrances or exits, but they do not create the smoother FFmpeg `xfade` blend and
can be slower for long still-image reels.

Opaque graphics-only browser renders paint the effective background into the
captured Kavio stage and encode that PNG stream as the primary video. This keeps
FFmpeg from advancing a synthetic background ahead of a slower secondary
overlay stream, which previously could collapse intermediate transition frames
into a hard cut. Hybrid renders with source video and custom HTML/React drivers
retain explicit overlay compositing.

It intentionally rejects other image keyframes, unlisted transitions,
non-linear timing, diamond iris masks, non-default clock-wipe directions,
custom native-filter strength, unsupported wash colors, ambiguous overlaps,
masks, opacity changes, mixed image/text/shape layouts, and
other browser-only features. If it rejects a composition, use the default
`browser-overlay` mode.

The render API records both `requestedRenderMode` and the resolved `renderMode`
in stage timings. CLI JSON and text output report the resolved mode.

Browser-overlay video and PNG-sequence renders capture multiple frames concurrently by default
using `min(4, cores - 1)` pages. Set `captureParallelism` in
`renderComposition` or `renderBatch`, or pass `--capture-parallelism <n>` to the
CLI. Values must be positive integers. Batch `concurrency` controls jobs while
capture parallelism controls browser pages within each job, so their resource
costs multiply.

Within each batch worker, compatible browser-overlay jobs retain the Chromium
processes assigned to their capture workers. Every job still receives a fresh
browser context, page, and render harness, and all retained processes close when
the batch worker finishes or fails. This avoids paying Chromium startup once per
row or export without sharing page state between jobs. `timings.browserLaunches`
reports how many Chromium processes a render launched; a value of `0` on later
browser-overlay jobs confirms reuse without relying on wall-clock comparisons.

For zoomed stills, the direct renderer reads the image as a single frame and
lets FFmpeg `zoompan=d=<durationFrames>:fps=<fps>` create the segment. Do not
loop a still input before `zoompan`; that multiplies segment length and can make
the final `-t` truncate the wrong content.

To produce a visual comparison report for two existing videos, use the
repo-local FFmpeg helper:

```bash
node scripts/compare-render-videos.mjs production.mp4 kavio.mp4 \
  --min-ssim 0.99 \
  --min-psnr 38 \
  --frame 6 --frame 12 \
  --min-frame-ssim 0.99 \
  --min-frame-psnr 38 \
  --reference-time <seconds> \
  --candidate-time <seconds> \
  --json render-comparison.json \
  --markdown render-comparison.md
```

The helper shells out to `ffprobe` for stream metadata and `ffmpeg` for SSIM and
PSNR. Supplying thresholds makes it a CI gate: regressions exit with code `2`,
while `--json -` writes compact machine-readable output. Set `FFMPEG` or
`FFPROBE` when those binaries are not on `PATH`. Keep the source app's
production render script in Pintwatch; Kavio owns the cross-video
comparison/report.

## What Exists Now

`@kitsra/kavio-render-worker` includes:

- Browser-driver contracts.
- Deterministic Chromium launch metadata and flags.
- Viewport creation from composition dimensions.
- PNG frame-capture result modeling.
- Frame capture loop helpers.
- Batch input expansion from one template plus prop rows and export presets.
- Stable output naming helpers.
- Render metadata shape with dimensions, duration, codecs, checksums, FFmpeg
  version, and Chromium revision.
- Cleanup primitives for browser contexts, temporary frames, temporary files,
  and custom cleanup hooks.

## React Frames

`@kitsra/kavio-react` renders a React component to deterministic static markup
for every frame, then passes those frames through the same Playwright and
FFmpeg execution path. This is an opt-in API path, not a new timeline model or
CLI render mode. Select `browser-overlay` explicitly when passing its driver.
See [React rendering](react.md) for hooks, limitations, performance, and agent
guidance.

`@kitsra/kavio-ffmpeg` includes:

- Inspectable FFmpeg plan objects.
- Argument rendering from plan steps.
- Base video trim, scale, crop, contain, cover, and concat planning.
- Overlay frame-sequence planning.
- Audio mix planning and execution for music, source audio, voiceover, fades,
  loudness, finite whole-asset or trimmed-range loops, and FFmpeg sidechain
  ducking. Ambiguous loop boundaries remain non-looping and are reported in
  planner diagnostics rather than guessed.
- FFmpeg-direct planning for static shape layers and full-frame image sequences,
  including limited linear fade, scale push-in, and exact `xfade` overlap
  motion.

## What Remains For MVP Rendering

The remaining render work is hardening and coverage: measure render throughput
and total render time against PRD targets, tune direct-render transition quality
against the browser path, broaden format support, and add alpha-capable outputs.

## Current Demo Capability

The MVP demo can generate and validate 15 expanded render jobs:

- Five prop rows.
- Three export presets.
- Stable output names.
- Export-specific layer overrides.

Run:

```bash
corepack pnpm --filter @kitsra/kavio-example-mvp-demo run build
corepack pnpm --filter @kitsra/kavio-example-mvp-demo run validate
```

It can also create local demo MP4s through the shared render pipeline:

```bash
corepack pnpm --filter @kitsra/kavio-example-mvp-demo run render
```

This command prepares deterministic synthetic video/audio assets, reuses the
Kavio brand logo, expands five rows across three export presets, and renders all
15 MP4 outputs with `@kitsra/kavio-render`.
Local rendering requires the optional Playwright Chromium browser and FFmpeg
binary to be available.

## Implementation Policy

Rendering should stay inspectable:

- Build a plan before running external tools.
- Keep FFmpeg arguments visible and testable.
- Record tool versions and output metadata.
- Clean up temporary files on success and failure.
- Do not hide schema, asset, or FFmpeg failures behind generic render errors.

## Local HTML and CSS

```ts
import { createLocalHtmlDriver, renderComposition } from "@kitsra/kavio-render"

const driver = await createLocalHtmlDriver("./title/index.html", {
  assets: { "style.css": "./title/style.css", "fonts/Inter.ttf": "./fonts/Inter.ttf" }
})
const result = await renderComposition(document, {
  preset: "main", renderMode: "browser-overlay", driver
})
```

The document owns dimensions, duration, frame rate, base video, audio and output settings. The imported page supplies the graphics plane. Use a self-contained HTML file or explicitly list each relative stylesheet, font and image URL. The driver snapshots up to 64 MiB of local files and serves them by interception in an offline context with scripts disabled. It seeks CSS animations through the Web Animations API on each capture page. Keep timed media in the JSON document. Active scripts, event handlers, navigation and embedded documents are rejected. This importer does not run GSAP projects or claim to sandbox arbitrary JavaScript. For trusted application code, use PlaywrightDriver's renderHtmlFrame callback.

## Editing copies

```sh
node bin/kavio.js proxy recording.mp4 --out editing-copy.mp4 --max-edge 960
```

The SDK equivalent is `createVideoProxy(source, destination, { maxEdge: 960 })`. The output is an H.264 MP4 with short GOPs and optional AAC audio. The maximum edge must be even and between 64 and 3840. Existing files are never replaced. Keep the final render document pointed at the original asset. Proxy creation does not rewrite a project. AAC packet padding can slightly change the audio endpoint.

### Static HTML and native video

Pass `--html title.html --html-assets files.json` on a browser render. The Kavio document still defines dimensions, timing and export. The asset file maps browser-relative names to local paths, for example `{"fonts/title.woff2":"./assets/title.woff2"}`. The SDK offers `createLocalHtmlDriver(path, { assets, blocks })`. Supply `--html-blocks blocks.json` for [nested static compositions](html-blocks.md). The offline page supports CSS animation seeking and up to 64 MiB total of HTML, CSS, images and fonts. Active scripts, event handlers, embeds and timed media are rejected. Only use trusted application code with the separate renderHtmlFrame callback.

For explicit VideoToolbox decoding use `--render-mode native --decoder videotoolbox`. See [native prerequisites and limits](../native/README.md#required-hardware-decoding). The decoder and encoder are independent settings.

## HTML inspection

Use `inspectLocalHtml(document, htmlPath, { preset, frames })` from the render SDK. The offline driver samples the first, middle and last frames by default. Supply one to twelve in-range frames to inspect specific cuts. Capture and inspection use the selected export frame rate for CSS animation time. The driver repeats all selected frames and compares screenshot hashes. Use [trusted timeline inspection](html-timelines.md#replay-inspection) in the SDK for reviewed scripts.

Findings include off-canvas boxes, clipped text, invisible elements, missing keyframes and low contrast on simple solid backgrounds. Intentional animation entrances can trigger findings. Gradients, images and complex stacking require visual review. Each sample examines at most 2,000 elements and returns up to 100 findings. CSS traversal rejects more than 10,000 rules or 64 nested groups. Sampling cannot establish determinism between samples.

## Caption overlay reuse

For a browser-overlay video with only static inline caption layers over FFmpeg video planes, Kavio captures a new transparent PNG when cue visibility, the active cue or the highlighted words change. It retains one PNG, sends every frame through the existing bounded queue and keeps the original video and audio clocks. Layer animation, transition tracks, effects, masks, custom HTML and custom drivers use ordinary capture. Read `timings.reusedCaptionFrames` for the hit count. Set `reuseCaptionFrames: false` on `renderComposition` to compare against full capture.

## Native generation deadlines

The native frame generator has a 120,000 ms deadline per job. For a longer export, use `kavio render project.json --render-mode native --native-timeout-ms 900000`. The SDK options for `renderComposition` and `renderBatch` and MCP inputs for `plan_render` and `render` accept `nativeTimeoutMs`. Choose an integer between 1 and 2,147,483,647. In auto mode the option applies only to jobs that select native rendering. Each native MCP plan reports the effective value. Shared Metal transfer and RGB generation share the same deadline. The deadline does not bound the time spent on unrelated stages such as final output checksums.

See [resuming a native CPU export](native-checkpoints.md) for opt-in range reuse, limits and cache storage.

## Native video track transitions

A native track can overlap video with another video, text or graphics.
Keep each layer on one clip and match its start and duration. For example,
place two 20-frame clips at frames 0 and 10 and set the second clip’s
`transitionFromPrevious` timing to ten frames. The overlap uses frames
10 through 19. At frame 10 the outgoing video is on local frame 10 and
the incoming video is on local frame 0. Each layer still applies its own
trim, rate and direction. Track presentation affects the painted frame.
Use explicit audio tracks and gain envelopes to schedule a sound crossfade.

The [catalog test](../packages/render/test/native-scene.test.mjs) compares
all 36 overlap presentations with the shared evaluator. The
[export test](../packages/render/test/native-e2e.mjs) checks the picture
midpoint and a timed tone after decoding an MP4. Hardware decode retains
its codec and forward-playback limits.

## Interleaved graphics and video

The built-in browser path sorts by `z`, defaulting to document order. When
a video overlaps a graphic below it, each consecutive run of graphics shares
a transparent browser stage. All stages share one Chromium process. The
renderer sends PNGs in frame order, then plane order within each frame.
A transparent guard row keeps the PNG format stable even on fully opaque
frames. FFmpeg removes that row and inserts the graphics at their original
positions between timed video layers. A still captures only its selected
frame for each stage.

The SDK's `planBrowserGraphics(view)`, MCP's `plan_render` and the result's
`timings.browserPlanes` describe each group by layer IDs and the number of
video layers below it. An empty plan uses the existing single overlay.
Up to eight graphics planes and 256 MiB of raw planes per frame are supported.
Keep each transition track inside one plane. This path captures sequentially
and requires every plane. Custom HTML and React drivers supply one overlay
above the video. Use native for unsupported video transforms and masks.


## Natural-size media

Set `fit: "none"` to center an image or video at its original pixel size
inside a layer. Each axis is independent. A wide, short source loses its
outer columns and receives padding above and below. An odd extra pixel
falls on the right or bottom. Insets reveal layers underneath through the
padding. The composition background fills uncovered areas on opaque exports.

This corrects earlier FFmpeg video exports that retained the input dimensions
instead of the layer box. Use `fill` to stretch to the box or `contain` to
scale proportionally. Natural-size video supports native software decoding,
forward prefetch, reverse and Metal compositing. [VideoToolbox](../native/metal/zero-copy.md) supports all four fit modes on constant- or variable-rate footage with right-angle orientation for forward and frozen playback. Hardware encoding is a separate choice. Explicit
subject focus applies only with `cover`.

## Looped footage

[Video repeat timing](schema.md#video-repeats) uses the export frame grid.
The shared evaluator and the DOM player select a source picture for each
local frame, so seeking and stepping do not depend on prior playback.

- Native software and standalone VideoToolbox decode share a 128 MiB cache
  across reverse and repeating layers, with up to 120 frames per window.
  The limit covers cached pictures only. Decoders, transform buffers and
  output surfaces consume additional memory. A source frame larger than
  its share fails before allocation. An implicit end requires local
  `ffprobe` video stream timestamps. The exclusive end cannot exceed 216001.
- Metal can composite those pictures. With both VideoToolbox options and
  `KAVIO_ZERO_COPY=1`, [short forward loops](../native/metal/zero-copy.md#short-forward-loops)
  can retain decoder textures directly. Reverse, implicit ends and intervals
  exceeding 120 frames fail in that mode. The shared cache holds up to
  128 MiB of decoder surfaces across the scene.
  Software prefetch needs at least one separate forward layer.
- FFmpeg direct and browser-overlay video planes buffer a fitted interval
  only when a repeat is needed. The limit is 128 MiB per interval and
  256 MiB estimated across repeat and reverse buffers. Repeated trimmed
  footage with animated subject crop requires native rendering. FFmpeg
  can stream a whole untrimmed source repeatedly without this cache.
