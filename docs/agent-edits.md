# Inspect and revise a recording project

Use the built workspace CLI with a v1 or v2 [local edit project](local-editor.md).
The edit file holds the timeline and transcript. A rendered MP4 or generated
composition cannot serve as the input to these commands.

## Start from a recording in the SDK

```js
import { ingestEdit, inspectEdit } from "@kitsra/kavio-render/editor";
import { mkdir, writeFile } from "node:fs/promises";

const project = await ingestEdit(["take.mp4"], {
  projectDir: "cut", fps: 30,
  transcripts: [[{ word: "Hello", start: 0.1, end: 0.5 }]]
});
await mkdir("cut");
await writeFile("cut/edit.json", JSON.stringify(project), { flag: "wx", mode: 0o600 });
console.log(inspectEdit(project));
```

The SDK returns an in-memory project with media paths relative to projectDir.
Choose exactly one speech mode. Supply a timed-word array or
[bound transcript](recording-analysis.md#reuse-a-transcript) per source, choose
`noSpeech: true`, or supply a trusted async `transcribe(path, audioOffset)`
callback returning video-clock words. Only the callback may start a model.
The CLI uses the same ingest logic and also writes a composition and review
page. [MCP ingest](mcp.md#recording-projects) supports the two offline modes.

## Try a revision

This example takes a recording longer than two seconds and removes the first
second of its first scene. Start with a new directory and fresh output names.
The initial edit and export require the [editor prerequisites](local-editor.md).
Inspection and structural preview work offline without reading the media.

```sh
node bin/kavio.js edit recording.mp4 --no-speech --out cut
node bin/kavio.js edit-inspect cut/edit.json --json > cut/summary.json
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const { revision, scenes: [first] } = JSON.parse(readFileSync("cut/summary.json", "utf8"));
const request = {
  baseRevision: revision,
  operations: [{ op: "trim_scene", id: first.id, start: first.start + 1, end: first.end }]
};
writeFileSync("cut/request.json", JSON.stringify(request), { flag: "wx" });
JS
node bin/kavio.js edit-apply cut/edit.json --ops cut/request.json --dry-run --json
```

Check the proposed diff, frames and scene order. Compare each entry in
`diff.trimmed` against the request. For example, removing the first second
of a scene spanning 4–10 seconds should change `[4, 10]` to `[5, 10]`.
The second number is the exclusive source timestamp. The new duration is
five seconds. If correct, apply the same request to the same input. The returned revision must match the dry run.

```sh
node bin/kavio.js edit-apply cut/edit.json --ops cut/request.json --out cut/v2.json --json > cut/applied.json
revision=$(node -p "require('./cut/applied.json').revision")
node bin/kavio.js edit-review cut/v2.json --out cut/review-v2.html
node bin/kavio.js edit-render cut/v2.json --revision "$revision" --out cut/v2.mp4 --json
```

The optional `--revision` pins the parsed project snapshot. A mismatch returns
`STALE_REVISION` before media access or cache creation. The result includes
the rendered revision even without the flag. Use `edit-identity` to check
source bytes separately. Add `--private-cache` to use temporary storage beside
the export instead of reusing the project's scene cache.

Open the review page locally. Check joins and caption timing in the exported
MP4. Use v2.json as the next input, or return to edit.json to undo the batch.
Review pages and project files can contain material removed from the export.

## Pin the recordings

A revision covers the project JSON. A file at an unchanged path can
still be replaced. Before approving the inputs, capture the identity
report for the project you inspected. Check its revision against the plan
input. Carry the approved `sourceDigest` across edits that preserve the
source list. Use the revision of the saved edit for export.

```sh
node bin/kavio.js edit-identity cut/edit.json --json > cut/identity.json
digest=$(node -p "require('./cut/identity.json').sourceDigest")
node bin/kavio.js edit-render cut/v2.json --revision "$revision" \
  --source-digest "$digest" --out cut/approved.mp4 --json
```

The digest is SHA-256 of UTF-8 compact JSON containing the array
`["kavio-sources-v1", ...sourceHashes]`. Each entry after the first is a
lowercase SHA-256 hex string in project source order. Repeated recordings
count each time. The list includes unused sources and recordings used only
by independent audio. Paths, captions and scene order do not affect it.
The SDK accepts this value as the final optional `renderEdit` argument
after `sceneRenderer`. Both identity and render reports include `sourceDigest`.

A pinned export copies each distinct path into a private directory beside
the MP4, verifies the copies and renders from those bytes. Budget scratch
space for a full copy of the inputs on filesystems without copy-on-write.
The directory is removed on success and handled errors. A forced process
exit can leave private scratch files. Use a trusted workspace. Verified
scenes use a separate cache namespace and remain reusable on later pinned
exports. An unpinned export reports hashes observed at render start and
reads the live paths.

On `SOURCE_MISMATCH`, check for missing approvals, replacements or a
different source order. Do not silently substitute the latest digest.
A change after the private copies have been verified cannot redirect the
render. Check the returned MP4 `sha256` separately during export review.

## Request contract

Send exactly `baseRevision` and an ordered array of 1–100 `operations`.
Use the following fields alongside `op`. Extra fields are rejected.

| op | Required fields | Meaning |
|---|---|---|
| insert_source | sourceIndex, inFrame, durationFrames, atFrame | Insert a range from one recording and ripple later material. Appending at the sequence length is valid. |
| overwrite_source | sourceIndex, inFrame, durationFrames, atFrame | Replace the same length of video and audio, even across several cuts. |
| extract_range | atFrame, durationFrames | Remove an output interval and close the gap. |
| ripple_in, ripple_out | id, deltaFrames | Shift the chosen source edge by a signed whole number of frames. |
| roll_edit | id, deltaFrames | Move the outgoing cut and following in point together. |
| slip_scene | id, deltaFrames | Shift both source edges while preserving sequence position. |
| slide_scene | id, deltaFrames | Move the selected scene by adjusting its two neighbors. |
| split_scene | id, frame | Split strictly inside the scene at a scene-local frame. |
| duplicate_scene | id, optional count and toIndex | Copy 1 to 100 consecutive scenes after the originals by default. Insert at a zero-based boundary from 0 through the current scene count to place the copy elsewhere. Each copy receives a fresh deterministic ID. |
| join_scene | id | Join a contiguous, matching, unanimated next scene from the same recording. |
| set_scene_audio | id, controls | [Patch one picture clip](#sound-on-a-picture-clip). Omitted fields stay unchanged. A null value clears one field. |
| set_audio_clips | clips | Replace all [independent audio clips](editor-audio-clips.md) with up to 32 entries. An empty array clears them. Validate the final picture duration after edits. |
| trim_scene | id, start, end | Shorten the current range, retaining at least one rounded output frame. Times are cumulative source seconds across recordings, independent of output order. |
| set_scene_range | id, start, end | Replace both edges in cumulative source seconds. The new range can extend past the old cut within the same recording. Newly exposed intervals cannot contain previously removed speech. |
| move_scene | id, toIndex, optional count | Move 1 to 100 consecutive scenes with their IDs intact. The first moved scene finishes at the zero-based destination index. |
| remove_scene | id, optional count | Remove 1 to 100 consecutive scenes beginning at the named occurrence. At least one scene must remain. |
| remove_words | indexes | Cut every recording-local frame touched by the selected zero-based word intervals from every occurrence. Keep transcript indices and reject an empty result. |
| correct_word | index, word | Replace text at a zero-based source transcript index. Timing is unchanged. Repeated uses of the same word share the correction. |
| set_brand | brand | Apply a [reusable visual style](#brand-and-lower-thirds) or pass null to clear it. |
| add_lower_third | id, frame, durationFrames, text | Add an editable animated nameplate starting at a scene-local frame. |
| set_captions | enabled | Boolean caption visibility for the whole project. This does not transcribe media. |

Frame indexes start at zero. The source in point is local to the selected recording. The destination atFrame is measured in the assembled sequence after prior operations. An interval includes its start and excludes its end. Range edits reject partial cuts through animated scenes, reintroduction of removed speech, source overrun, output overrun and empty results. A failed operation leaves the original revision intact.

Inspection reports the revision, frame rate, total output frames, caption
setting, word count and scenes. Each scene includes its source index, source
bounds and output start and duration in frames. Inspection omits transcript text and media paths.
With permission to read the original transcript, use
`kavio edit-transcript cut/edit.json --revision TOKEN --offset 0 --limit 50 --json`.
Replace TOKEN with the inspection revision. Follow nextOffset until null.
Each page contains up to 100 source words and can include removed material.

Both apply modes validate the candidate project and compiled composition.
The result includes the new inspection summary and a diff of removed IDs,
trimmed bounds, corrected indices, relative reordering and caption changes.
A dry run performs no media decoding, visual checks or file writes.
Save to a new sibling JSON file to preserve relative media and cache paths.

## Sound on a picture clip

Use `edit-inspect` or MCP `inspect_edit` to locate the scene containing a
reported output frame. Subtract its `startFrame` to find the frame within
that occurrence of the recording. The example reduces gain and fades in
over the first 12 frames. It leaves the existing pan and mute untouched.

```json
{
  "baseRevision": "<revision>",
  "operations": [{
    "op": "set_scene_audio",
    "id": "s1",
    "controls": {
      "audioGain": 0.7,
      "audioEnvelope": [{"frame": 0, "value": 0}, {"frame": 12, "value": 1}]
    }
  }]
}
```

| Control | Effect | Default after reset |
| --- | --- | --- |
| `audioGain` | Linear gain from 0 to 1 | 1 |
| `audioPan` | Stereo position from −1 (left) to 1 (right) | 0 |
| `audioMuted` | Boolean mute overrides gain and retains the other settings | false |
| `audioEnvelope` | Replace the whole curve of linear gain multipliers from 0 to 1 | Constant 1 |

Specify at least one control. Use `{"audioEnvelope":null}` to clear just
the curve. Inspection includes authored controls, including zero and false.
Curve frames must increase strictly from within the range 0 through
`durationFrames`, inclusive. The last boundary can complete a fade.
Keep 1–64 keys per curve and up to 512 across all picture clips.

A trim, split, range cut or word removal evaluates the curve at the cut and
rebases retained keys to the new local clock. A slip keeps the local curve.
Extending an edge holds the nearest retained level. To recover discarded
keys exactly, undo or restore the earlier revision. Joining requires matching
static controls and continuous boundary levels. A join that exceeds 64 keys
fails without changing the cut.

Check `diff.sceneAudioChanged` for retained IDs with changed controls and
`estimatedInvalidatedScenes` for expected cache work. Other occurrences and
independent audio lanes keep their own controls. An independent lane can
still carry speech beneath a muted picture. Review the rendered result with
[the export audit](quality-audit.md#inspect-the-exported-recording) and listen
before sharing it.

## Brand and lower thirds

Save the following operations in the usual request with the current
baseRevision. Use a scene ID from inspection and a duration that fits the
scene. Reuse the same brand object on related clips.

```json
{
  "baseRevision": "<revision>",
  "operations": [
    {
      "op": "set_brand",
      "brand": {
        "fontFamily": "sans-serif",
        "captionScale": 1.15,
        "captionColor": "#ffffff",
        "highlightColor": "#ffda55",
        "lowerColor": "#a1f2cf",
        "lowerBackground": "#102327"
      }
    },
    { "op": "add_lower_third", "id": "scene-001", "frame": 0, "durationFrames": 60, "text": "María Nguyen" }
  ]
}
```

All six style fields are required. Use one installed font family, a scale
between 0.75 and 2, and six-digit hex colors. Fonts are not bundled. Verify
rights and availability on the machine that exports the clip. The project
style controls caption text and highlights, lower-third background and font.
New nameplates copy the current lowerColor into their editable motion layer.
Changing or clearing the style preserves individual layer colors. Lower thirds
are standard motion layers that can be adjusted on the offline timeline.

The review page and compiler use the same width estimate to group words into
cues. The estimate considers font scale and canvas width. Individual words,
including names and numbers, stay intact with their original frame timing.
Long tokens and unusual fonts still need a [layout audit](quality-audit.md)
and visual inspection. Check the first and last frame of each title and
the longest active caption. Review the brandChanged and motionChanged fields
in the plan before saving a revision.

## Conflicts and recovery

With `--json`, failures return a nonzero exit and `errors[0].code`.

- `STALE_REVISION` — Inspect the desired input again and replan against it.
  The token hashes the parsed project including key order. It excludes media
  bytes and does not track a global latest file or lock other writers.
- `INVALID_EDIT` — Fix the request. An operation failure identifies its
  zero-based position. No earlier operation in the batch is saved.
- `EDIT_FAILED` — Check input JSON, project validation, output location and
  permissions. Existing files are never replaced.

The same input and request yield the same candidate. A second save to the
same name fails. Keep immutable snapshots and coordinate the current revision
in the caller. The estimatedInvalidatedScenes array identifies trims and
caption edits that may require fresh scene renders, including repeated uses of
a corrected word. It assumes the same media, renderer and encoding settings.
It does not check the disk cache. Moving a scene changes the final join.

## Recording and word identity

Run `kavio edit-identity edit.json --json` or call `editIdentity(project, paths)`
with trusted local media paths in source order. The optional report streams
each distinct path to compute SHA-256. It includes the project revision,
asset hashes and word IDs without file names or transcript text. Treat these
identifiers as private since they can link recordings across projects.

Version 1 uses one source. Version 2 uses an ordered source list with
cumulative offsets and a sourceIndex per scene. A lossless upgrade puts the
original source at offset zero, assigns scene sourceIndex zero and preserves
word order, motion, scene IDs and source times. The report version is
independent of these file versions. Neither input is rewritten.

Word IDs combine media digest, occurrence among identical recordings, local
start and end rounded to microseconds and ordinal among coincident words.
Text corrections, removed ranges and scene order preserve IDs. Retiming,
retranscription or reordering identical sources may require reconciliation.
A word spanning recordings fails identity mapping. Resolve IDs to indices
using a fresh report and check its revision before applying operations.
Recompute asset hashes before delivery if sources can change independently.
History protects project JSON only. Media must remain stable during hashing
and rendering.

## Shared project history

Use this opt-in workflow when several agents revise one local project. Keep the
original file unchanged. It anchors generation 0. Ordinary `edit-apply` saves
independent snapshots and does not advance this history.

```sh
kavio edit-history edit.json --json
# Copy head.generation and head.revision into commit.json.
kavio edit-commit edit.json --ops commit.json --json
# For a first commit that returned committed.generation 1
kavio edit-checkout edit.json --generation 1 --out cut-1.json --json
```

For example, replace the revision placeholder and choose existing words.

```json
{
  "generation": 0,
  "baseRevision": "<head.revision>",
  "requestId": "cut-take-1",
  "operations": [{"op":"remove_words","indexes":[2,3]}]
}
```

Word removal uses the recording's own frame grid. At 30 fps a word from
0.25 to 0.75 seconds touches frames 7 through 22. The cut keeps frames
0–6 and resumes at frame 23. This can take less than one extra frame at
each edge, including part of another word if the two share a frame.
Preview and listen to both neighbors before accepting the cut. Review
independent audio tracks separately. The operation edits the picture and
its source audio, leaving explicit program audio clips in place. Undo by
restoring the earlier generation. A trim or paste cannot restore a deleted
source frame just by choosing an in-between timestamp.

#### Review a word cut

Inspection, planning and application include an optional `wordCutReview`
for the resulting project. Check it again after changing the mix or adding
a track. A later operation in the same batch can remove or mute a replay.

- `sharedWordCount` counts other transcript words that share any frame
  with removed speech. `sharedWordIndexes` gives the first 32 zero-based
  transcript indexes. Check the neighboring words in context.
- `replayCount` counts unmuted placements that can play a removed frame.
  `replays` gives up to 32 examples, independent clips first. Each reports
  the first overlapping program interval as `[startFrame,endFrame)`, the
  recording's `sourceIndex`, and the zero-based `index` in `audioClips`
  for lane `audioClip` or `scenes` for lane `scene`. Listen there and
  adjust the track or its source range before approving.

These are timing warnings. An exact match on a recording path also catches
that file registered twice. Different paths to identical audio, speech
outside labeled times, fades and local gain changes still require listening.
The browser shows a reminder beside the removal controls. No warning grants
clearance to share a recording.

Plan on the checked-out head using only baseRevision and operations with
`edit-apply --dry-run`. Submit the full commit to the original anchor.
Review or render the checkout. To branch, use the checkout as a new anchor.
The SDK equivalents are `editHistory`, `commitEdit` and `checkoutEdit`.
History pages are newest first with an exclusive `--before` and `--limit` up to 100.

- Retry an uncertain write with the exact request. Compare `committed` with
  `head` because other writers may have advanced since the original success.
  Changing the payload under the same ID yields `REQUEST_CONFLICT`.
- On `STALE_REVISION`, fetch the head, check it out and replan with a fresh ID.
  Two writers targeting the same generation cannot both advance it.
- To undo, replace operations with `"restoreGeneration": 0` and use the latest
  generation, revision and a new ID. Redo by restoring generation 1 in another
  commit. Each restore advances the generation even if the content repeats.
- On `HISTORY_LIMIT`, read the head and check it out to a new sibling.
  Inspect the branch and plan again from generation zero. A restore to a
  previous generation also needs storage. To branch from an older cut,
  check out that specific generation instead.
- On `HISTORY_INVALID`, stop writing and recover from a trusted backup.

Use a private local directory supporting atomic directory renames. Each commit
stores a full project under a hidden `.kavio-history-*` directory. Back up
that directory, the original filename and the media together. Snapshots can
contain deleted speech. History scans metadata linearly and has no automatic
eviction. Interrupted staging directories are ignored. Publication is atomic
for concurrent readers and writers, with no guarantee against power loss.

### Storage limits

The SDK accepts `maxHistoryBytes` and `maxGenerations` in the limits
argument of `commitEdit` and `editHistory`. Both are optional nonnegative
safe integers. Zero closes the journal to new commits. The CLI and SDK
have no aggregate cap by default. [MCP limits](mcp.md#recording-projects)
apply to each original project separately.

With limits configured, `editHistory` reports `storage.bytes`,
`storage.generations` and the configured limits. Bytes include the UTF-8
project and receipt files in every published generation, including restores.
The original file, media, working copies, pending writes and filesystem
overhead are outside this count. Concurrent writers compete for the same
next generation. Only one can publish it. Exact retries return their
original receipt even after the host lowers its limits. Use filesystem
quotas to limit total disk use across projects, caches and temporary files.

## Node SDK

The typed Node entry point ships with the render package. Supply absolute
media paths in source order when compiling for a different working directory.

```ts
import {
  inspectEdit, planEdits, validateProject, type EditRequest
} from "@kitsra/kavio-render/editor";

export function revise(input: unknown) {
  validateProject(input);
  const { revision } = inspectEdit(input);
  const request: EditRequest = {
    baseRevision: revision,
    operations: [{ op: "set_captions", enabled: true }]
  };
  return planEdits(input, request);
}
```

The result contains the candidate project, compiled document and summary.
Use `transcriptPage(project, revision, offset, limit)` for authorized source
queries. `applyEdits` only validates the edit model. Use `planEdits` to validate
the compiled composition too. To render, pass the candidate project, ordered
absolute media paths, private cache directory and new MP4 path to
`renderEdit(project, paths, cache, out)`. The SDK caller controls filesystem
permissions. For agent hosts see [MCP recording tools](mcp.md#recording-projects).

## Verify from the repository root

```sh
node_modules/.bin/tsc -b packages/cli
KAVIO_EDITOR_E2E=1 node --test packages/cli/test/editor-operations.test.mjs
```

The media test generates a two-second clip, trims both ends, checks the
exported frame count and decodes the MP4 with FFmpeg.

## Resolve a program position

Use the [program clock](editor-shuttle.md#program-timecode) to inspect a cut
without reading the transcript or opening the media.

```sh
node bin/kavio.js edit-inspect cut/edit.json --at 00:00:01:12 --json
```

MCP `inspect_edit` accepts the optional string `at` with the same syntax.
Omitting it keeps the original response. The extra `position` object gives
the zero-based program frame, timecode, scene ID and index, frame within
the scene, recording index and recording-local frame on the project grid.
Different uses of the same recording keep their own scene identity.

The SDK exports `locateProgramFrame(project, target)` from
`@kitsra/kavio-render/editor`. Use a validated project and a frame number
or timecode string. It throws for invalid or out-of-cut positions.
`formatProgramTimecode(frame, fps)` and `parseProgramTimecode(text, fps)`
return `undefined` for malformed or unsupported inputs.

## Preview a roll edit

Select the outgoing scene by ID. The next scene supplies the incoming
picture. A positive delta moves the cut later and a negative one moves it
earlier. Omitting the delta inspects the current cut.

```sh
node bin/kavio.js edit-inspect cut/edit.json --cut-after scene-001 --delta-frames -3 --json
```

The response keeps the original revision and adds `cut.outgoing` and
`cut.incoming`. Each has the [program and source coordinates](#resolve-a-program-position)
for one picture. In a 30 fps sequence with an original cut at program frame
60, moving it three frames earlier previews frames 56 and 57. Source frame
numbers can differ across recordings or repeated scenes. No media is opened
and the project stays unchanged.

In MCP use `inspect_edit` with `cutAfter` and optional integer `deltaFrames`.
Choose either `at` or `cutAfter`. The SDK exposes
`inspectRollEdit(project, cutAfter, deltaFrames = 0)` from
`@kitsra/kavio-render/editor` and returns the cut object directly.
A missing neighbor, out-of-bounds trim, empty scene or restored removed
speech rejects the preview. To apply a nonzero adjustment, use the existing
`roll_edit` operation with the outgoing scene ID, the signed delta and the
inspected revision. [The visual editor](local-editor.md#preview-both-sides-of-a-cut)
uses the same source frame calculation.

## Review a proposed edit

Start with the same revision-bound operations used for a normal dry run.
Choose the second command when the agent may inspect local media and launch
the local browser for text layout. Neither command saves an edit or export.

```sh
node bin/kavio.js edit-apply cut/edit.json --ops request.json --dry-run --json
node bin/kavio.js edit-apply cut/edit.json --ops request.json --dry-run --audit-changes --json
```

The Node SDK exposes `planEdits(project, request, sources).summary` and
`await reviewEdits(project, request, sources)`. Supply absolute source paths
in project order for a media check. Python exposes `Editor.plan` and
`Editor.review`. In MCP use `plan_edit` with optional `auditChanges: true`.
The MCP host confines media to the edit root and can reject missing or
inaccessible media before starting the layout check.

1. Compare the candidate `revision`, `diff` and duration with the brief.
   `review.frames` contains up to 24 sorted, zero-based **output** frames
   from the proposed cut. It targets changed joins, scenes, motion, corrected
   words and audio clip boundaries. A move can need review even when the
   renderer can reuse every scene. `review.totalCandidates` counts unique
   candidate frames before sampling. `review.truncated` flags a reduced set.
   On long cuts, paired join pictures take priority over other samples.
2. With the opt-in check, inspect `audit.issues` and `audit.sampledFrames`.
   `audit: null` means no frames were selected. An empty sample list means
   no browser measurements were taken, for example when media is missing
   or there are no text layers. Never infer delivery approval from an empty
   list, a successful command or `passed: true` alone. See the
   [layout checks and limits](quality-audit.md#inspect-the-composition).
3. For an error, revise the operations and repeat the dry run against the
   same base. Flag intentional overlaps or ambiguous timing for review.
   When satisfied, save with the same operations and a fresh output name.
   Omit the audit flag when saving. Compare the saved revision to the plan
   before using its frame numbers. Reinspect and replan on a stale base.
4. Pin the source digest for export. Use nonempty `review.frames` with
   `storyboard_edit` and the export's `expectedSha256`. Review decoded
   pictures and run the [media audit](quality-audit.md#inspect-the-exported-recording)
   separately. Layout sampling cannot verify sound, native glyph placement,
   source identity or every frame of a long project.

### Recheck a duplicate lower third

An audited batch containing only `add_lower_third` operations can return
`suggestions` with code `DUPLICATE_LOWER_THIRD`. This requires matching
scene, start frame, duration and exact text, plus a measured collision
between the two new layers. Kavio never applies the suggestion. The
zero-based indexes refer only to this request. Leave existing layers and
different labels for human review.

```js
const checked = await reviewEdits(project, request, sources);
const omit = new Set(checked.suggestions.map(s => s.omitOperationIndex));
if (omit.size) {
  const revised = { ...request, operations: request.operations.filter((_, i) => !omit.has(i)) };
  const rechecked = await reviewEdits(project, revised, sources);
  // Compare sampledFrames and issues before deciding whether to save.
  console.log(checked.revision, rechecked.revision, rechecked.audit);
}
```
