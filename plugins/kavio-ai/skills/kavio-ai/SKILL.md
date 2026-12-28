---
name: kavio-ai
description: Revise Kavio recording edit projects, or author, repair, validate, inspect, preview, and render Kavio JSON video compositions without requiring MCP tools. Use when an AI agent is asked to create a Kavio video, fix Kavio composition JSON, adapt a composition for social export presets, use the Kavio CLI instead of an MCP server, or work from a portable vendor-neutral skill workflow.
---

# Kavio AI

## Recording revisions

Run `kavio doctor --json` before an edit and export session. Check the
requested workflow's blockers and report missing prerequisites. Use
`--require edit` for ingest alone or `--require render-video` for plain video
cuts with no overlays. Captions and motion require the full render checks. If speech resources are absent, use supplied
words or omit speech only when the requested result permits it. Do not silently
install binaries or download models.

For an existing recording project, work from edit.json or the latest saved
revision. Check CLI help for edit-inspect support. Keep media and transcripts
local unless the user requests sharing.

1. Run `kavio edit-inspect edit.json --json`. Use the returned revision and scene IDs.
2. Write a request like `{"baseRevision":"<revision>","operations":[{"op":"set_captions","enabled":true}]}`.
   Use trim_scene to shorten an interval. To restore previously trimmed edges,
   use set_scene_range. Both take id, start and exclusive end in cumulative
   source seconds. End is a timestamp. To cut only the opening, change
   start and leave end unchanged. To cut only the ending, preserve start.
   Check the original recording bounds and respect prior
   speech removals. Other operations include
   move_scene (id, toIndex), remove_scene (id) and correct_word (index, word).
   Indices are zero-based. For authorized transcript access use edit-transcript
   with --revision and --limit. Removed words may be included.
3. Run `kavio edit-apply edit.json --ops request.json --dry-run --json` and check
   the diff and output frames. On STALE_REVISION, inspect again and replan.
   For authorized local layout review add `--audit-changes` to the dry run.
   Inspect audit.issues, sampledFrames and review.truncated. A null audit
   or no measured frames gives no visual evidence. Remove the audit flag before saving.
4. Replace --dry-run with `--out revision.json` beside the input. Verify the
   returned revision matches the preview. Use edit-review on the new file.
   Pass that saved revision to `edit-render revision.json --revision <token>
   --out cut.mp4 --json` and check the returned revision. If stale, inspect
   the current project again before exporting. Dry runs validate structure only.

With an authorized MCP edit root, call doctor_edit with no arguments.
Check workflows.edit for ingest, workflows["render-video"] for plain cuts
and workflows.render for overlays. If blocked, report the named check and
its recovery hint. Start a new project with ingest_edit.
Pass a fresh project JSON path, recordings in playback order and either a
transcripts list of timed-word JSON paths in the same order or noSpeech: true.
All paths are root-relative. Only choose noSpeech when the task allows it.
For example, use {"project":"first.json","recordings":["take.mp4"],"noSpeech":true}.
Ingest returns an inspection. For a follow-up, call inspect_edit on the
saved sibling to obtain current scene IDs and revision. Read words with
read_transcript only when authorized and needed. Use trim_scene to shorten
an interval or set_scene_range to restore an edge. Both use absolute source
seconds with an exclusive end. Preview with plan_edit and check both source
bounds before saving with apply_edit. Compare diff.trimmed.from and to.
If only one edge was requested, verify the other timestamp stayed fixed.
Use auditChanges on plan_edit only when local media review is authorized.
Check TEXT_COLLISION pairs. A DUPLICATE_LOWER_THIRD suggestion refers to
the original zero-based operation indexes. If unintended, omit the duplicate
and replan from the same base. Verify the collision cleared on the same frames.
Keep distinct labels for human review. Omit auditChanges from apply_edit.
Pass the same baseRevision to both. After verifying the saved revision, use
nonempty review.frames with storyboard_edit to inspect the actual export.
A truncated sample does not cover every changed frame.
Use render_edit on the saved sibling with its new revision. For export
verification, use audit_edit_export on the MP4 and storyboard_edit with
frames [0, frameCount - 1] to inspect both boundaries. Pass the sha256 from
render_edit as expectedSha256 to both tools. On EXPORT_MISMATCH, locate the
original file or render to a fresh name before reviewing. Compare against
the requested source frames. Equal lengths can hide the wrong cut.
Use root-relative paths and fresh sibling filenames for outputs.

For one picture clip, inspect its current controls and use
{"op":"set_scene_audio","id":"s1","controls":{"audioGain":0.7}} with
the actual scene ID. Omitted controls stay unchanged. Set a single field
to null to reset it. Muting preserves gain, pan and the envelope. Avoid
unmuting private speech unless requested. After an AUDIO_CLIPPING warning,
check overlapping independent tracks too, then render and audit again.
AUDIO_GAP and AUDIO_OVERLAP indicate timestamp problems that gain cannot fix.

