# Turn a recording project into a portrait cut

Use a [recording project](local-editor.md) and authorized local media. The
result is a new sibling project. It keeps the original scene IDs, words,
timing, audio and motion, with a portrait canvas and one framing track per
recording. Repeated uses of the same recording share its framing. Use the [review page framing controls](editor-framing-controls.md) to add focus keys or hard cuts manually.

## First portrait export

Inspect the input and set REVISION to its revision token. For a single
person on macOS with the Swift toolchain and Apple Vision available, run

```sh
kavio edit-inspect cut/edit.json --json
kavio edit-analyze cut/edit.json --out cut/shots.json --json
kavio edit-reframe cut/edit.json --revision "$REVISION" --vision \
  --analysis cut/shots.json --out cut/portrait.json --json
kavio edit-review cut/portrait.json --out cut/portrait.html
kavio edit-render cut/portrait.json --out portrait.mp4 --json
```

Open the review page. Scrub across scene changes and check the exported MP4,
especially the first and last frame of each speaker change. Check captions,
lower thirds and titles against the narrower canvas. A project with no samples
or manual intervals uses wide framing for the whole clip. The default canvas
is 720 × 1280. Set even portrait dimensions in the configuration file.

Vision samples local, orientation-corrected frames four times per second. It
provides face rectangles without identifying the person. The detector stores
rectangles and timestamps in the private .kavio-analysis cache by media hash,
detector version and OS release. Use only with permission. Delete cached
results and sensitive configuration files when retention ends.

## Two speakers, manual corrections and portable input

For an interview with isolated microphones, create a [speaker report](recording-analysis.md)
with `edit-analyze --channels host,guest`. For mixed audio use authorized
speaker turns from RTTM or an application adapter. Keep the report bound to
the input revision. A stale report or a changed media digest fails the operation.

Save the following as framing.json for a recording at least eight seconds long.

```json
{
  "width": 720,
  "height": 1280,
  "sources": [{
    "zones": [
      { "speaker": "host", "left": 0, "right": 0.45 },
      { "speaker": "guest", "left": 0.55, "right": 1 }
    ],
    "overrides": [
      { "start": 2, "end": 4, "wide": true },
      { "start": 6, "end": 8, "x": 0.73, "y": 0.5 }
    ]
  }]
}
```

```sh
kavio edit-reframe cut/edit.json --revision "$REVISION" --vision \
  --analysis cut/mics.json --config framing.json --out cut/interview.json --json
```

Use one source entry per recording in source order. Times are local seconds.
An override takes priority and uses a half-open interval. A point selects the
desired center in normalized source coordinates. Framing clamps at image edges.
Use sorted non-overlapping intervals. Zones assign labels by horizontal face
center. They assume stable seating. For moving speakers supply labeled samples
or correct the interval manually.

On Linux or with an existing face tracker, omit --vision. Add a samples array
to each source entry, for example

```json
[
  { "time": 0, "faces": [
    { "x": 0.12, "y": 0.18, "width": 0.16, "height": 0.34, "speaker": "host" }
  ] },
  { "time": 0.25, "faces": [] }
]
```

Coordinates refer to the displayed frame, normalized from the top left.
Each sample replaces the previous observations. A face label takes precedence
over zones. Samples expire after half a second and reset on reported shot cuts.
When one speaker is active the planner requires exactly one matching face.
Without an active speaker, one visible face is sufficient. Overlap, ambiguity,
a missing speaker or a face too large for the crop produce wide framing.
The planner smooths tracked positions within a shot, constrains the crop to
keep the measured box visible and switches directly at cuts and label changes.
It cannot infer lip sync, recognize a person or detect a seat swap.

## Agent integration

The SDK entry point is `reframeEdit(project, paths, options)` from
`@kitsra/kavio-render/editor`. Provide baseRevision, ordered absolute media paths,
optional analysis and the configuration fields. For Vision also supply
`vision: true` and a private cache directory. Inspect summary.decisions for
source-local frame numbers, reasons and wide fallback. The project stores
framing keys without speaker names or original face rectangles.

Use MCP `reframe_edit` with project, baseRevision, config, optional analysis
and a fresh filename. Config and analysis are sibling JSON filenames. MCP
accepts manual choices and precomputed samples. It never launches Swift.
Pass the new project and its revision to audit_edit and render_edit.
Keep the original project for undo. To change framing, rerun against that
original with corrected inputs and save a new sibling.

[Integration tests](../packages/cli/test/editor-reframe.test.mjs) decode real
output pixels, verify wide and cropped browser playback, compare trimmed and
repeated footage, and exercise an empty Vision result. The positive tracking
fixtures use supplied rectangles. Evaluate detection recall, speaker choice
and caption visibility separately on permissioned footage before promotion.

## Score a reviewed recording

On macOS, use a short permissioned evaluation clip and independent labels.
Keep the media and annotations in private storage. Compute the SHA-256 of
the exact clip with `shasum -a 256`. Label the upright image at every quarter
second from zero to just before the end. Use normalized top-left coordinates
and include empty samples. For example, a half-second reference has two rows.

```json
{
  "version": 1,
  "sha256": "<64 lowercase hex characters>",
  "samples": [
    {"time": 0, "faces": []},
    {"time": 0.25, "faces": [{"x": 0.25, "y": 0.1, "width": 0.2, "height": 0.3}]}
  ]
}
```

```sh
node benchmarks/agent-editing/score-faces.mjs "$CLIP" "$REFERENCE"
KAVIO_VISION_E2E=1 node --test benchmarks/agent-editing/score-faces.test.mjs
```

The [scorer](../benchmarks/agent-editing/score-faces.mjs) checks the source
digest before and after running the same Swift detector as the editor.
It rejects missing timestamps and emits aggregate counts only. Each sample
uses the largest possible set of one-to-one matches with intersection over
union at least 0.5. Duplicates count as extra detections. Precision divides
matches by detections and recall divides matches by labeled faces. A zero
denominator produces `null`. Sum the counts before computing pooled rates.
Report empty frames with detections separately. Review identity assignment,
cuts and caption visibility on the rendered portrait export with a human.
