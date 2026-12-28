# Recording edit evaluation v1

Run from the built workspace with FFmpeg (libx264 and AAC), ffprobe and the
editor's Chromium runtime available.

```sh
node benchmarks/agent-editing/run.mjs
```

The runner uses a fresh temporary folder, generated red and blue recordings,
a timed tone and supplied words. It deletes fixtures after reporting JSON to
stdout. No model, network service or personal footage is required. Each row
reports a prompt, CLI calls, elapsed time and status. A failed check exits
nonzero. Pending rows remain in the denominator even on exit zero. Setup
failures abort the run. Timings include verification and process startup.

## Ten tasks through installed MCP hosts

From the same built workspace, with both Codex and Claude Code installed, run

```sh
node scripts/verify-editor-mcp-hosts.mjs --benchmark
```

This runs the two-turn transport qualification and then ten additional
[scripted tasks](host-tasks.mjs) per client. Both clients use fresh homes,
separate authorized roots and separate private scene caches. The runner
passes the renderer's installed Playwright Chromium executable into those
homes. Set `KAVIO_CHROMIUM_PATH` to qualify another trusted installation.
No model or external provider is called. Tokens and costs are unmeasured.
Only the supplied fixture runs. No operations are selected autonomously.

The [extended client run](../results/excerpt-clients-arm64-2026-12-28.json)
adds selection to task 01. Both clients must reject a query change even
when it matches the same sentence. They then resolve the approved ID,
compare the plan and saved revisions and decode 57 frames plus the audio
marker. The originals must keep their hashes across all ten tasks.

The CLI and MCP share [recordings, words and audio checks](ten-fixture.mjs).
The host variant uses an editable multiline lower third to seed overflow
and samples frames 9, 15, 24 and 30. A repair from the original snapshot
and the unmodified control must both be clean. Task 10 starts with distinct
source paths to force two cold scene renders, then requires exactly one
scene hit after correction, different glyph pixels, identical decoded PCM
and unchanged approved files. Each row records actual tool calls, retry
counts, outputs and elapsed time. The runner exits nonzero on any failure.
Pending listening review counts toward the ten attempts on each client.

See the [ARM64 report](../results/editor-host-tasks-arm64-2026-12-28.json)
for both final runs and the earlier failure summaries. An initial run lacked
Chromium in the isolated homes. Supplying desktop Chromium exposed a raw
screenshot size mismatch that hid captions. A 160 × 90 viewport returned
1000 × 576 pixels on this machine. The renderer now retries through the
page screenshot API for that session and rejects a second mismatch. The
first overflow seed also fit automatically as the layout shrank its font.
Explicit lines reproduce the height violation independently of text width.

## Progress ledger

[Roadmap P1.9](../../docs/agentic-video-roadmap.md) defines the acceptance criteria.
These are CLI baseline checks. Agent hosts, provider costs, retries, human
interventions and editorial judgments require separate runs.

| ID | Evidence collected |
|---|---|
| 01 | Ingested transcript, source checksums and frame count |
| 02 | First color, join boundary and decoded audio marker within one frame |
| 03 | Every decoded frame's color in output order, silence and audible tone |
| 04 | Exact project diff, compiled caption text and visible glyphs |
| 05 | Checked interval removal, commit retry, checkout, restore and unaffected second recording. Natural speech review pending |
| 06 | No bright caption pixels on sample frame, identical decoded PCM |
| 07 | Stale conflict, absent output and successful retry |
| 08 | Invalid batch, absent output and unchanged input hash |
| 09 | Measured overflow on frames 10 and 29, repaired width and verified an independent short-text control |
| 10 | Cold two-scene export, one reused scene, one re-rendered scene, changed caption pixels and intact inputs |

The runner samples with FFmpeg timestamp passthrough to avoid duplicating a
frame during conversion to raw RGB. It checks content and frame count, not
every original presentation timestamp. Tasks share a fixture and cache except
for the cold reset in task 10. Run the entire sequence for comparisons.

