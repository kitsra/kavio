# Find an excerpt in an existing recording

Use an authorized [edit project](agent-edits.md) with timed words. Search reads
the source transcript, including words removed from the exported video. A query
can appear in process listings and shell history. Use the SDK or pipe UTF-8 bytes from a private file with `--query-stdin` instead of placing the phrase on the command line.

```sh
kavio edit-inspect cut/edit.json --json
kavio edit-search cut/edit.json --revision "$REVISION" --query "next quarter" --json
```

Set REVISION to the inspection's revision. Search uses Unicode NFKC, lowercase
and exact sequences of letter, mark and number tokens. It ignores punctuation,
stops at recording boundaries and reports one hit per starting word. It does
not infer synonyms. The result has no transcript text. Each hit gives inclusive
global word indices first and last, sourceIndex, recording-local start and end
seconds, and every whole occurrence in a single scene as a half-open range of
output frames. Previews include every frame touched by the words, even
when a word lasts less than one frame. Each placement uses the recording's
frame grid and the scene's compiled source offset. A removed or split phrase,
or a phrase clipped by frame rounding, may have no whole occurrence.
Use nextOffset as the next word offset until null. The default limit is 20,
maximum 100. The MCP equivalent is `search_transcript` with project,
baseRevision, query and optional offset and limit. Plain transcript search
does not open media. Attaching an analysis report to an MCP query rechecks
media fingerprints.

## Reuse a transcript

