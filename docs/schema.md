# Kavio JSON Schema

Kavio compositions are versioned JSON documents. The current schema version is
`0.1`.

```json
{
  "version": "0.1",
  "composition": {
    "width": 1080,
    "height": 1920,
    "fps": 30,
    "durationFrames": 150,
    "background": "#111111",
    "colorSpace": "srgb"
  },
  "props": {},
  "assets": {},
  "layers": [],
  "audio": [],
  "exports": []
}
```

The canonical JSON Schema file is available at
`packages/schema/schema/kavio-0.1.schema.json`.

## Composition

`composition` defines the base timeline:

- `width` and `height`: base canvas dimensions.
- `fps`: timeline frame rate.
- `durationFrames`: total timeline length.
- `background`: optional color or `transparent`.
- `colorSpace`: optional `srgb` or `display-p3`.

## Props

`props` declares placeholders that can be resolved by a batch row, editor, API
call, or builder script.

Supported prop types:

- `string`
- `number`
- `boolean`
- `color`
- `url`
- `enum`
- `asset`

Template values use double braces:

```json
{
  "props": {
    "headline": {
      "type": "string",
      "required": true,
      "maxLength": 120
    }
  },
  "layers": [
    {
      "id": "headline",
      "type": "text",
      "startFrame": 0,
      "durationFrames": 90,
      "text": "{{headline}}"
    }
  ]
}
```

## Assets

`assets` is an object keyed by asset id.

Supported asset types:

- `video`
- `image`
- `audio`
- `font`
- `subtitle` for local SubRip or WebVTT files

Each asset has a `src`. Timed media can include trim and loop options. Font
assets include a `family` name used by text styles.

### Video repeats

Set `loop: true` on a video asset. The repeat starts at the sum of
`trimStartFrames` and the layer's `offsetFrames`. Give an exclusive
`trimEndFrames` greater than that sum. For example, start 1, offset 1 and
end 7 select frames 2 through 6. At 1.5× speed the first six output pictures
are 2, 3, 5, 6, 3 and 4. Reverse walks the resulting output sequence backwards.
Zero speed holds the first selected picture. The layer duration controls when
the output ends. Explicit audio tracks keep their own clocks.