## Offline speech join

Run `node benchmarks/agent-editing/speech-join.mjs` on macOS with the
Samantha voice installed, local Faster Whisper resources and a built CLI.
For a release candidate run
`KAVIO_TEST_SPEECH=1 node scripts/verify-editor-packages.mjs`. The latter
uses the extracted CLI. Both commands use private temporary directories
and remove the generated recording and exports on exit.

This supplemental task 05 check synthesizes a 15-word sentence with
`say` at 150 words per minute. It runs the explicit transcription doctor,
ingests without supplied words, locates “Actually” in the recognized
sequence and previews a revision-bound deletion. The saved cut must
match the preview and remove every frame touched by the selected word.
The runner records the first removed frame and the first frame retained
after the cut. It uses their difference to predict the new audio timing.
After checking the MP4 digest and media audit, a fresh transcription
must match all 14 remaining words in order, ignoring case and punctuation.
The runner binds that transcript to the exported recording and ingests
it again with an unavailable speech worker, checking all word timings.
The input recording and original project must retain their checksums.

For the words immediately before and after the edit, compare decoded mono
PCM at 8 kHz against the source. Search two frames either side of the
predicted position. Require normalized correlation of at least 0.85 and
an absolute offset of at most one frame. A unit test rejects silence,
a reversed waveform and a shifted neighbor. The report records timing,
hashes and scores. Voice and model changes may alter recognition and
word boundaries. Keep the natural-speech review gate open until a human
has listened to the join on permissioned footage.

## Local workflow predictions through installed hosts

With the workspace built, both host CLIs on PATH and a previously provisioned
local Ollama model, run this separately from `--benchmark`.

```sh
node scripts/verify-editor-mcp-hosts.mjs --local-model=gemma4:latest
node --test benchmarks/agent-editing/host-predictions.test.mjs
```

[The evaluator](host-predictions.mjs) makes three bounded predictions per
successful host run. It gives the model the discovered tool names with
workspace descriptions, the MCP setup paragraph from the packaged skill,
the operation reference and a synthetic brief. It asks for an ordered tool
list, one operation and retained source bounds. A separate classification
uses check IDs and hints from a server with an empty PATH. It must identify
the exact plain-video blockers, choose PATH remediation and decline export.
The follow-up receives the previous source interval and a fresh brief.

The verifier rejects an unexpected workflow before dispatch. It binds
the inspected ID, revision, synthetic media and output paths itself.
Ingest returns a full inspection, so the first turn can reuse it. Revising
a saved project requires fresh inspection. An optional readiness recheck
must pass before inspection. If a post-save inspection is selected, verify
its revision and both source bounds before export. A structurally valid but wrong
interval fails the diff check before the sibling is saved. The model may
choose either order for the two export checks. Both are required. The
script separately probes stale writes, root containment and missing tools.
Only a successful decoded comparison and unchanged originals count as a
completed loop. A failed prediction ends that host's run and sets a nonzero
exit status. An accepted prediction alone does not establish completion.

