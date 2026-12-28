# Check an edit before delivery

Use the built workspace CLI. These checks are local. Keep extracted PNGs private
because they may contain faces, documents or other sensitive material.

Use [change-aware review](agent-edits.md#review-a-proposed-edit) to inspect
a proposed recording edit directly, before writing a sibling revision.

## Inspect the composition

```sh
node bin/kavio.js audit cut/composition.json --inset 24 --json
node bin/kavio.js audit cut/composition.json --frames 9,10,29,30 --json
node bin/kavio.js audit project.json --export story --inset 16 --json
```

Audit the composition compiled from the revision you intend to export. The
initial composition snapshot does not follow subsequent revisions. Use
`kavio captions cut/v2.json --out cut/composition-v2.json` to refresh it.

By default the audit measures the base composition. Pass `--export story`
or call `auditComposition(document, { preset: "story", inset: 16 })`
to apply the named preset's dimensions and layer overrides before sampling.
The selected view reports `preset`, `width` and `height`. The source stays
unchanged. For a PNG export, the audit uses its selected poster frame
(default zero) and rejects a different frame list. It reports an internal
video gap only if the poster lands in it. Asset and schema preflight still
cover the document. Check every delivery preset separately.

A successful command has `ok: true`. Check `passed` separately. An error finding
sets it to false. Review findings require judgment even when passed is true.
Each issue contains a code, severity, element, recovery hint and half-open
output frame range. A finding on frame 10 has startFrame 10 and endFrame 11.
Fix the project, compile again and repeat the same sample list.

| Finding | Evidence and scope |
|---|---|
| MEDIA_MISSING / REMOTE_ASSET | Local file absent, empty, or unavailable for offline checks. Relative paths resolve beside the JSON. Remote assets are never downloaded. |
| FONT_MISSING | Unregistered family, absent font file or unavailable primary family in the audit browser. |
| TEXT_OVERFLOW | Visible Chromium overlay content exceeds the layer's client width or height by more than one pixel. |
| OUTSIDE_CANVAS / SAFE_ZONE | Text range extends past the frame or the requested uniform pixel inset. Check intended animation. |
| TEXT_COLLISION | Two text or caption layers have overlapping Chromium text rectangles. Review `element` and `otherElement` on this frame. Intentional stacking may be valid. |
| COLLISION_LIMIT | The frame exceeded the geometry or finding budget. Check a decoded picture before accepting it. |
| VIDEO_GAP | Internal gap in the union of video layer spans. Graphics-only interludes may be intentional. |

Collision review checks the first 32 eligible layers, up to 16 range
rectangles per layer and 16 reported pairs per frame. Both intersection
dimensions must exceed half a CSS pixel after clipping to the layer box
and canvas. Transparent layers at or below 1% opacity are excluded.
The check measures layout rectangles, not actual glyph contours, occlusion,
or native output. Both collision codes are review findings.

The default sample set includes the first and last frame, plus starts, midpoints
and last frames of text, captions and inline cues. Large sets are downsampled to
120 frames. Explicit lists accept 1–120 in-range integer indices. Inspect
`sampledFrames` to see actual coverage. A failed asset preflight skips layout.
This measures the browser overlay. Check final pixels separately for native
output, masks, motion between samples, font substitutions and subjective quality.

## Inspect the exported recording

```sh
node bin/kavio.js audit-media cut/v2.mp4 --expected-sha256 "$DIGEST" --json
node bin/kavio.js storyboard cut/v2.mp4 --project cut/v2.json --revision "$REVISION" \
  --expected-sha256 "$DIGEST" --out cut/joins --json
node bin/kavio.js storyboard cut/v2.mp4 --frames 0,14,15 --max-edge 960 --out cut/detail --json
```

Keep the `revision` and `sha256` returned by `edit-render` together. Set
`REVISION` and `DIGEST` above from that result. The renderer hashes its
completed MP4 before publishing the file. The project revision checks the
edit decisions used to select joins. The digest checks the exported bytes.
Without an expected digest, inspection accepts the local file as supplied.

A verified check streams the file to private temporary storage, compares its
digest and decodes that same snapshot. Allow scratch space for one copy per
concurrent check. The snapshot is removed when the check returns or throws.
A changed export returns `EXPORT_MISMATCH` before publishing a storyboard.
Retrieve the original export or render a fresh sibling and keep its new result.
A successful verified audit or storyboard includes the MP4 `sha256`. Each
sample's own `sha256` identifies the individual PNG.

Audio inspection requires FFmpeg and ffprobe on PATH, video and audio
streams, known stream durations and decoded audio timestamps. It checks the
first audio stream against the first video stream. The audit streams decoded
samples for peak measurement and separately reads decoded block timestamps
and sample counts with ffprobe. Allow for both passes on long recordings.

| Finding | How to interpret it |
| --- | --- |
| `AV_DRIFT` | Stream starts or ends differ by more than one average video frame. |
| `AUDIO_GAP` | Audio resumes later than the sample clock predicts. Restore missing sound or insert explicit silence. |
| `AUDIO_OVERLAP` | Audio timestamps fall behind the sample clock. Rebuild the soundtrack on a continuous timeline. |
| `AUDIO_CLIPPING` | Decoded magnitudes reach full scale. Listen from the first affected frame through the last before changing gain. |

The audio clock starts at the first decoded block and advances by sample
count. An offset larger than one average video frame triggers an error and
resets the clock. Each direction reports its largest excursion, signed
`deltaSeconds` and total `occurrences`. This bounds the response even for
long files. Continuous silence advances normally. Clipping ranges use
presentation timestamps so dropped packets do not shift the listening cue.
Frame numbers use the average video rate and are approximate for VFR.
These checks cannot establish spoken-word sync or audible distortion.

Storyboard selection uses decoded presentation order, including for variable
frame rates. Project mode chooses endpoints, pairs around joins and scene
midpoints, up to 24 samples. Long sequences use a subset of joins. Supply
1–48 explicit zero-based frames to check a particular range. The folder must
be new. Each PNG has a manifest entry with frame number, filename, dimensions
and SHA-256 digest. The backend identifies the decoder. Samples preserve
orientation and aspect ratio with a default maximum edge of 640 pixels
(32–2048 allowed). The tool removes incomplete output on decode failure.
Keep the manifest with the recording and verify the revision separately.

## SDK and agents

The Node entry point `@kitsra/kavio-render/editor` exports `auditComposition`,
`auditMedia`, `storyboardFrames` and `createStoryboard`. See the
[typed API](../packages/render/editor/index.d.mts) and
[MCP configuration](mcp.md#recording-projects). Use the same input project
and baseRevision as for render_edit.

- `audit_edit` checks the compiled project with optional frames and inset.
- `audit_edit_export` checks the named sibling MP4.
- `storyboard_edit` takes the sibling MP4 filename, a fresh sibling folder
  name and optional frames. It returns manifest entries and local references.
  Frame numbers start at zero. For a 60-frame export request `[0, 59]`.
  If a requested frame is missing, `FRAME_UNAVAILABLE` identifies the index.
  Check the frame count and export digest before retrying. An in-range
  missing frame needs investigation. The partial board is removed on error.

Pass the `sha256` returned by `render_edit` as `expectedSha256` to both
post-export tools. The SDK accepts the same option in `auditMedia(path,
{ expectedSha256 })` and `createStoryboard(path, folder, frames,
{ expectedSha256 })`. Keep the original result in the trusted host. A digest
provided by the same party as an unrelated MP4 cannot establish its origin.
The [Python client](../packages/python/README.md#review-a-render) takes
the render response directly.

## Regression tests

```sh
KAVIO_EDITOR_E2E=1 node --test packages/cli/test/audit.test.mjs packages/cli/test/storyboard.test.mjs packages/mcp/test/edit-tools.test.mjs
node benchmarks/agent-editing/run.mjs
```
