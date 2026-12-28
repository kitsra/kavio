# Recording interchange

## OpenTimelineIO straight cuts

The editor SDK translates v1 and v2 recording projects to an OpenTimelineIO
JSON timeline. It imports one untrimmed video track and up to 32 tagged
independent audio tracks into a new v2 project. All timing uses integer frames at one rate and half-open ranges.
The implementation follows the [OTIO serialized field reference](https://opentimelineio.readthedocs.io/en/v0.18.0/tutorials/otio-serialized-schema-only-fields.html).
Independent reader and NLE round trips remain release gates.

```js
import { exportOtio, importOtio } from "@kitsra/kavio-render/editor";

const recordings = [
  { url: "media/take.mp4", source: "local/take.mp4", duration: 12, audio: true }
];
const exported = exportOtio(project, recordings.map(r => r.url));
const json = JSON.stringify(exported.timeline);
const imported = importOtio(JSON.parse(json), {
  recordings, width: 1920, height: 1080, fps: 24
});
console.log(exported.losses, imported.losses);
```

Supply one distinct URL per recording in source order. The caller chooses
the URLs and should review scene names before sharing. The importer resolves
URLs by exact match against the trusted catalog only. It never fetches a URL
or treats a timeline string as a local path. Use actual probed durations and
audio flags. Inspect the new project and request review of any losses before
exporting media. Retain the source project for undo and full-fidelity edits.

- Export writes Timeline.1, Stack.1, Track.1, Clip.2 and ExternalReference.1.
  It preserves scene names, order, local in-points and frame counts. It reports
  rounding, transcript, caption, motion, brand, framing, marker and waveform
  loss when present. Picture audio stays embedded. Each independent audio
  clip gets a track with an optional leading Gap.1 for its program offset.
  [Mix metadata](otio.md#review-audio-before-sharing) carries clip gain,
  mute, pan, automation and independent track controls between Kavio projects.
- Import uses catalog audio and caller-supplied dimensions. Metadata, alternate
  references, colors, image bounds, markers, global timecode and duplicate
  names can produce loss entries. Video gaps, transitions, extra video tracks,
  untagged audio tracks, effects, disabled clips, nonzero media origins,
  mismatched rates, invalid bounds and unmapped media fail the import. Rebuild any derived caches after relinking.
- Run `node --test packages/cli/test/editor-otio.test.mjs` to exercise all
  twenty benchmark cuts, v1 rounding, path privacy, stale mix tags and unsupported input.
  The [packed consumer check](../scripts/verify-otio-mix.mjs) renders both
  sides with private caches and compares every decoded stereo sample. Seven
  windows check automation, channel isolation, silence and an independent insert.

## Captions

Use `kavio subtitles` or the render package's `importSubtitles` and
`exportSubtitles` for plain SRT, WebVTT and ASS cues. Supply the same FPS on
both sides. Check the returned warnings for lost word timing, discarded ASS
styles or rounded ASS timestamps. Keep the original transcript to retain word
highlights. Unsupported styling and cue settings can reject an import.

### Independent subtitle check

From a built workspace run
`node --test benchmarks/agent-editing/subtitle-interchange.test.mjs`.
The test exports four cues per format and rate. FFprobe reads each packet
start and duration independently. FFmpeg then converts the file to another
subtitle format before Kavio reads it back. Text, line breaks and both
frame boundaries must survive. The fixtures include adjacent cues, a single
frame, Unicode and timestamps across the minute and hour boundaries.

On 28 December 2026 all nine combinations of SRT, WebVTT and ASS at 24,
30 and 60 fps passed on macOS and Linux ARM64. ASS export reported its
centisecond rounding. These results cover plain text. They provide no
evidence for styled cues, fractional frame rates or an NLE import.