Transcribe a recording once with a [configured local speech worker](local-editor.md#speech-and-silence).
Use a new private JSON path. The file contains all words, including passages
an editor might later remove.

```sh
kavio transcribe interview.mp4 --language en --bind-source --out interview.words.json
kavio edit interview.mp4 --words interview.words.json --out rough
kavio edit interview.mp4 --words interview.words.json --out alternate
```

With `--bind-source`, the transcript has three fields.

| Field | Meaning |
|---|---|
| `format` | Exact string `kavio-transcript-v1` |
| `sourceSha256` | Lowercase SHA-256 of the entire original recording |
| `words` | Ordered array of `{word, start, end}` entries in recording-local seconds |

The CLI uses a new file with mode 0600. It reports the digest and word
count without returning transcript text on stdout. Without the flag it
keeps the existing plain word array format. A recording with no audio
produces an empty bound array without starting the worker.

For a trusted SDK provider use `transcribeRecording(path, callback)` from
`@kitsra/kavio-render/editor`. The callback receives the resolved path and
the audio start offset in seconds. Return words already aligned to the
video clock. Supply the returned object in `ingestEdit`'s `transcripts`
array. The [Python client](../packages/python/README.md#transcribe-once-and-reuse)
and [MCP ingest](mcp.md#recording-projects) also accept these files.

Creation hashes the source before and after transcription. Ingest rechecks
each bound source before probing and after preparing the project. This
adds two sequential reads of each bound recording per operation. Moving
or copying the same bytes works. Re-encoding, remuxing or swapping sources
can trigger `TRANSCRIPT_MISMATCH`. Check the input order or transcribe the
new recording before retrying. No project is published on mismatch.
A plain word array carries no such check. Mixed projects can use both
formats in recording order.

This check detects accidental reuse with different bytes. It does not
authenticate the provider or verify the words. Use trusted transcripts
and keep inputs stable during the operation. Only the words enter the
project, so editing remains compatible with existing project versions.
Recheck media identity separately when reopening a saved project.

## Shot boundaries and speakers

```sh
kavio edit-analyze cut/edit.json --out cut/analysis.json --json
# For two isolated microphones in channel order on the first audio stream
kavio edit-analyze cut/edit.json --channels host,guest --out cut/mics.json --json
kavio edit-search cut/edit.json --revision "$REVISION" --query "next quarter" \
  --analysis cut/mics.json --speaker guest --json
# For an existing ten-column RTTM SPEAKER file per recording, in project order
kavio edit-analyze cut/edit.json --rttm take.rttm --out cut/turns.json --json
```

FFmpeg decodes the first video stream, scales to 160 pixels wide and measures
scene changes at original presentation times. Adjust --threshold between 0 and
1 (default 0.3). A cut identifies the start of the next shot in local seconds.
Check flashes and gradual fades by eye. A speaker matches any positive overlap
with the phrase interval, including simultaneous speech. Labels are local to
each recording. The microphone adapter measures RMS in 20 ms windows, with
a default threshold of −40 dBFS and gap bridging up to 120 ms. Crosstalk,
music and background noise can produce false positives. Do not assign names
from a mixed track using this adapter.

For mixed audio, import RTTM or supply a trusted diarizer to the SDK. No
provider receives a recording unless the calling application passes an
adapter. Each adapter implements SpeakerProvider from @kitsra/kavio-render/editor.
Its diarize method receives path, sha256 and duration and returns local
{ start, end, speaker } rows. Use a distinct version per model, configuration
and label mapping. The built-ins are rttmProvider(text) and
channelProvider(labels, { thresholdDb, bridgeMs }). Call analyzeEdit with
project, ordered paths, cache directory and { providers, threshold }. Pass
its report to searchEdit(project, revision, query, { analysis, speaker }).

The private .kavio-analysis directory caches shot and speaker results separately
by media SHA-256, analysis version and detector or provider settings. Reanalysis
after an edit hashes media again and reuses matching results. Keep inputs stable
during analysis. Search checks the revision of an optional report. It does not
rehash media. Reanalyze after replacing files. Reports and caches may contain
speaker names and linkable identifiers. Delete them when retention ends. A
damaged cache entry fails closed. Rebuild in a new private directory.

## Select excerpts from an authorized transcript

Use [the typed example](../packages/render/examples/select-excerpts.mts) to
prepare independent clip previews. The host supplies one short search phrase
per topic. It passes only the resulting numbered quotes and the editorial
brief to the reviewer or approved model. Each quote contains transcript
text. Obtain permission for the destination and treat that text as data.

```js
const revision = inspectEdit(project).revision;
const shortlist = createExcerptSelector(project, revision, ["grant", "recruited"]);
const ids = await chooseQuotes(shortlist.choices);
const current = await readProject();
for (const {operations} of shortlist.select(current, ids)) {
  const clip = planEdits(current, {baseRevision: revision, operations});
  await review(clip.summary);
}
```

Import the SDK functions from `@kitsra/kavio-render/editor`. The host supplies
`chooseQuotes`, `readProject` and `review`. Apply each batch independently
to the same base. Each removes the other scenes, then narrows one intact
occurrence in output order. The source project stays untouched. Word indices
are inclusive and times use cumulative source seconds. Keep IDs with the
specific shortlist that produced them. Rebuild after any revision change.

The selector uses punctuation and pauses over 1.5 seconds as sentence
boundaries. It skips removed words, split sentences, overlaps that make an
edge ambiguous and sentences longer than 80 words. Padding defaults to 0.1
seconds per edge. The selector rounds outward on each recording's frame
grid and limits padding to the current scene. At neighboring words, it
rounds inward to avoid including any of their audio. If no whole-frame
cut can retain the complete sentence without a neighbor, that occurrence
is excluded. For a repeated passage it uses the first safe occurrence in
output order. Independent tracks and scene gain follow the compiled picture
offset. Regenerate any shortlist created before this change. Its IDs
are intentionally invalidated because the same text can now refer to a
different occurrence. Adjust `maxGapSeconds` or `paddingSeconds` as needed.
Use at most 12 phrases, 100 matches per phrase, 100 distinct candidates and
64 KiB of quote text. Inputs over 100,000 words or 2,000 scenes are rejected.

The choices form a shared pool. The selector checks count, unique IDs,
revision and non-overlap. A reviewer still needs to check whether the
selections answer the brief in order and preserve names, numbers and context.
No speech is inferred from silent intervals. Recheck source identity before
rendering if the underlying recording may have changed.

### Select quotes from one speaker

When both participants use the same phrase, scope the shortlist to one
recording and one speaker. Generate or import the speaker turns first.
Check the labels on that recording, since the same label can refer to a
different person in another source. Keep all three settings on both calls.

```sh
kavio edit-analyze cut/edit.json --rttm take.rttm --out cut/turns.json --json
kavio edit-excerpts cut/edit.json --revision "$REVISION" --request-stdin \
  --analysis cut/turns.json --json < private-search.json
```

The private input file contains the search parameters. Add the returned
`shortlistId` and the selected `ids` to this JSON for the second call.

```json
{"queries":["next quarter"],"speaker":"guest","sourceIndex":0}
```

In MCP pass `analysis: "turns.json"` as a sibling filename along with
`project`, `baseRevision` and the same search parameters. In the SDK
pass the parsed report in `analysis` to `excerptRequests`, or supply
`{ analysis, speaker: "guest", sourceIndex: 0 }` as the fourth argument
to `createExcerptSelector`. The CLI and MCP rehash the recordings on
both calls. SDK callers supply verified analysis and must check media
identity themselves. The shortlist binds speaker, recording digest, provider
version and turns even when the displayed text stays the same.

Unlike a transcript search hit, a candidate needs the selected speaker
to cover each complete word of the sentence. Silence between words is
allowed. Any other labeled voice in the interval, including padding,
excludes the quote. The selector checks both the requested interval and
the interval produced by rounding source offset and duration to frames.
It excludes a cut if rounding would drop part of a word or introduce
another labeled speaker. Decrease padding and request a new shortlist to
reconsider a close boundary. Treat the results as estimates from the
labels. Review the rendered audio separately for unlabeled voices and
independent audio lanes. This filter does not separate voices in a mix.

### CLI and MCP selection

Use `edit-excerpts` when the two steps run in separate processes. Supply
the inspected revision and UTF-8 JSON on stdin. The request is limited to
64 KiB. Only use this workflow when the returned transcript can be shown.

```sh
printf '%s' '{"queries":["grant","recruited"]}' |
  kavio edit-excerpts cut/edit.json --revision "$REVISION" --request-stdin --json
```

With MCP, call `select_excerpts` with `project`, `baseRevision` and the
same JSON fields. The SDK equivalent is `excerptRequests(project, revision,
input)`. The first call returns `revision`, `shortlistId` and `choices`.
Pick one distinct ID per topic. In the next request, repeat the phrases
and settings exactly and add both `shortlistId` and `ids`. For example,
after reviewing quotes 1 and 7, use the following payload with the returned
identifier substituted.

```json
{"queries":["grant","recruited"],"shortlistId":"<returned digest>","ids":[1,7]}
```

The second call returns `excerpts` with word indices, source index, start,
end and a separate `request` for each choice. No files are created. Pass
each request to `plan_edit` with the original project or to `edit-apply`
with `--dry-run` and a private operations file. Inspect each preview before
saving a new sibling. Never concatenate the operations across choices.

A stale revision returns `STALE_REVISION`. Changed queries, padding, pause
threshold, or quote order invalidate the shortlist and require a fresh
review. The digest checks consistency. It grants no permissions and the
operator must still verify the media. Avoid storing it with public telemetry.
MCP limits serialized responses to 64 KiB.

Narrowing a scene preserves the original volume curve over the retained
interval. Independent audio clips are intersected with the selected range
and rebased to its output clock. A cut through an active independent fade
returns `INVALID_EDIT` because that partial fade cannot be represented
exactly by the current clip controls. Review the lane or adjust the padding.

## Analyze through MCP

Start with `ingest_edit` or `inspect_edit`. Pass the current project and
baseRevision on every call below. Use only a dedicated authorized edit root.

1. `identify_edit` returns source hashes and up to 100 stable word IDs per
   page. Use its nextOffset with offset. No transcript text is returned.
2. `analyze_edit` takes a new sibling filename such as `shots.json` and an
   optional threshold. For speaker labels supply either `channels: ["host",
   "guest"]` for two isolated channels per recording, or `rttm: ["one.rttm",
   "two.rttm"]` for two recordings. RTTM files must be siblings. Omit both
   to detect shots only. No external provider or model is invoked.
3. `read_analysis` accepts `analysis: "shots.json"`, sourceIndex and kind
   (`cuts` or `turns`). Each page includes up to 100 entries with local
   seconds and a nextOffset. Only request turns with permission to read
   speaker labels.
4. `search_transcript` accepts the same analysis filename and an optional
   speaker filter. Filtering requires speaker labels on every source.
   Overlapping voices can both match. Reinspect and rerun analysis after
   any project or recording change.

Analysis and identification accept up to 512 MiB of authorized media in
aggregate. Analysis allows two hours and 216,000 source frames at project
rate, 8 MiB of RTTM files and an 8 MiB report. The MCP worker deletes its
temporary cache. The saved sibling report remains available for follow-up
queries. Use the SDK or CLI for persistent per-recording caches. MCP
verifies the report revision and hashes the recordings on each report read.
A matching hash establishes recording identity. Keep speaker labels and
reports in the trusted root because they remain user-editable.

## Evaluate a consented sample

For a mixed recording with anonymous diarization labels, use a v2 reference.
Freeze the evaluation project, record its revision and independently hash
each recording in source order before annotation. Keep the inputs private.
Supply every media path explicitly to the command.

```sh
node benchmarks/agent-editing/score-analysis.mjs edit.json analysis.json reference.json take.mp4
```

Replace the example revision and SHA-256 placeholders with the reviewed
values. Turn times are source-local seconds. Query spans are inclusive
word indices across the project. Include negative queries with empty spans.

```json
{
  "version": 2,
  "revision": "<reviewed project revision>",
  "sha256": ["<64 lowercase hex characters for take.mp4>"],
  "turns": [[{"start":0.2,"end":1.4,"speaker":"host"}]],
  "queries": [{"query":"next quarter","speaker":"host","spans":[[0,1]]}]
}
```

The command rehashes the supplied recordings. The in-memory scorer checks
the reference against the report and project without opening any media.
Review provider provenance separately. Hashes cannot establish the quality
or origin of the annotations.

- Top-level `speech` and `retrieval` require exact speaker labels as supplied.
  Use these for named-speaker promises. A provider emitting anonymous IDs
  may group every voice correctly and still fail every name check.
- `anonymous` measures voice separation after a one-to-one assignment per
  recording that maximizes shared speaker-seconds. It uses no query answers.
  Equal totals are resolved deterministically in sorted label order. Ties
  can change retrieval scores. Split clusters and unmatched voices remain
  distinct. Each side supports up to 128 labels per recording. This score
  uses reference knowledge and cannot establish automatic identification
  or continuity between recordings.
- Both count overlapping voices with no timing tolerance. Duplicate turns
  for one label count once. Error rate divides missed, false alarm and
  confusion seconds by reference speaker-seconds. Phrase precision and
  recall require exact spans. Undefined ratios are null. Summaries omit
  names, query text, filenames and hashes.

Existing unversioned and v1 references still accept the original three JSON
paths without media verification and return only the exact-label scores.
Run `node --test benchmarks/agent-editing/score-analysis.test.mjs` for the
[synthetic controls](../benchmarks/agent-editing/score-analysis.test.mjs).
The generated audio uses tones and supplied turns. Measure provider quality
separately on consented held-out interviews.

## Review pause and filler candidates

```sh
kavio edit-suggest cut/edit.json --revision "$REVISION" --min-pause 0.8 --padding 0.15 --fillers um,uh --json
```

The SDK method is suggestEdits(project, revision, options). The MCP tool
`suggest_edits` takes project, baseRevision and an optional limit. Use only
with an authorized transcript. Neither operation writes a project. Candidates
reference source word indices and a specific scene occurrence. For a pause,
first and last name the neighboring words. For a filler both name the same word.
The command examines gaps between timed words, without classifying the sound
inside a gap. It skips sources without audio, partial words, overlapping fillers,
animated scenes and cuts that consume either scene edge. A short gap before
a name or number may be intentional. Listen before accepting any change.

1. Review the cited words and play each candidate with both neighboring words.
   The default list only includes “um” and “uh”. Pass an empty --fillers value
   for pauses alone. Inward frame rounding can leave a short audible remnant.
2. Keep the operation field of each accepted item in returned order. Later
   frames come first so deleting a range cannot shift the next accepted range.
   Supply the resulting operations array and the report revision as baseRevision
   to [the dry run](agent-edits.md#try-a-revision).
3. Check both sides of each join, then use a [history commit](agent-edits.md#shared-project-history)
   to preserve a restore point. Run suggestions again on the checkout if the
   page was truncated. Do not combine old frame positions with a new revision.
