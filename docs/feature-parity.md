# Feature audit · 27 December 2026

The [agent-first backlog](agentic-video-roadmap.md#agent-first-backlog) sets implementation priorities.

This inventory covers the requested workflows. A product category does not imply API or pixel compatibility. See [visual backend coverage](render-backend-capabilities.md) for what survives export. Shared authoring features apply before backend selection.

## Reference contracts

Remotion [composition registration](https://www.remotion.dev/docs/composition), [sequences](https://www.remotion.dev/docs/sequence), [Player](https://www.remotion.dev/docs/player/) and [rendering](https://www.remotion.dev/docs/renderer/render-media) separate discoverable metadata and props from frame-local React execution, interactive playback and export. Kavio 0.1 resolves a JSON document and export view first. Custom React output goes through the browser driver.

HyperFrames specifies [timed DOM elements, media and nested compositions](https://github.com/heygen-com/hyperframes/blob/main/docs/reference/html-schema.mdx) and [CLI inspection](https://github.com/heygen-com/hyperframes/blob/main/docs/packages/cli.mdx) across referenced files and sampled frames. Kavio's HTML harness currently hosts its own generated DOM. Loading arbitrary user code requires a separate trust boundary.

The [integrated results](#integrated-changes-since-the-audit) and
[FilmCraft inventory](filmcraft-parity.md) track current status. The
opening table records the initial gaps for comparison.

## Shared capabilities at audit start

| Area and evidence | Implemented | Partial or experimental | Missing |
|---|---|---|---|
| React, packages/react | static per-frame SSR, frame/config hooks | injected driver serializes batch | discovery, dynamic metadata, validated props, nested sequences, series, loop, freeze, interpolation and spring API, async gates, interactive preview, client export, shared React pool |
| HTML | generated capture harness | local asset serving and font readiness for Kavio | local HTML import, CSS/WAAPI and GSAP seeking, blocks, frame callbacks, conversion, sandbox, timeline lint, contrast and nondeterminism checks |
| Editor, packages/cli/editor | recording cuts, transcript edits, motion overlay keys, scene cache | multiple recordings, [overlapping audio clips](editor-audio-clips.md), preview, timeline and waveform editing | full multitrack mixer, media drop, grouping and locks, graph editor, ripple tools, keyframe clipboard, transition handles, tablet recovery workflow |
| Motion, core and builder | numeric keyframes, easing, spring and stagger helpers, transition presets | perspective and skew inside transitions | hierarchy, animated pivots, general 3D camera, path morphing, particles, data charts, beat-driven motion, Lottie, Three.js and canvas adapters |
| Templates | JSON substitution, reusable builder helpers | relative layout and export variants, batch renders | brand kits, automatic layout and fitting, preview registry, migrations and portable packages |
| Speech and audio | local transcription, editable words, silence detection, explicit soundtrack mix, reversible source edits | caption styles, subtitle sources, loudness normalization | diarization, speaker styling, ASS round trip, filler detection, shot/highlight suggestions, tracking, punch-ins, B-roll, beat markers, EQ and voice cleanup |
| Player, browser-renderer | seek, step, loop option, play/pause, export view, safe zones | reloadable document and DOM stage | React wrapper, events, speed, mute, fullscreen, proxies, adaptive resolution, WASM |
| Infrastructure, render and editor | browser pool, streaming queue, cancellation, progress, scene checksum reuse and pruning | worker parallelism, interrupted scene reuse, timing metadata | resource scheduling, range cache, distributed contracts, persistent job queue, remote adapters, checkpoint orchestration |
| Agent tools, packages/mcp | validation, planning, render and inspection | structured diagnostics, fixture-specific transition contact sheets | general visual QA, collision/overflow audit, automatic repair, searchable template catalog |

A missing entry means no end-to-end implementation identified during inspection. Dedicated editor controls and external integrations need individual acceptance tests before claiming parity.

## Integrated changes since the audit

| Workflow | Status | Tested boundary |
|---|---|---|
| Local video and animated picture-in-picture | Experimental | Browser export supports [timed insets with eased x/y](render-backend-capabilities.md#browser-video-planes). Native streams two simultaneous sources with transforms and intervening graphics. The cut test checks colors immediately before and after the edit. Sequential decode and source limits still apply. |
| Reframing | Partial | [Cover focus](schema.md#subject-crop) supports static and eased animation on native software decode, [VideoToolbox](../native/metal/zero-copy.md), FFmpeg and browser preview. The [editor](editor-framing-controls.md) supports manual focus and cuts. Rotated native crops remain open. |
| [Video repeats](schema.md#video-repeats) | Partial | Frame checks cover software, standalone hardware decode, CPU, Metal, direct and overlay export. [Shared Metal decoding](../native/metal/zero-copy.md#short-forward-loops) supports bounded, explicitly trimmed forward repeats. |
| Freeze | Implemented for native and FFmpeg direct | Zero playback rate holds the picture at the combined source offset. Verified decoded pixels throughout an export. |
| Forward software prefetch | Experimental | [One frame per decoder](native-prefetch.md), checked memory budget, explicit SDK, CLI and MCP selection and decoded equality. |
| [Static hybrid capture](hybrid.md) | Experimental | Opt-in Chromium snapshots interleaved with native planes, up to eight retained graphics. Shapes support native motion and text supports opacity changes. |
| [Subtitle interchange](subtitle-conversion.md) | Partial | Plain-text SRT, WebVTT and ASS in the SDK, CLI and MCP. Local SRT and VTT files resolve automatically in CLI preview and render. Use inline conversion for ASS or MCP. |
| Native karaoke | Experimental | [Timed multilingual words](native-fonts.md#timed-multilingual-words) retain punctuation and unspaced script boundaries. Inline cue gaps, multibyte word boundaries, per-word color and clearing. [Scaled active word and line paint](native-caption-scale.md) from zero through four. [Common-face fallback](native-fonts.md#declared-fallback-chains) is experimental for combining marks and joined sequences. Full Unicode segmentation and cross-face shaping remain open. |
| Flat colors | Implemented for the [shared RGB subset](native-shapes.md#flat-colors) | CPU and Metal byte comparisons, FFmpeg frame hashes and browser export checks cover representative paints. Gradient stops remain hex. |
| Encoder choice | Implemented for macOS H.264 and HEVC | Explicit hardware only, one-frame SDK probe, HEVC output checked with ffprobe. The standalone VideoToolbox decoder supports CFR or VFR H.264 and [tagged SDR HEVC Main](../native/apple/README.md) with bounded reordering. The [shared Metal path](../native/metal/zero-copy.md) also handles bounded B-frame reordering. |
| Automatic renderer | Partial | Direct eligibility rejects simultaneous clips and transform animation. A configured native binary can handle supported views before browser fallback. |
| React timeline | Implemented in static frame context | Nested Sequence, Series, Loop, Freeze, [per-interval easing](react.md), interpolation and analytic damped springs. These are Kavio APIs, with no promise of drop-in compatibility. |
| React preparation | Partial | Explicit local registry, typed defaults, schema checks, async metadata and preparation with [scoped delay, continue and cancel handles](react.md), timeout and cancellation. User callbacks still need deterministic inputs. No arbitrary module discovery. |
| React batching | Partial | [Bounded React browser sessions](react.md#performance) with sequential renders per session, parallel input rows and validated per-row component props. Client-side React export remains open. |
| HTML capture | Partial | Trusted HTML frame callbacks, CSS animation seeking via the Web Animations API, missing image/font diagnostics. Offline static HTML imports accept an explicit asset map and [nested local blocks with frame windows](html-blocks.md). Static imports reject active scripts and timed media. The [trusted SDK](html-timelines.md) permits allowlisted scripts, setup and seek callbacks and a paused GSAP-compatible adapter. Its interface was tested with a local stand-in. |
| Embeddable DOM preview | Partial | Programmatic loop, speed, master volume, mute, [transport events](preview.md#monitoring-and-transport-events), state subscriptions, props and fullscreen API. React wrapper and preview-only proxy switching. Local track playback, volume, fades, decoder-aware scrubbing and offline media streaming. No sample-accurate preview mix or measured 60 fps guarantee. |
| Transcript and cuts | Partial | Guarded join for contiguous unanimated scenes. Reviewable English hesitation suggestions use the existing interval index and reversible word removal. See [FilmCraft reuse review](filmcraft-editor-reuse.md). |
| Media and transport | Partial | [Drag declared project sources](editor-media.md), [copy and insert source ranges](editor-clipboard.md), [remappable shuttle, source marks and single-frame stepping](editor-shuttle.md), [waveform zoom and follow](editor-zoom.md). [Independent source monitoring](editor-source-monitor.md) is muted. External file import and source audio solo remain open. |
| Editor history | Partial | Bounded undo, redo and optional project-specific recovery in local browser storage. |
| Sequence edits | Partial | [Two-up roll previews](agent-edits.md#preview-a-roll-edit) use the same cut coordinates in the editor, CLI, SDK and MCP. [Source marks, insert, overwrite, extract, roll, slip, slide and ripple](agent-edits.md) share a frame evaluator across review, SDK, CLI and MCP. No independent track locks. |
| Motion editing | Partial | [Canvas snapping, Bezier and Hold easing, keyframe retiming, layer order, visibility, locks, copy and paste](editor-canvas.md), [group movement, resize and rotation](editor-motion-groups.md) and [source markers](editor-markers.md). |
| Local diagnostics | Partial | [Change-aware review](agent-edits.md#review-a-proposed-edit), [text collision and coverage limits](quality-audit.md#inspect-the-composition), [All selected HTML frames replayed](html-timelines.md#replay-inspection), [native glyph checks](native-fonts.md#glyph-coverage-diagnostics), [live source and rendered frame scopes](scopes.md) and [loudness measurement](audio-analysis.md). |
| Native output | Experimental | [Reverse playback, Metal policy, local font selection, static CPU and Metal color controls, transition washes, shape, image and procedural masks with inversion, caption strokes, shadows and padding](render-backend-capabilities.md). |
| Editing proxies | Implemented for local MP4 and WebM copies | SDK, CLI and MCP generation, [clock-checked editor proxies](local-editor.md#review-with-editing-copies), manual switching and [viewport-based selection](preview.md) from supplied variants or [generated ladders](preview.md#generate-adaptive-editing-copies). |

See [React authoring](react.md), [preview](preview.md), [hardware encoding](hardware-encoding.md) and [benchmark limitations](benchmark-results.md).

## Verified export and editor additions on 28 December

- [PNG still and sequence exports](rendering.md#png-sequences) now include
  footage on the browser path. Opaque native CPU and Metal image export and
  [RGB frame ranges](rendering.md#native-frame-ranges) are experimental.
- [Native CPU checkpoints](native-checkpoints.md) resume short exports and
  reuse unchanged frame ranges. Distributed scheduling and automatic eviction
  for this cache remain open.
- [Source waveforms](editor-waveforms.md), [monitor solo](editor-source-monitor.md)
  and [layer lock, visibility and order](editor-layers.md) have real editor
  tests. Independent source lanes do not yet constitute a multitrack mixer.
- SDK, CLI and MCP [per-preset backend inspection](rendering.md) resolves
  default props and preset overrides before reporting static eligibility.
- [Hybrid capture](hybrid.md) can retain a masked shape and animate its
  transform on the CPU or Metal. Text planes can animate opacity.
- [Audio automation](schema.md#volume-automation) uses local linear keys on
  the shared preview clock and per-sample gain at export. Multiple speakers
  can drive one sidechain. The browser does not emulate mastering or ducking.
- [Interleaved browser video and graphics](rendering.md#interleaved-graphics-and-video)
  support up to eight graphics planes on the built-in stage.
- [Linear and radial shape fills and nine blend modes](schema.md#shape-paint-and-compositing)
  have comparisons across Chromium, CPU and Metal. Animated gradient stops
  and browser blends against FFmpeg footage remain open.
- [Seeded native scramble](native-text-motion.md#seeded-scramble) uses the
  same text fragments and timing as browser preview. [Cascade, tracking and highlight sweep](native-text-motion.md)
  share the evaluator and use retained text on native backends.
- [Geometric Metal reveals](native-effects.md) include wipes, irises, bars,
  grids and tiles. Combined masks and blur still have backend limits.
- [Clip gain, mute, pan and envelopes](editor-clip-audio.md) are reversible
  editor decisions. [Stereo meters](editor-meters.md) need a local HTTP
  preview. Independent overlapping audio buses remain open.
- [GPU blur](native-effects.md) supports static layer effects and animated
  transition radii within fixed scratch limits. Changing video samples and
  frame-window seeks have direct CPU and Metal comparisons.
- [Whole-scene editing](editor-clipboard.md#whole-scenes) supports contiguous
  copy, cut and paste, with guarded multi-scene duplicate, move and removal
  in the [edit API](agent-edits.md).
- [Hardware reverse playback](../native/apple/README.md#reverse-windows)
  keeps frame selection on the source clock and subject focus on the
  program clock. The shared input path remains forward-only.
- [Video track transitions](rendering.md#native-video-track-transitions) preserve clip-local clocks and explicit audio timing in overlapping native video layers.
- [Caption safe areas](native-caption-scale.md) now resolve in the shared
  evaluator. With an explicit height, the default 86% width and bottom placement match across
  browser, CPU and Metal PNG outputs. [Variable line counts, silent gaps and unscaled word highlights](native-caption-scale.md#changing-cue-heights-and-gaps) can omit height within the documented bounds. [Manual line breaks](native-fonts.md)
  work for text, type-on and caption layers. See [native limits and caption wrapping](native-fonts.md#explicit-line-breaks) for truncation behavior.
- [Independent audio clips](editor-audio-clips.md) can overlap across picture
  edits. The editor supports audition, pan, fades, gain, mute and trim.
  CLI and MCP operations use guarded revisions. A mixer with independent
  buses and routed effects remains open.
- [Circle layers](native-shapes.md) support gradients and inside strokes in
  Chromium and retained native surfaces. [Natural-size media](rendering.md#natural-size-media)
  centers images and video without stretching. Native video requires software
  decoding for this fit. Both inset padding bands preserve graphics underneath.
- [Paragraph direction](native-fonts.md#paragraph-direction) applies to titles
  and captions. Mixed Hebrew and Latin run order was checked with an explicitly
  declared local Arial face on macOS. Color emoji and general multilingual
  fidelity remain partial.
- [Group gestures](editor-motion-groups.md) support uniform scaling and rotation
  on a non-square stage, including angle snapping and one-step undo and redo.

### Preview color and text paint

- [Gradient text and captions](native-text-motion.md#gradient-text-and-captions)
  use layer-space linear and radial fills with independent active-word color.
  Animated stops and arbitrary paint servers remain open.
- [Canvas alignment](editor-canvas.md#canvas-alignment) uses transformed
  group bounds and retains relative positions across all six controls.
- [WebM and MP4 editing copies](preview.md#editing-proxies) support adaptive
  ladders and an explicit interpretation for untagged SDR sources. Automatic
  interpretation, HDR conversion and calibrated wide-gamut output remain open.


### Local faces and batch personalization

- [Explicit local font assets](native-fonts.md) support 100 through 900 in increments of 100. A native export with a weight-900 face exercised both titles and captions. Mismatched metadata fails with the original layer path.
- [React batches](react.md#performance) can prepare distinct JSON component props for each input row. A decoded four-color fixture verifies that two reused browser sessions retain the correct colors. Static SSR remains the rendering path.
