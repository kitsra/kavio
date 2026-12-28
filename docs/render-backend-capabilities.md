# Rendering backend capabilities

I = implemented for the indicated case, P = partial, E = experimental, U = unsupported by design, M = missing. Browser means browser-overlay export with FFmpeg, not arbitrary React code. React SSR replaces the visual driver. The local editor compiles to the same JSON.

| Capability | Browser | FFmpeg direct | Rust CPU | Rust + Metal |
|---|---|---|---| --- |
| [Overlapping independent audio clips](editor-audio-clips.md) via FFmpeg final mix | I | I | E | E |
| Opaque video export with explicit audio mix | I | I | E | E |
| [Linear gain automation and multi-speaker ducking](schema.md#volume-automation) via FFmpeg | I | I | I | I |
| [Short CPU range checkpoints](native-checkpoints.md) | U | U | E | U |
| Opaque PNG still and sequence with footage | I | U | E | E |
| Transparent PNG still and sequence | I | U | U | U |
| GIF | I | U | U | U |
| [Absolute RGB frame ranges](rendering.md#native-frame-ranges) | U | U | E | E |
| Alpha MOV/WebM | I | U | U | U |
| Sequential local clips and offsets | I | P | E | E |
| Simultaneous clips | P | U | E | E |
| [Overlapping video track transitions](rendering.md#native-video-track-transitions) | U | U | E | E |
| Frame-timed inset video with eased x/y | P | U | E | E |
| [Moving video between graphics layers](rendering.md#interleaved-graphics-and-video) | P | U | E | E |
| [VideoToolbox VFR and frame-rate conversion](../native/apple/README.md#source-timing) | U | U | E | E |
| Rate changes, VFR and frame selection | P | P | P | P |
| Freeze at source offset | P | I | E | E |
| [Software decode prefetch](native-prefetch.md) | U | U | E | E |
| [Required zero-copy forward repeats](../native/metal/zero-copy.md#short-forward-loops) | U | U | U | E |
| [Looped footage](rendering.md#looped-footage) | P | P | E | E |
| Reverse playback | P | P | E | E |
| Static subject crop with cover fit and software decode | I | I | E | E |
| [Standalone hardware decode of tagged 8-bit SDR HEVC Main](../native/apple/README.md) with bounded reordering | U | U | E | E |
| [VideoToolbox quarter-turn display orientation](../native/apple/README.md#display-orientation) before sizing | U | U | E | E |
| VideoToolbox cover, fill, contain and natural size at independent source dimensions | U | U | E | E |
| Static and animated subject crop via VideoToolbox | U | U | E | E |
| Animated subject crop on the output clock | P | P | E | E |
| Local images and animated transforms | I | P | E | E |
| [Natural-size images and videos](rendering.md#natural-size-media) with software decode | I | P | E | E |
| [Circle layers with equal pixel dimensions](native-shapes.md) | I | U | E | E |
| [RGB, RGBA and transparent paints on rectangular shapes](native-shapes.md#flat-colors) | I | I | E | E |
| [Rectangles, rounded corners and inside strokes](native-shapes.md) | I | P | E | E |
| [Wrapped type, explicit line breaks, tracking, spacing](native-fonts.md) | I | U | E | E |
| [Line limits and caption character widths](native-fonts.md#explicit-line-breaks) | I | U | E | E |
| [Local font faces](native-fonts.md) | I | U | E | E |
| [Declared local font fallback chains](native-fonts.md) | I | U | E | E |
| [Explicit paragraph direction for titles and captions](native-fonts.md#paragraph-direction) | I | U | E | E |
| [Aligned timed words with authored punctuation, no-space joins and breaks](native-fonts.md#timed-multilingual-words) | I | U | E | E |
| RTL and emoji | P | U | P | P |
| Stroke and shadow on text and captions | I | U | E | E |
| Text background and padding | I | U | E | E |
| [Type-on and seeded scramble motion](native-text-motion.md), character, word, line or full text | I | U | E | E |
| [Cascade, tracking and highlight sweep](native-text-motion.md) | I | U | E | E |
| [Reusable Chromium planes with native shape motion and text opacity](hybrid.md) | U | U | E | E |
| [Local SRT and VTT files](subtitle-conversion.md) resolved before rendering | I | U | E | E |
| [Explicit local 100–900 weights in 100-point steps](native-fonts.md) | I | U | E | E |
| [Implicit height for continuous fixed-line cues and unscaled timed words](native-caption-scale.md) | I | U | E | E |
| [Caption safe areas with explicit height and optional width](native-caption-scale.md) | I | U | E | E |
| Timed captions, [word and line highlight scaling](native-caption-scale.md) | I | U | E | E |
| Transition catalog (36 names) | I | P | E | P |
| [Static brightness, contrast, saturation and tint](native-effects.md) | P | U | E | E |
| [Static and transition blur](native-effects.md) | P | U | E | E |
| [Hold keyframes](animation.md#easing) for shape position | I | U | E | E |
| [Hold easing for subject focus](schema.md#subject-crop) with software decode | P | I | E | E |
| [Static rect, circle and diamond masks](native-masks.md) | I | U | E | E |
| [Seeded linear, radial and scanline masks](native-masks.md#procedural-masks) | I | U | E | E |
| [Image alpha and luminance masks with optional inversion](native-masks.md#local-image-masks) | P | U | E | E |
| [Linear and radial glyph fills](native-text-motion.md#gradient-text-and-captions) | I | U | E | E |
| [Linear and radial shape fills](schema.md#shape-paint-and-compositing) | I | U | E | E |
| [Nine blend modes](native-effects.md#layer-blending) | P | U | E | E |
| Track mattes, paths, LUT, keying | M | U | M | M |
| HDR and managed wide gamut | M | M | M | M |
| VideoToolbox H.264 and HEVC encode on macOS | I | I | I | I |
| Software HEVC, VP9, ProRes via FFmpeg | I | I | I | I |
| Required VideoToolbox H.264 decode | U | U | E | E |
| [Shared VideoToolbox HEVC and reordered H.264 frames](../native/metal/zero-copy.md) | U | U | U | E |
| Metal compositor option | U | U | U | E |
| wgpu compositing | M | M | M | M |
| Custom React frames | I | U | U | U |
| Offline static HTML and CSS import | P | U | U | U |

SDK and CLI default to browser-overlay. MCP defaults to auto. Auto checks direct support, then native eligibility when nativeBinary or KAVIO_NATIVE_BINARY is configured, then browser. Explicit native rendering requires a built binary. SDK and MCP render results expose the selection explanation in `timings.backendReason`. When automatic selection reaches browser capture, it identifies the direct limitation and the first native constraint or missing binary configuration. Consult getDirectRenderSupport and getNativeRenderSupport on a resolved export view. Each reports the first unsupported constraint. A static pass cannot verify file contents, glyph coverage or device availability.

[Subject crop](schema.md#subject-crop) uses the available overflow in each axis. Native software decode accepts static and animated focus for cover fit. VideoToolbox accepts right-angle display rotation for [subject crops](../native/metal/zero-copy.md) within its source and queue limits. Reverse supports software and buffered VideoToolbox decode. Animated focus uses outgoing keyframe easing, including during reversed and frozen footage. Crop smoothing remains open.

## Render intermediate representation

KavioDocument 0.1 stays canonical. Export selection resolves canvas and asset paths. The core evaluator supplies frame-local layout, easing, caption state and overlap windows. compileNativeScene lowers this into an internal protocol-2 scene with output dimensions, frame count, opaque background and stable z-ordered layers. Each has a local surface, anchor, half-open frame window and sparse states keyed by absolute output frame. The latest state holds until the next sample. Rust composites in that order and writes RGB24 under backpressure. FFmpeg owns audio and final encoding. This internal format is not a project migration target.

### Dynamic surfaces

A video content record carries an absolute local path, fit, export fps, offset_frames and playback_rate. The decoder normalizes timestamps to the export grid. Rust selects offset plus floor of local frame times rate. Zero holds the offset picture. Optional `trim_end_frames` is an exclusive absolute sample boundary. The combined offset must fall before it. Non-looping clips hold the last sample selected at the requested playback rate when the requested index would exceed this boundary. Reverse applies to that bounded sequence. By default one sequential FFmpeg child supplies each video surface. Rust retains one RGBA picture per forward decoder by default. [Software prefetch](native-prefetch.md) adds one bounded spare per forward decoder. The optional `looped` flag defaults to false. Reverse and repeat playback refill bounded windows. They do not use forward prefetch. The optional [macOS helper](../native/apple/README.md) requires verified hardware decoding for CFR or VFR H.264 and tagged 8-bit SDR HEVC Main inputs with bounded reordering. Single proxies and [adaptive editing copies](preview.md#generate-adaptive-editing-copies) are separate FFmpeg operations. Preview URLs never replace export assets.

Inline captions compile to text content with a sparse captions array. Each sample has an absolute frame, text, highlight RGBA and half-open UTF-8 byte ranges. Empty cue text clears glyphs and retains any box background. For [variable-height captions](native-caption-scale.md#changing-cue-heights-and-gaps), optional `boxHeight` gives the active paint height in pixels. CPU and Metal composite the same top-aligned RGBA surface with transparent trailing rows and a corrected anchor. Omitting the field preserves the layer height. Type-on samples carry a visible UTF-8 byte range into the original layer text instead. The shared evaluator decides cue visibility and active words, including gaps. Older binaries reject new content fields. Rebuild before selecting these features.

Text content can specify `max_lines` and captions can specify
`max_chars_per_line`. The compiler omits an unlimited line count.
Both positive limits are capped at 16,384, the native payload byte budget.
Shaping measures the primary font's zero advance for the width cap. For a
truncated line, the renderer reshapes a suffix ending in U+2026 up to 64
times. If no candidate fits it reports a layout error. This bounds the
search for a fit on unusually long or complex runs.

## Native compositor policies

CPU is the default. Metal is experimental and accepts up to 32 ordered layers with supported transforms, opacity and retained textures. Protocol 12 supports [transition washes](native-effects.md) before grayscale, color and mask processing. Inset wipes, circle and diamond irises, diagonal and clock wipes, bars, grids and tiles run on Metal. Bars, grid and tiles combined with a second clip require CPU compositing. Blur has an eight-layer and 256 MiB scratch limit. Unsupported transforms require CPU. Rebuild the Metal helper and shader together when changing protocols. Select `metal` to require Metal or `prefer-metal` to allow CPU fallback with a reason. The same choice is available in the SDK, CLI and MCP for native rendering. A shared VideoToolbox transfer may retry via RGB while retaining required Metal compositing. See [Metal setup](../native/metal/README.md).

## Reverse video

Set `reverse: true` on a video layer. The source selection is the ordinary forward sequence read from its last sample to its first. Animation and explicit audio tracks retain their own timeline order. The native compiler adds `reverse_frames` to the protocol-2 video surface. Software decoding caches up to 120 normalized samples per window, dividing a 128 MiB cache allowance across reverse layers with a minimum of one frame per layer. Cache misses decode from the timestamp origin for accuracy. Long high-resolution reversals can be slow. On macOS, VideoToolbox reverse uses the [standalone decoder](../native/apple/README.md#reverse-windows) and a bounded host window. Shared Metal encoding remains available. Zero-copy video input does not support reverse. Both FFmpeg paths use the reverse filter after fitting, with a 256 MiB estimated aggregate buffer ceiling. When this ceiling is exceeded use native mode with software decoding.

### Browser video planes

Transparent ProRes MOV and VP9 WebM use an RGBA canvas for video insets, including transparent contain padding and gaps. Browser-overlay interleaves up to eight runs of graphics with video on the built-in stage. It samples eased x/y positions on the shared frame clock and starts each inset at its first source sample. Animated moves are limited to 1,800 frames per clip and 80,000 combined coordinate expression characters. Video masks, transitions, rotation, scale and opacity changes require a compatible native export. Direct video requires continuous full-canvas coverage. See `packages/render/test/video-plane-e2e.mjs`.

In `auto` mode, an explicit `software-prefetch` or `videotoolbox` decoder selects native video preflight even for direct-eligible clips. Missing native support fails the request. The SDK and CLI retain their existing defaults when mode is omitted.

## Authoring, analysis and delivery boundaries

These rows describe how the result reaches each export path. A shared
preprocessing or audio feature does not imply a GPU implementation.
An unsupported custom adapter can still produce ordinary JSON for supported
layers before the renderer starts.

| Capability | Browser | FFmpeg direct | Rust CPU | Rust + Metal |
|---|---|---|---|---|
| Gain, stereo pan, mute and local gain keys in the shared FFmpeg mix | I | I | I | I |
| Source offset, explicit duration, fades and finite audio loops | I | I | I | I |
| Editor join fades and target loudness in cached PCM assembly | I | I | U | U |
| EQ, noise reduction and voice enhancement adapters | M | M | M | M |
| Track sends, buses, stems and write automation during playback | M | M | M | M |
| Software AV1 delivery via libsvtav1, MP4 or WebM | I | P | P | P |
| Hardware AV1, NVENC, Quick Sync and VAAPI selection | M | M | M | M |
| Decoded output inspection, scopes and contact sheets | I | I | I | I |
| Shape clip combined with bar, grid or tile pattern | P | U | E | U |
| Dynamic custom JS frame callback with trusted HTML driver | E | U | U | U |
| Custom React or HTML driver combined with native hybrid capture | U | U | U | U |
| Nested supported HTML blocks with explicit local assets | P | U | U | U |
| Third-party GSAP timeline provided by trusted caller | P | U | U | U |
| Rust/WASM renderer embedded in a web player | M | U | M | M |
| Invalidate affected native frame ranges using active layer dependencies | U | U | E | U |
| Recompose only changed layers inside a cached frame | M | M | M | M |
| Local persistent render queue and distributed scheduler | M | M | M | M |
| Untrusted script sandbox, Lottie, Three.js and custom Canvas adapters | M | U | U | U |

The local editor's [waveforms](editor-waveforms.md), [meters](editor-meters.md),
[solo monitoring](editor-source-monitor.md) and [transport](editor-shuttle.md)
are preview features. The [project history](agent-edits.md#shared-project-history)
records reversible edits. These controls do not add exported layers.
[Speaker turns and shot detection](recording-analysis.md#shot-boundaries-and-speakers)
provide editing evidence. Mixed-speaker analysis requires a supplied
diarizer or RTTM. [Portrait framing](vertical-framing.md) generates crop
metadata before rendering. [Visual audit](quality-audit.md) uses browser
layout for overflow checks, so native font placement still needs decoded
frame inspection.