With both starts at zero you can omit the end to repeat a whole source.
Native rendering uses the first video stream's duration. A browser media
element can include a longer audio tail in its duration, so give the video
end explicitly for identical scrubbing on mixed-duration files.
See [backend limits](rendering.md#looped-footage).

## Layers

Supported layer types:

- `video`
- `image`
- `text`
- `shape`
- `caption`

All layers share:

- `id`
- `type`
- `startFrame`
- `durationFrames`
- Optional `position`, `anchor`, `size`, `opacity`, `rotation`, `scale`, `z`,
  `track`, `keyframes`, `effects`, `mask`, `transitionIn`, and
  `transitionOut`.

Layer timing is inclusive at `startFrame` and exclusive at
`startFrame + durationFrames`.

Video layers and audio tracks can set a nonnegative integer `offsetFrames`.
This skips source frames after the asset's `trimStartFrames`, so multiple
cuts can reuse one asset. The layer or track's `startFrame` still determines
where the cut appears in the output.

Text and caption layers accept [paragraph direction](native-fonts.md#paragraph-direction)
through `style.direction` with values `ltr` or `rtl`. The physical
`style.align` remains independent of reading order.

## Coordinates And Sizes

Numeric values are pixels. Percentage values are resolved against the relevant
canvas dimension:

- `"50%"`: axis-relative percentage.
- `"50%w"`: percentage of canvas width.
- `"50%h"`: percentage of canvas height.

Anchors can be named values such as `center`, `top-left`, and `bottom-right`, or
explicit `{ "x": 0.5, "y": 0.5 }` points.

## Keyframes

The MVP supports numeric keyframes for:

- `opacity`
- `x`
- `y`
- `scale`
- `rotation`

Supported easing names include `linear`, quadratic/cubic, circular, exponential,
back/anticipate, elastic, and bounce variants, plus
`cubic-bezier(x1,y1,x2,y2)`.

```json
{
  "keyframes": {
    "opacity": [
      { "frame": 0, "value": 0, "easing": "outQuad" },
      { "frame": 15, "value": 1 }
    ]
  }
}
```

Keyframe segments may also use deterministic timing objects. The timing on a
keyframe controls interpolation from that keyframe to the next keyframe.

```json
{
  "keyframes": {
    "opacity": [
      { "frame": 0, "value": 0, "timing": { "type": "steps", "steps": 4 } },
      { "frame": 15, "value": 1 }
    ]
  }
}
```

## Transitions

`transitionIn` and `transitionOut` use local layer frames and require `type`.
Legacy flat transitions keep using `durationFrames` and optional `easing`.
Transitions may instead provide a `timing` object, whose duration is used when
`durationFrames` is omitted. The transition types are `fade`, `slide`,
`wipe`, `crossfade`, `zoom`, `push`, `spin`, `rotate`, `flip`, `blurDissolve`,
`colorDissolve`, `dip`, `iris`, `stretch`, `squeeze`, `clockWipe`, `barWipe`,
`gridWipe`, `tileReveal`, `radialBlur`, `zoomBlur`, `bookFlip`,
`pageCurlLite`, `skewSlide`, `expandMask`, `letterboxReveal`, `filmFlash`,
`cameraWhip`, `cover`, `reveal`, `diagonalWipe`, `grayscaleDissolve`, `none`,
`pushCut`, `zoomInOut`, and `dreamyZoom`. The exported `transitionTypes` array
lists the full catalog. See the [transition guide](transitions.md) for native limits.

Optional tuning fields include `direction`, `axis`, `shape`, `corner`, `color`,
`amount`, `intensity`, `rows`, `columns`, and `easing`; see [Animation](animation.md) for
behavior details.

Deterministic timing object types are:

- `tween`: optional `durationFrames` plus named `easing`.
- `spring`: optional `durationFrames`, `stiffness`, `damping`, `mass`,
  `restSpeed`, and `bounce`.
- `steps`: optional `durationFrames`, required `steps`, and optional
  `direction` of `start` or `end`.
- `sequence`: ordered `segments`, each with `durationFrames`, optional nested
  `timing`, and optional `from` / `to` progress values.
- `stagger`: child offset timing with `childCount`, `eachFrames`, nested
  `timing`, optional `childIndex`, and optional `from`.

```json
{
  "transitionIn": {
    "type": "fade",
    "timing": {
      "type": "sequence",
      "segments": [
        { "durationFrames": 4, "from": 0, "to": -0.1, "timing": { "type": "tween", "easing": "anticipate" } },
        { "durationFrames": 8, "from": -0.1, "to": 1, "timing": { "type": "spring", "stiffness": 120, "damping": 12 } }
      ]
    }
  }
}
```

## Transition Series

`tracks` is an optional composition-level model for clip-to-clip transitions.
Each track contains ordered `clips` that reference existing layer IDs. A clip
can declare `transitionFromPrevious` with split `presentation` and `timing`
objects:

```json
{
  "id": "b",
  "layerId": "scene-b",
  "startFrame": 48,
  "durationFrames": 42,
  "transitionFromPrevious": {
    "presentation": { "type": "push", "direction": "left" },
    "timing": { "type": "tween", "durationFrames": 12, "easing": "outCubic" }
  }
}
```

The core evaluator compiles each `transitionFromPrevious` into an explicit
overlap window that starts at the incoming clip's `startFrame`. Browser preview
and browser-backed render paths consume those overlap windows so outgoing and
incoming clips are evaluated together on the same frame. The timing duration
must fit inside both the previous clip and the incoming clip, and transition
windows on the same track may not overlap. If `timing.easing` is omitted, the
series uses tween timing's linear default.

Per-layer `transitionIn` and `transitionOut` remain valid for entrances, exits,
overlays, and existing compositions.

## Masks

Layer `mask` is the Phase 8 source model for deterministic matte data. The
stable schema accepts:

- shape masks: `rect`, `circle`, and `diamond`
- image asset masks: `{ "kind": "asset", "asset": "id", "mode": "alpha" }`
- procedural masks: `linearGradient`, `radialGradient`, and `scanlines`

Procedural masks require an integer `seed`. Asset masks must reference an image
asset. Omit `mode` for alpha or choose `"luminance"` to multiply the image's
brightness by its alpha. The latter is experimental in Chromium, [native CPU and Metal rendering](native-masks.md#local-image-masks) and [static hybrid graphics](hybrid.md). Set `mask.invert` to true to use one minus the sampled coverage, then multiply by mask opacity.
Optional `resolution` metadata declares the intended mask sampling size
and is checked against render-planning budgets.

```json
{
  "mask": {
    "source": {
      "kind": "procedural",
      "type": "scanlines",
      "seed": 42,
      "frequency": 10,
      "resolution": { "width": 1080, "height": 1920 }
    }
  }
}
```

Video masks, noise/dither/threshold fields, light leaks, film
burns, and generated overlays are reserved for later phases and are not valid
stable schema values today.

## Captions

Caption layers can define cues and word timings. The core evaluator resolves the
active cue, line text, active word, and highlight state for any frame.

Use `{"kind":"inline","cues":[...]}` for word timing. For a local file,
declare `"words":{"type":"subtitle","src":"captions.srt"}` in assets and set
the layer source to `{"kind":"srt","asset":"words"}`. The CLI loads these files
under the project directory. SDK callers opt in with `subtitleRoot`.
See [file caption limits and timing](subtitle-conversion.md#rendering-subtitle-files).

The default active cue mode is word highlighting. When no word timings
exist, the cue uses its line text. Set `style.highlight.mode` to `"line"`
for a whole cue or `"none"` for plain text. Native scheduling and browser
capture reuse observe the same cue and word boundaries.

When timed words match the cue in order, the shared evaluator preserves
punctuation, spaces, explicit line breaks and bidi formatting between them.
Only the timed word takes the active color. For example, words `你好` and
`世界` in `你好，世界！` keep the comma and exclamation mark without adding
spaces. For a partially transcribed or rewritten cue whose spoken text
cannot be matched, word mode keeps the existing display of timed words
joined with spaces. Use line mode to show the full rewritten text.

If both `anchor` and `position` are absent, `safeArea` defaults to
`"bottom"`. The default width is 86% of the export canvas rounded to a
whole pixel. This single cue uses two fixed 20-pixel lines plus four pixels
of padding on each edge. It needs no explicit size on native or browser.

```json
{
  "id": "closing",
  "type": "caption",
  "startFrame": 0,
  "durationFrames": 90,
  "safeArea": "bottom",
  "source": {
    "kind": "inline",
    "cues": [{ "startFrame": 0, "endFrame": 90, "text": "Next stop\nCentral Station" }]
  },
  "style": {
    "fontFamily": "Inter",
    "fontSize": 16,
    "lineHeight": 1.25,
    "padding": 4,
    "wrap": false,
    "align": "center",
    "color": "#ffffff",
    "background": "#151515"
  }
}
```

See [native sizing limits](native-caption-scale.md#caption-placement)
before omitting height on other caption tracks. A requested local font
weight must [match the actual face](native-fonts.md).

## Audio

`audio` contains timeline-level audio tracks. Tracks reference audio assets.
To use a video's soundtrack, declare a second asset with the same `src` and
`type: "audio"`. Tracks can define role, start frame, duration, volume, fades, loop behavior,
and ducking behavior. Supported finite loops execute through FFmpeg whole-asset
or trimmed-range repeat paths; ambiguous source ranges remain non-looping with
planner diagnostics. Ducking executes through FFmpeg sidechain compression.

### Volume automation

An audio track can multiply its base volume by a local linear envelope.
For example, these keys cross from silent to full gain over 15 frames and
hold for 15 frames before fading back to silence.

```json
{
  "id": "bed",
  "asset": "recording",
  "role": "source",
  "startFrame": 30,
  "durationFrames": 45,
  "volume": 0.8,
  "volumeEnvelope": [
    {"frame": 0, "value": 0},
    {"frame": 15, "value": 1},
    {"frame": 30, "value": 1},
    {"frame": 45, "value": 0}
  ]
}
```

Use 1–64 keys per track and up to 512 keys per composition. Values are
linear gain from zero to one. Frames increase strictly and can include the
exclusive end boundary. Endpoints hold outside the keyed interval. The
envelope follows elapsed track time across source trims and loops. Existing
fades multiply this curve. Preview samples the shared evaluator on each
composition frame. FFmpeg evaluates the curve per sample on all channels
before timeline delay, ducking and final normalization.

Optional track `pan` ranges from -1 (left) to 1 (right). Omit it or
set it to zero to preserve the input layout. Nonzero values use Web Audio
stereo panning after gain automation in preview and export. Mono feeds both
input channels at unity. Panning moves the opposite channel toward the
selected side and can increase peak levels, so leave headroom. Mono and
stereo are the verified inputs. Surround downmix parity is unverified.

Multiple voiceover tracks can overlap. A ducking request uses the combined
signal of every other matching role, without reducing a lone active speaker's
detector level. Give all audio tracks unique IDs.

## Shape paint and compositing

A [circle](native-shapes.md) uses `"shape": "circle"` with a square pixel size
such as `"size": {"width": 80, "height": 80}`. Omit `radius` for circles.
A rectangle or circle can set a `gradient` that replaces its solid fill.
For [text and caption ink](native-text-motion.md#gradient-text-and-captions)
set the same object on `style.gradient`. Stops use hex
RGB or RGBA colors, with 2 to 16 strictly increasing offsets from 0 to 1.
The first and last colors extend to the edge of the shape. This example
runs left to right with a translucent midpoint.

```json
{
  "kind": "linear",
  "angle": 90,
  "stops": [
    {"offset": 0, "color": "#092448"},
    {"offset": 0.6, "color": "#31c2af80"},
    {"offset": 1, "color": "#e0f9f8"}
  ]
}
```

CSS angles increase clockwise from straight up. Use −360 through 360 degrees,
defaulting to 180. For a centered elliptical gradient set `kind` to `radial`
and omit `angle`. The radii are half the shape's width and height. Both paints
use premultiplied sRGB interpolation. Native rendering rasterizes the paint once
and reuses it as the shape moves. Animated color stops remain open.

Set `blendMode` on a layer to `normal` (default), `multiply`, `screen`,
`overlay`, `darken`, `lighten`, `difference`, `exclusion` or `hard-light`.
Non-normal modes require the layer's actual backdrop. The built-in browser
export supports blended graphics without video. Use native CPU or Metal
for blending graphics with footage. FFmpeg-direct refuses non-normal blends.

## Exports

`exports` declares target outputs such as reels, square, and landscape variants.
Export presets can override dimensions, FPS, codec settings, background and
layer layout. For text and captions, set `style.gradient` on the layer or
under `layerOverrides.<layerId>.style` in a preset. Use the same stop format
as [shape paint](#shape-paint-and-compositing). A preset replaces the entire
gradient, including its type, angle and stops. Other style fields such as font
size remain in effect. The validator checks gradient stops and registered
font families in overrides before rendering.

Formats are `mp4`, `webm`, `mov`, `gif`, `png-sequence`, and `png`. The `png`
format renders a single still image: the optional `frame` field selects which
composition frame to capture (default 0, validated against `durationFrames`).
The `png-sequence` format renders every composition frame into a directory as
zero-based, five-digit files (`frame-00000.png`, `frame-00001.png`, ...). For
both PNG formats codecs do not apply, and `background: "transparent"` preserves
the alpha channel.

| Format | Default codec | Other supported codecs |
| --- | --- | --- |
| MP4 | `h264` | `hevc`, `av1` |
| WebM | `vp9` | `av1` |
| MOV | `prores` | `hevc` |

Set `"codec": "av1"` for software AV1 with FFmpeg's `libsvtav1` encoder.
Kavio uses SVT preset 8 and accepts `crf` or a target `bitrate`, which takes
precedence. HEVC uses `libx265` by default or [VideoToolbox](hardware-encoding.md)
on request. Both HEVC encoders use the `hvc1` tag. For transparent video,
choose VP9 in WebM or ProRes in MOV.

The builder SDK provides helpers for common presets:

- `exportPreset.vertical()`
- `exportPreset.reels()`
- `exportPreset.instagramReels()`
- `exportPreset.tiktok()`
- `exportPreset.youtubeShorts()`
- `exportPreset.facebookReels()`
- `exportPreset.square()`
- `exportPreset.portrait()`
- `exportPreset.landscape()`
- `exportPreset.social()`
- `exportPreset.custom(...)`

For raw JSON editing, use the CLI to list supported social media presets or
print one export object that can be pasted into `exports`:

```bash
node packages/cli/dist/index.js presets
node packages/cli/dist/index.js presets instagram-reels
```

### Subject crop

Video layers can include `crop` metadata for deterministic subject-aware cover
crops. `crop.mode: "subject"` uses normalized `x` and `y` focus coordinates, or
sorted `keyframes`, to keep the subject framed when the source aspect ratio does
not match the export aspect ratio. The focus selects a fraction of the available overflow on each axis. A value of 0 aligns the leading edge and 1 aligns the trailing edge. Other fit modes ignore crop metadata.

Subject keyframes use layer-local output frames. Preview and FFmpeg export apply the outgoing key’s easing (linear by default), hold the nearest endpoint outside the keyed interval and keep the crop moving forward when the source freezes or reverses. A nonempty keyframe list takes precedence over static coordinates. Nonlinear spans are sampled at integer frames during export, with a 1,200-sample budget and an 80,000-character expression limit per crop. Longer linear intervals remain compact. Smoothing metadata does not change interpolation.

Native software decode and software prefetch also apply focus on the output
clock. Static focus runs during decode. Animated focus uses a bounded scaled
source surface and selects a crop after sampling, including on held pictures.
Both FFmpeg and native keep linear keys compact. A hold adds at most one
sample immediately before its next key. Other eased spans expand to integer
samples. The native plan has a total
limit of 8,192 samples per layer. Native animated crop needs local `ffprobe`
(or `KAVIO_FFPROBE_PATH`) and known input geometry. The retained surface budget
includes the extra source buffers. [VideoToolbox](../native/metal/zero-copy.md) supports constant or variable frame rates, unmirrored right-angle orientation and forward or frozen playback. Standalone hardware decode uses local ffprobe. Direct Metal export reads track dimensions through AVFoundation. Both paths accept different source and layer dimensions.

## Validation

Use the CLI:

```bash
node packages/cli/dist/index.js validate examples/basic-json/composition.json
```

Or use the package API:

```ts
import { validateComposition } from "@kitsra/kavio-schema";

const result = validateComposition(document);
if (!result.ok) {
  console.error(result.errors);
}
```

Validation reports all discovered errors using stable codes, JSON paths, stages,
hints, and retryability flags.

### Freeze frames

Set a video layer's `playbackRate` to 0 to hold its source picture for the entire layer. The source position is the sum of the asset's `trimStartFrames` and the layer's `offsetFrames` in composition frames. Native and FFmpeg-direct exports support this. Audio tracks remain independent. Negative playback rates are invalid.

### Audio mix gain

The optional top-level `audioMix` defaults to `"normalized"`, preserving existing
FFmpeg mix and loudness behavior. With `"sum"`, Kavio adds stereo tracks at
their authored gains on a 48 kHz clock. Silent, trimmed or muted tracks do
not attenuate other tracks. Leave headroom for overlaps to avoid clipping.
Explicit loudness processing is still available. [Editor audio clips](editor-audio-clips.md)
use this mode so an edit to one clip does not rescale the entire program.