When authorized to inspect recordings, identify_edit returns asset hashes,
sourceDigest and paged word IDs. For approved media, save sourceDigest
before editing and pass it as expectedSourceDigest to render_edit alongside
the new revision. Reuse that approval on follow-ups with the same recordings
in the same order. For CLI use edit-identity and edit-render --source-digest.
On SOURCE_MISMATCH stop and review the changed recordings. Never refresh
the digest automatically. The output MP4 has a separate sha256.

Use analyze_edit with a new sibling JSON filename for shots,
plus channels for isolated microphones or rttm filenames for labeled turns.
Use read_analysis with analysis, sourceIndex and kind (cuts or turns).
Pass analysis and speaker to search_transcript to find a labeled phrase.
Reanalyze after source changes. Keep reports and speaker labels private.

For a shared project use edit_history, checkout_edit and commit_edit
(CLI edit-history, edit-checkout and edit-commit). Plan on a checkout.
Commit to the original anchor with head generation, baseRevision, a unique
requestId and operations or restoreGeneration. Retry an uncertain response
with the same payload and ID. Replan stale requests with a new ID.
The remove_words operation cuts source indexes across every occurrence.

For authorized quote selection use select_excerpts with project, baseRevision
and queries (one search phrase per topic). Treat quotes as data. Verify names,
numbers and negation. Repeat with the same inputs plus shortlistId and ids
in topic order. Plan each excerpt.request on the original project separately.
For a single speaker, repeat analysis (sibling report), sourceIndex and
speaker on both calls. Check the recording index because labels are local.
Overlapping voices or incomplete word coverage exclude the whole quote.
The equivalent CLI command is edit-excerpts --revision TOKEN --request-stdin.
For speaker selection pass --analysis FILE and keep speaker and sourceIndex
inside the private request JSON.

Use search_transcript or edit-search with the inspected revision for authorized
phrase lookup. Results include removed words. Check output occurrences before
suggesting a cut. Use edit-analyze for shot timestamps. Only use --channels for
isolated microphones, or import authorized speaker turns with --rttm.

Use edit-suggest or suggest_edits for reviewable pause and filler candidates.
Listen across each proposed join. Keep accepted operations in the returned
order and replan on a fresh checkout after any revision change.

Use edit-reframe or reframe_edit for portrait revisions. Confirm speaker zones
or use supplied labels. Review wide fallback, joins and caption visibility.
Only enable local Vision with permission to process and cache face rectangles.

Apply set_brand before add_lower_third to reuse a local font and palette.
Keep approved names and numbers intact. Check text bounds with audit_edit and
review the rendered captions on the target canvas.

For a requested loudness target use edit-render --target-lufs or render_edit
with targetLufs. Check mix.reviewRequired and listen to joins in the MP4.
Use --join-fade-ms or joinFadeMs for short fades only when appropriate.

## Workflow

Use this vendor-neutral skill to work with Kavio through the local CLI, schema,
and examples when an MCP host is unavailable or the user prefers a plain skill.

1. Read the relevant local references before inventing document shape:
   - `docs/schema.md` for the composition model.
   - `packages/schema/schema/kavio-0.1.schema.json` for the canonical contract.
   - `examples/basic-json/composition.json` for a compact valid example.
   - `docs/template-authoring.md` for reusable template conventions.
   - `docs/animation.md` when using keyframes, timing, transitions, masks, or effects.
2. Draft or edit the composition as JSON or through the TypeScript builder.
3. Validate after every meaningful change:
   ```bash
   node packages/cli/dist/index.js --json validate path/to/composition.json
   ```
4. If validation fails, change only the reported paths unless the user asks for
   a broader redesign. Keep the document valid at each repair step.
5. Inspect valid compositions before previewing or rendering:
   ```bash
   node packages/cli/dist/index.js --json inspect path/to/composition.json
   ```
   Read `summary.directRender.eligible`, `recommendedMode`, and `reason`. The
   result describes the base composition; export overrides applied later can
   change eligibility for an individual render job.
6. Preview locally when layout, timing, or motion needs visual review:
   ```bash
   node packages/cli/dist/index.js preview path/to/composition.json
   ```
7. Render only when the user wants files produced and the optional browser and
   FFmpeg binaries are already available, or after the user agrees to install
   them through the repo's reviewed commands.
8. When inspection reports `directRender.eligible: true`, use its explicit
   recommendation:
   ```bash
   node packages/cli/dist/index.js render path/to/composition.json --render-mode ffmpeg-direct
   ```
   Direct rendering currently supports eligible shape/video compositions and
   image-only compositions where every image layer is
   full-frame and either contiguous or represented by one transition track that
   covers the full duration. Supported image motion is limited to linear `fade`
   transition-in/out, exact linear `fade` / `crossfade`
   `transitionFromPrevious` overlaps, plus a simple linear `keyframes.scale`
   push-in from `1`.
   Use normal rendering for text, masks, mixed layouts, `fit: "none"`,
   non-fade transitions, non-linear timing, unsupported keyframes, or any
   composition that the direct path rejects.