Both clients exercise the same local model. Neither uses provider inference.
The CLI credentials, recordings, project paths, host session and tool
execution stay outside the model input. The deterministic fixture controls
dispatch and the verification criteria. The separate [live host gate](../../docs/editor-release.md#host-discovery-and-follow-up-checks)
still requires native model decisions across the two conversations.

The [ARM64 run ledger](../results/host-predictions-arm64-2026-12-28.json)
retains standalone development attempts and five paired host trials.
The original instructions led to skipped revision inspection and stream
verification. Several trials exposed overly restrictive checks for otherwise
valid workflows. The final configuration passed 25 calls per host including
the scripted controls. Each client delivered source frames 12–71 and then
0–59 with the corresponding audio. Both clients reported the same revisions.
The separate packed consumer check verified the emitted skill against the
repository and archive. Rerun with the current build before a release.

## Local decisions after each tool result

Run the [action loop](live-actions.mjs) with an already installed local
Ollama model that supports function calls. Use an isolated development
workspace with the same prerequisites as the host workflow benchmark.

```sh
node scripts/verify-editor-mcp-hosts.mjs --local-agent=gemma4:latest
KAVIO_EDITOR_E2E=1 node --test benchmarks/agent-editing/live-actions.test.mjs
KAVIO_TEST_LOCAL_AGENT=gemma4:latest node scripts/verify-editor-packages.mjs
```

The two clients use independent temporary roots, the same local model
and synthetic recordings. Each inference chooses one action and its
arguments. Each planning request includes the brief and this turn's observations.
After a successful plan, the model compares the inspected input with
the proposed scenes and sees any errors from that review. It can save the
plan, reject it or stop. An early stop fails evaluation. After a successful
save, the export context starts at that save and carries the source approval,
new revision and review results. Each stage keeps its own retry feedback.
The follow-up gets the recording duration, frame rate and prior project name.
It must inspect the saved cut.
The model sees nine editing tools with a restricted argument schema,
a PATH switch between two preconfigured servers, a local action to discard
a preview and a finish action.
A successful save retires ingest, planning and apply for that turn. The model
can still inspect the saved sibling, check readiness and export. Only the
saved project and its revision are listed during export. The model must
choose the output filename and pass the observed approval. After export
it can run the two review tools in either order using the MP4 digest.
The next turn restores the edit tools. The original source approval stays
fixed. A literal finish or finished reply with a normal model stop also
ends a turn after both checks pass. The model never receives a shell,
host credentials or arbitrary paths.
Use `KAVIO_AGENT_TRACE=1` to print the turn, step and tool name on stderr.

The first profile has an empty PATH. Switching requires the exact reported
plain-video blockers. The model must then check the working profile itself.
Revision and digest handles represent observed tokens. The dispatcher
checks the selected handle, project and sibling before writing. It requires
an identical dry run before apply, and a matching digest for both review
tools. A successful preview exposes the choice to apply it or
call `discard_preview` to replan. Discarding clears the pending preview
locally. The model still chooses every operation, time range and filename.
The evaluator never approves a plan or changes its arguments. After
inspection, editing tools list the observed scene IDs as choices. The host
rejects invented IDs before dispatch. Invalid schemas generate field-level
feedback without executing a call. Synthetic planning and missing-frame
errors include the editor's corrective message.
The model has at most 18 actions per turn including rejected requests.

The model must call `identify_edit` on the ingested revision before the
first preview. The evaluator computes an independent digest from the original
fixture bytes and checks the identity result. The model receives an opaque
source handle and must supply it as `expectedSourceDigest` on both
`render_edit` calls. It cannot refresh that handle on a follow-up.
A source mismatch ends the run immediately. The source handle, project
revisions and exported MP4 handles have separate namespaces.

The runner independently decodes every frame and its tone window, checks
both storyboard boundaries and rechecks the recording, original project
and earlier outputs byte for byte. It exits unsuccessfully on an incomplete
turn, a guard violation or a verification failure. Reports contain synthetic
arguments, tool outcomes, token counts, elapsed times and model metadata.
Raw error text stays out of the report. Only generated inputs belong here.

The package command uses the extracted MCP executable and checks the full
discovered catalog against the consumer. Set `KAVIO_TEST_HOSTS=1` alongside
it to rerun the scripted traversal, stale-write and blocked-export controls.
Those deliberate negative calls are separate from the model decisions.

Codex app-server RPC and Claude Code's loopback transport carry the actual
MCP calls. Neither host's provider selects actions in this mode. The local
run measures decisions with a restricted catalog. It cannot certify native
host planning, unrestricted discovery or performance on user footage.

The [source approval ledger](../results/agent-source-approval-arm64-2026-12-28.json)
records eleven development trials and the packed replay. Earlier versions
shortened both edges, invented scene IDs, repeated or discarded correct
previews and tried an older revision during export. The final development
run and packed replay recovered from asking for frame 60 of a 60-frame
export. Both clients selected frame 59 after `FRAME_UNAVAILABLE` without
rerendering. The two fixed-planner variants ran separately with thinking
enabled. No result here estimates an unassisted provider success rate.

The [28 December ledger](../results/live-actions-arm64-2026-12-28.json)
records all twelve development configurations and the packed replay.
The final configuration passed on both clients. Both packed runs recovered
after trying to ingest before checking readiness. The traces show the
rejections alongside successful calls. These iterations changed the
harness and cannot estimate a production success rate.

## Local tool prediction

The [runner](local-planner.mjs) measures an installed model's ability to
choose operations for a known inspected recording. It is a fixed tool
prediction task. The harness selects the project, binds the revision,
validates plans and controls every file write. The host supplies the
inspected scene IDs as choices and pins both renders to the original
recording. Each review uses the digest from the corresponding render.
No model gets a shell or
an arbitrary dispatch mechanism. This test cannot establish discovery,
tool selection across a catalog or end-to-end agent host acceptance.

Use a running loopback Ollama instance and a trusted, already installed
tool-capable model. The commands below use the local model tag from the
reference host. Compare the digest in the results before comparing runs.
No model download or cloud endpoint is used.

```sh
node_modules/.bin/tsc -b
node benchmarks/agent-editing/local-planner.mjs gemma4:latest
node benchmarks/agent-editing/local-planner.mjs gemma4:latest --alternate
KAVIO_EDITOR_E2E=1 node --test packages/mcp/test/local-planner.test.mjs
```

Each run creates a three-second 24 fps test pattern. Eight binary stripes
encode the source frame, and the audio contains a 480 Hz test tone. Only
the prompt, generated scene metadata and operation schema are sent to the
local model. The second request includes the previous brief and previous
scene timing as well as the current inspection. The host retains project
paths and revisions. It permits one new prediction after INVALID_EDIT,
using the rejected arguments and the ordinary validation message. Expected
frames are never put into the prediction request. A valid plan with an
incorrect duration fails immediately. The test decodes every exported frame,
checks the tone, audits the export and generates a boundary storyboard.
Prior artifacts must keep their checksums. A failed first turn leaves a
blocked second turn in the report.

| Case | First export, inclusive source frames | Revised export, inclusive source frames |
|---|---|---|
| Standard | 12–71 | 0–59 |
| Alternate | 6–71 | 0–53 |

The CLI returns nonzero on any failed or blocked turn. The report retains
operation names, numeric timing arguments, tool names, token counts,
load time, retries and elapsed time. Local energy and cost are unmeasured.
Use `--no-think` only for a separate comparison. Scripted controls exercise
a wrong interval of the correct length, an unexpected tool, rejected trim
recovery and the distinct alternate range.

The [28 December local run ledger](../results/local-planner-m1-max-2026-12-28.json)
retains all ten runs with Gemma 4 Q4_K_M under Ollama 0.40.19. We changed
the descriptions, enabled thinking, exposed an absolute source range and
included the prior request and inspection. Across development there were
11 passing, six failing and three blocked turns. The final configuration
passed both requests in both cases without retries, covering 240 decoded
frames. The alternate case was used during development. Treat both cases
as regression fixtures. Four successful turns do not estimate general
model reliability.

## Packed consumer runs

Use the [packed matrix command](../../docs/editor-release.md#verify-the-package-set)
with `KAVIO_TEST_BENCHMARK=1` to run the same ten tasks against extracted
CLI archives. The [28 December ARM64 report](../results/editor-packed-arm64-2026-12-28.json)
includes one run on macOS and one inside a network-disabled Linux container
on the same M1 Max. Each passed nine tasks. Task 05 requires a listening
review on permissioned speech. These process timings include validation
and other concurrent workloads. They do not support speed claims.

## Thirty-task comparison v3

The [v2 run](../results/agent-editing-m1-max-2026-12-27.json) identified the
recording by tone. A one-frame audio shift within that recording could pass.
Version 3 adds audio frame markers and decoded presentation timestamps for
tasks 11–30. Keep the two protocols separate.

From a built workspace, use the same local tools as v1 plus the already
provisioned [Remotion workspace](../remotion), HyperFrames CLI and Chrome.
Set `KAVIO_BENCHMARK_CHROME` and `HYPERFRAMES_CLI` to their trusted absolute
paths on other machines. Defaults use macOS Google Chrome and the local
video-editor skill runtime. No installer is invoked by the harness.

```sh
node --test benchmarks/agent-editing/cuts.test.mjs benchmarks/agent-editing/check-comparison.test.mjs
node benchmarks/agent-editing/compare.mjs > comparison.json
node benchmarks/agent-editing/check-comparison.mjs comparison.json
node benchmarks/agent-editing/compare.mjs 11 21 > subset.json
```

Tasks 01–10 run v1 with its original cache and review rules. The other three
adapters do not implement those Kavio CLI workflows. **Unsupported** applies
to the adapter. It makes no claim about what an engine could implement.
Tasks 11–30 are timed edit decision lists supplied to all four renderers.
They test exact realization of the cuts. They do not measure natural-language
planning, tool selection or creative quality. Report the two groups separately.

Each input tuple identifies the recording, zero-based source in-frame and
number of frames to keep. Three generated two-second MP4s have binary frame
numbers and distinct tones. Each engine starts with a new project and the same
media bytes. Every native H.264 4:2:0 and AAC file is decoded, then checked
again after a common FFmpeg delivery pass at 320×180, 24 fps, limited range,
libx264 CRF 18 and 48 kHz mono AAC at 128 kb/s. The oracle checks every picture,
total frame count and audio duration within one AAC packet. For every decoded
picture and audio block, timestamps must follow the zero-based frame or sample
count within one stream tick. The central 25 ms of each picture must contain
the correct recording tone (480, 960 or 1440 Hz) and the strongest frame marker
must match 1920 + 120 × source frame in Hz. A 24 fps frame spans 2,000 samples
at 48 kHz. The fixtures use generated test signals. They cannot establish
subframe splice quality or the naturalness of a speech join.

The same checks run on the synthetic two-turn planner and host exports, the
MCP ingest revision and isolated worker downloads. The three-second host
fixture extends the marker range through frame 71. Run the scripted planner
with `KAVIO_EDITOR_E2E=1 node --test benchmarks/agent-editing/local-planner.test.mjs`.

The report checker requires one row per task and adapter, unchanged shared
edit lists and correct frame totals. It exits nonzero for partial reports,
failed tasks or unavailable renderers. Only shared edits passing both native
and delivery checks contribute verified frames. A pending listening review
remains visible even when the automated run succeeds. The checker validates
report consistency. Reproduce the renders to independently test the media.

Native color ranges, encoder defaults, shared OS caches, runtime startup
and bundler caches can differ. Render times exclude verification and the
delivery pass. Do not rank engine speed from these single observations.

A missing configured optional runtime is unavailable. A failed render or
assertion is failed and sets a nonzero exit status. Missing common prerequisites
abort the suite. Pending denotes outstanding human review. Keep all statuses
visible. For corrections, include task ID, adapter patch, exact runtime
versions, failed frame and a rerun with the original oracle.

## Portrait compositor regression

Build the [native renderer](../../native/README.md) and its matching
[Metal helper](../../native/metal/README.md), then run
`node benchmarks/agent-editing/compositors.mjs` from the workspace root.
A private release build can be selected with `KAVIO_NATIVE_BINARY`. The
helper and shader must be siblings. The runner records their digests and
rejects changes during collection.

The [M1 Max sample](../results/agent-compositors-m1-max-2026-12-27.json)
renders a generated 1080×1920 clip with word highlights, a translucent
panel, moving progress indicator and tone. CPU and Metal alternate with
software decode and encode. The median of three measured exports after
warm-up was 1.091 s on CPU and 1.526 s on Metal. Every frame scored 1.0
SSIM and decoded audio hashes matched. The test rejects fallback or any
frame below 0.99. An earlier shader with a misaligned layer array scored
as low as 0.957. The shader and host now assert an 84-byte stride.
Keep Metal opt-in. This readback workload differs from the
[4K hardware transport comparison](../../native/metal/zero-copy.md).

## Interview rehearsal

Run these commands from the built workspace. Both directories must be new.
The first command generates a 30-minute test recording and a complete example
brief. The second runs the SDK workflow. The last checks this fixture only.

```sh
mkdir -p tmp
node benchmarks/agent-editing/interview-fixture.mjs tmp/interview-input
node benchmarks/agent-editing/interview.mjs tmp/interview-input/brief.json tmp/interview-review
node benchmarks/agent-editing/verify-interview.mjs tmp/interview-review
```

The brief selects four seconds at the beginning, midpoint and end. The runner
ingests once, analyzes shots and supplied speaker turns, frames the recording
and creates three independent branded projects. It shortens both ends of
clip two by half a second, restores the tail and corrects one caption word.
Both revisions go through the local journal. Each checkout must match its
dry run. SHA-256 checks cover the source and all three original projects,
review pages and MP4s. The corrected version is `final.json`. The original
`clip2.json` remains the journal anchor.

The fixture uses colored regions as speaker stand-ins and a tone with a
half-second pause. Each source frame has a unique 16-bit stripe pattern.
The verifier decodes every exported frame and checks its absolute source
index, speaker color and corresponding audio window. It renders a separate
control with the old spelling at the restored timing. The caption region
must change and decoded PCM must match. This control is for measurement only.

### Model-selected rehearsal

With the generated input above and an already installed local Ollama model,
run the following from the built workspace. Both output folders must be new.

```sh
node benchmarks/agent-editing/select-interview.mjs gemma4:latest tmp/interview-input/brief.json tmp/selection
node benchmarks/agent-editing/interview.mjs tmp/selection/brief.json tmp/selected-review
node benchmarks/agent-editing/verify-interview.mjs tmp/selected-review
```

The [selector](../../docs/recording-analysis.md#select-excerpts-from-an-authorized-transcript)
searches 450 synthetic sentences for three host-supplied phrases. It sends
only the generated shortlist of 12 quotes and three questions to the local
model. Nine distractors change the number, name, action or negation.
The second prediction reverses the choices and changes the question order.
The model returns numeric IDs under a JSON schema. The runner compares each
with independent expected source times and word indices. A wrong or malformed
prediction stops delivery and leaves the attempt report in `selection.json`.

This command always uses its own synthetic words. Use the generated recording
only. The harness reads the fixture's media location, framing, branding and
turns after successful prediction. It rebuilds and compares the shortlist
on the actual framed project, resolves IDs into independent edit batches and
saves `nominations.json` before rendering. Inspect the [run report](../results/interview-selection-arm64-2026-12-28.json)
for both failed tool-call attempts, the constrained JSON runs and playback
evidence. The model chose the excerpts. The questions, search terms,
titles, follow-up instructions, face boxes and turns were provided.
The tone track cannot establish natural speech or editorial quality.

### Model-selected search and revisions

Use the [generated fixture](interview-fixture.mjs) only. Both directories
must be new. This mode runs the independent playback verifier automatically.

```sh
node benchmarks/agent-editing/interview-fixture.mjs tmp/decision-input
node benchmarks/agent-editing/interview.mjs tmp/decision-input/brief.json tmp/decision-review --synthetic-agent=gemma4:latest
node --test benchmarks/agent-editing/interview-agent.test.mjs benchmarks/agent-editing/select-interview.test.mjs
```

The [decision runner](interview-agent.mjs) makes four constrained JSON
requests to an installed local model. It substitutes 2,250 generated
words for the fixture's short transcript. It checks those words before
inference and never sends media, paths, brand settings or face boxes.

1. Select one search token per question from the generated vocabulary.
   The list excludes terms above the selector's 100-match limit.
2. Select three distinct quote IDs from the resulting shortlist. The SDK
   resolves the IDs against the same revision and search digest. Check each
   against independent expected times and global word indices before render.
3. Inspect the saved second excerpt. Propose absolute retained bounds
   that remove half a second at each end. Preview, commit and check out
   the edit from the original journal.
4. Read the shortened checkout. Choose the current or original version
   of each boundary independently, plus a global word index and replacement
   spelling. Only the five words in the nominated sentence are exposed.

The runner supplies the questions, requests, titles, brand, speaker turns
and boxes. It controls tool order and validates each prediction before
using it. The model cannot issue filesystem commands. A failed prediction
stops that run. Inspect `agent.json` for decision outcomes, token counts
and latency. A pending report is incomplete. A pass also requires
`verified.json` from the decoded video, sound and spelling checks.
Use [the development ledger](../results/interview-decisions-arm64-2026-12-28.json)
to review earlier failures. Editorial quality still needs human review.

### Private recording run

Use an authorized local recording with audio. Copy the generated brief outside
the repository and replace all fields. Run only the second command with the
private brief and a fresh private destination. Keep the inputs and outputs
together in their original relative locations. The review files contain the
full transcript, including material outside the excerpts.

| Brief field | Supplied by the operator |
| --- | --- |
| `media` | Recording path relative to the brief |
| `words` | Ordered array of `{word,start,end}` in source seconds |
| `rttm` | Single-recording RTTM text with speaker labels |
| `framing` | [Normalized samples and optional zones or overrides](../../docs/vertical-framing.md) matching those labels |
| `brand` | Local font family, caption scale and four colors as in the fixture |
| `clips` | Three `{start,end,title}` ranges with transcript and speaker coverage. Use 24 fps boundaries and leave room for an 18-frame title. |
| `revision` | New absolute `start` and `end` inside clip two, zero-based full transcript `index` retained inside that range and replacement `word` |

Review `changes.json` and `decisions.json`, then compare the MP4s with the
editable HTML timelines and sampled frames. Check pronunciation against the
corrected text, natural pauses, speaker switches, title visibility and the
restored ending. Record reviewer, decision, timecodes and reasons privately.
Layout and audio reports are per export. An interrupted or failed run may
leave partial outputs. Require `evidence.json` for a completed run and keep
failed attempts in the pilot log. Human approval remains a separate decision.
The operator supplies the selections and correction. This exercise measures
execution and preservation, with model selection evaluated separately.

### Approved local interview selection

Use this separate mode to measure selection against three held-out reference
ranges. It sends questions and shortlisted quotes to a local Ollama model.
The supervisor supplies search terms, titles, brand, framing and the two
follow-up edits. The selector receives no reference times, paths, brand
fields or edit instructions from the brief. The shortlist may still contain
sensitive material. Use only a trusted local service and a recording and
transcript authorized for this purpose.

Rehearse with generated media first. Supply a new directory. The fixture
script generates its own recording and a rehearsal-only approval. It never
takes an existing interview as input.

```sh
dir=tmp/local-interview
node benchmarks/agent-editing/interview-local-fixture.mjs gemma4:latest "$dir"
node benchmarks/agent-editing/interview.mjs "$dir/brief.json" "$dir/run" \
  "--local-selection=$dir/approval.json"
node benchmarks/agent-editing/verify-interview.mjs "$dir/run"
KAVIO_GENERATED_INTERVIEW_REVIEW="$PWD/$dir" node --test \
  benchmarks/agent-editing/interview*.test.mjs benchmarks/agent-editing/select-interview.test.mjs
```

The [generated rehearsal ledger](../results/interview-approval-arm64-2026-12-28.json)
covers all five exports, the earlier synthetic workflow and the review
substitution controls. Keep the generated review pending. The tests use
a disposable copy to exercise the scoring rules.

For a private evaluation, store a new [private recording brief](#private-recording-run)
outside the checkout. Include the approved brand and the editorial reference
ranges in `clips`. Add `localSelection` containing two arrays, `topics` for
three questions and `queries` for three literal search phrases. Omit
`selection`. Each reference should cover a full sentence with the selector's
default padding and frame rounding. Use the same word ordering, case and
timestamps as the approved transcript. Keep titles and timecodes out of the
questions. A shortlist must have at least three candidates and fit the
6,144-byte prompt limit. Narrow the search when necessary.

A trusted operator supplies a separate local approval record like this
after checking the material, local processing permission and model. The
file records that decision. It cannot establish rights by itself.

```json
{
  "version": 1,
  "kind": "permissioned",
  "allowLocalQuotes": true,
  "model": "approved-local-tag",
  "modelDigest": "<full installed model digest>",
  "briefSha256": "<SHA-256 of the exact brief file>",
  "sourceSha256": "<SHA-256 of the recording>"
}
```

Use lowercase hex digests, including the complete model digest from the
local inventory. Run only the `interview.mjs` command above with private
paths and a fresh destination. Never run the synthetic playback verifier
on private recordings. Inspect `selection.json` for the failed stage or
one-based missed topics. A mismatch stops before export. Keep the failed
attempt and use a new directory for the next run. Do not silently change
the reference answers.

For a successful selection, inspect each export and its corresponding
timeline. Complete `review.json` with a private reviewer identifier, a
nonnegative count of manual interventions and notes for any interventions.
For every export set `pacing`, `captions`, `framing`, `speaker` and `brand` to
true or false. Give a reason in `notes` and the zero-based first affected
output frame in `issueFrame` for each rejected export. Preserve the digest
and revision fields.

```sh
node benchmarks/agent-editing/interview-review.mjs "$dir/run" "$dir/brief.json" "$dir/approval.json"
```

The scorer checks the selection record, source, all five project revisions
and all five MP4s. It prints counts and the input category. A rejection,
pending decision or inconsistent artifact returns nonzero. The original
run evidence remains marked pending. Store the review result separately.
The scorer trusts operator-controlled files and does not authenticate a
reviewer's identity. Keep the whole directory private.

## First-run observations

Use the [two-turn host brief](../../docs/editor-release.md#host-discovery-and-follow-up-checks)
for an observed session with a consenting developer on a clean machine.
Freeze the build, platform, host, brief and number of slots before starting.
Keep separate files for each combination. Exclude rehearsals and automated
CI. Use one numbered slot per independent participant's first attempt.
Retain failures and abandonments. Track retries separately. Do not collect
names, recordings, prompts, transcripts, paths or account identifiers here.

1. Start a timer before setup. Mark `installed` when the supported install
   succeeds and the host discovers the tools. Count missing prerequisites
   against the first attempt if the participant cannot reach this point.
2. Record elapsed seconds from setup to a verified first edit, including
   ingest, trim and export. Verify the source boundaries and audio before
   accepting the result. Enter `null` if no verified export was produced.
3. Mark `revisionVerified` only after the second request restores the
   opening, trims the ending and leaves the original intact. Mark
   `rescued` for any facilitator intervention or manual workaround
   anywhere in the session, even if the participant still failed.

Run `node benchmarks/agent-editing/onboarding.mjs "$COHORT"` locally.
This synthetic format example illustrates one completion and one failed setup.

```json
{
  "version": 1,
  "slots": 2,
  "attempts": [
    {"slot": 1, "installed": true, "firstEditSeconds": 212, "revisionVerified": true, "rescued": false},
    {"slot": 2, "installed": false, "firstEditSeconds": null, "revisionVerified": false, "rescued": false}
  ]
}
```

[The scorer](onboarding.mjs) rejects incomplete and duplicate slots.
Install, independent two-turn completion and rescue rates all use the full
cohort as denominator. Export and revision counts include assisted results.
Latency includes only sessions with a verified first edit and no rescue
on either turn. Report its count, median and nearest-rank p90 alongside
failures. Empty timing samples return `null`. Keep the aggregates private
until approved for sharing. These sessions measure onboarding, not weekly
production activity.