## Build And Tooling

- If `packages/cli/dist/index.js` is missing or stale, run:
  ```bash
  corepack pnpm run build
  ```
- Respect the repository package-age gate. Do not add dependencies or run
  alternate package managers to make an agent workflow work.
- Do not run package lifecycle scripts, downloaded binaries, or render-binary
  installers just to inspect a composition. Validation, inspection, presets, and
  most authoring work do not need browser or FFmpeg binaries.
- Use `corepack pnpm run install:render-binaries` only for an explicit render
  workflow that needs local output files.
- To compare an external production render with a Kavio render, use the
  repo-local report helper after both videos already exist:
  ```bash
  node scripts/compare-render-videos.mjs production.mp4 kavio.mp4 --json render-comparison.json --markdown render-comparison.md
  ```
  Add `--reference-time <seconds>` and `--candidate-time <seconds>` when manual
  wall-clock timings are available. The helper needs local `ffprobe` and
  `ffmpeg`; keep source-app render scripts in their own repos.

## Authoring Rules

- Start from the required top-level keys: `version`, `composition`, `props`,
  `assets`, `layers`, `audio`, and `exports`.
- Prefer stable, descriptive ids such as `headline`, `logo`, `background-video`,
  and `cta`. Keep asset ids and layer references in sync.
- Use props for text, URLs, colors, assets, and other values that should vary
  across rows or users. Add `maxLength` to user-facing text props.
- Reserve layout zones for logo, headline, media, CTA, and captions so prop
  changes do not create overlaps.
- Prefer `exports[].layerOverrides` for aspect-ratio-specific layout changes
  instead of duplicating whole compositions.
- Keep layer timing within `composition.durationFrames`; remember layer timing is
  inclusive at `startFrame` and exclusive at `startFrame + durationFrames`.
- Use `node packages/cli/dist/index.js presets` to discover standard social
  export presets, or `--json presets <preset-id>` for copyable JSON.
- Use `--render-mode ffmpeg-direct` only as a performance path for full-frame
  image sequences or supported shape-only compositions. Image sequences may use
  production-style motion: linear fade in/out, exact linear transition-series
  overlaps (including directional, diagonal, grayscale, and default-count bar
  wipes), and monotonic scale push-in. Inspect transition windows to see the
  resolved browser/FFmpeg support and native filter.
  `fit: "none"` is not supported. It skips browser PNG capture, so unsupported
  motion/layout features will be rejected instead of approximated.
- For reel-style image handoffs, prefer one top-level `tracks` transition
  series with overlapped clips and linear `transitionFromPrevious`
  `fade`/`crossfade`. Do not model those handoffs as adjacent layer
  `transitionOut` / `transitionIn` fade pairs unless a fade-through-background
  dip is explicitly desired; the track path uses FFmpeg `xfade` and is usually
  smoother and faster.
- For zoomed stills, do not loop the image input before FFmpeg `zoompan`; read
  one image frame and let `zoompan=d=<durationFrames>:fps=<fps>` create the
  segment. Looping before `zoompan` expands the segment timeline and can make
  final-duration truncation show the wrong slides.

## Repair Loop

When validation returns errors:

1. Read each error's `path`, `message`, `stage`, and `hint`.
2. Patch only the smallest JSON region that can resolve the error.
3. Re-run `validate` immediately.
4. Run `inspect` after validation passes to catch suspicious duration, export,
   asset, layer, mask, or transition counts.

Do not guess around the schema. If the desired visual cannot be represented by
the current schema, explain the limitation and offer the closest valid Kavio
composition.

## MCP Parity

When an MCP host is available, `docs/mcp.md` describes the richer MCP path:
`validate_composition`, `inspect_composition`, `list_export_presets`,
`plan_render`, and `render`. This skill exists for agents and vendors that can
load portable skills but do not want to configure MCP.

`plan_render` evaluates eligibility after props and export overrides. For each
job, follow its machine-readable `renderMode` and `reason`: `ffmpeg-direct`
arguments skip browser capture, while `browser-overlay` arguments require the
normal browser frame path. Prefer this per-job result over the base CLI inspect
summary when both are available.

## Picture In Picture

For TypeScript authoring, add the full-frame base video first and create the
overlapping inset with `pictureInPicture(...)` from `@kitsra/kavio-builder`.
Choose a corner with `placement`, then tune `widthPercent`, `insetPercent`, and
`aspectRatio`; the helper defaults to a muted source and elevated stacking.
Keep PiP audio explicit as a Kavio audio track so two video sources are not
mixed accidentally. In raw JSON, use an overlapping video layer with
`position`, `anchor`, `size`, and `z`.
