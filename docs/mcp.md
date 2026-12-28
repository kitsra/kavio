# MCP Server, Skill, And Agent Tools

`@kitsra/kavio-mcp` exposes Kavio composition authoring, validation, planning, and
rendering to AI agents. It provides:

- A Model Context Protocol server over stdio.
- A single shared catalog of tools, resources, and prompts.
- Generated Anthropic, OpenAI, and Gemini tool schema files for non-MCP agent
  runtimes.
- A portable skill, installable from the npm package, for agents that prefer
  local skill instructions over MCP configuration.

The catalog is intentionally backed by the same schema, presets, builder, and
render packages used by the CLI. Agent-facing behavior should stay aligned with
local Kavio workflows.

`render` and `plan_render` accept `auto`, `browser-overlay`, `ffmpeg-direct`,
or experimental `native` as `renderMode`. Both tools default to `auto`. Earlier execution defaulted to browser capture even when the plan selected direct export. Set `browser-overlay` explicitly to retain that behavior. Local HTML always uses browser capture. Execution reports the resolved mode, the selection reason in `timings.backendReason` and stage timings per output. Native and automatic jobs accept [`nativeTimeoutMs`](rendering.md#native-generation-deadlines) for the native generation stage. Native planning checks supported
features, the 256 MiB surface budget and the 100,000-state limit without
starting a process. Rendering requires a separately built executable. See
[the native renderer guide](../native/README.md) for supported features and setup.

Use MCP when the target vendor or host supports it. Use the skill path when an
agent can load local skills but cannot, or should not, run an MCP server.

## Install And Run

From this repository:

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm run build
node packages/mcp/dist/bin.js
```

After the package is published, MCP hosts can run the package binary:

```jsonc
{
  "mcpServers": {
    "kavio": {
      "command": "kavio-mcp"
    }
  }
}
```

The server uses stdio. It does not start an HTTP listener.

## Recording projects

Set `KAVIO_EDIT_ROOT` to a dedicated directory containing only authorized
local projects and their trusted media, or pass `createCatalog({ editRoot })`.
Without a root the project tools return EDIT_ROOT_REQUIRED. This setting
applies specifically to these tools. It does not sandbox other tools on the host.

Call `doctor_edit` with `{}` before ingest. It runs the SDK media probes,
including a synthetic browser capture, without opening project files.
Check `workflows.edit.ready` for ingest, `workflows["render-video"].ready`
for plain cuts and `workflows.render.ready` for overlays. A successful tool
response can still report blockers. Match each blocker to a check ID and
report its recovery hint. The tool accepts no executable paths.

To start from authorized recordings, call `ingest_edit` with a fresh project
path in an existing directory. All paths are relative to the configured root.

```json
{"project":"cut/edit.json","recordings":["intro.mp4","interview.webm"],"transcripts":["intro.json","interview.json"],"fps":30}
```

Each transcript is an array of timed words in recording-local seconds or
a [recording-bound transcript](recording-analysis.md#reuse-a-transcript).
A mismatched source returns `TRANSCRIPT_MISMATCH` before publication.
Supply
one per recording, using an empty array for a silent take. To omit speech
analysis entirely, replace the transcripts field with `"noSpeech":true`.
Only one mode is allowed. Set `"captions":false` to keep timed words without
displaying captions. No speech worker runs. Ingest returns the initial
inspection, creates only the editable JSON and never replaces an existing
file. Skip step 1 if using that inspection immediately.

Ingest accepts at most 64 recordings, 512 MiB of media and 8 MiB of transcript
files in aggregate, two hours of source duration, 216,000 source frames at
the selected rate and 3840 × 2160 pixels per source frame. MP4, MOV, WebM and
MKV inputs are checked against the allowed local demuxers. Use trusted media.

1. Call `inspect_edit` with `{"project":"cut/edit.json"}` to obtain a revision.
2. If transcript access is authorized, call `read_transcript` with project,
   baseRevision, offset and limit. Source words include removed passages.
3. Call `plan_edit` with project, baseRevision and
   [operations](agent-edits.md#request-contract). Check the diff and `review.frames`.
   Optionally set `auditChanges: true` to [check the candidate](agent-edits.md#review-a-proposed-edit)
   before saving. This requires local media access.
4. Call `apply_edit` with the same project, baseRevision and operations plus `"filename":"v2.json"`.
   Compare the returned revision to the plan. On STALE_REVISION inspect again.
5. Call `render_edit` with `"project":"cut/v2.json"`, its new baseRevision
   and `"filename":"preview.mp4"`. Check the decoded result before delivery.

To [pin the recordings](agent-edits.md#pin-the-recordings), call
`identify_edit` on the authorized project before approving its media.
Keep `sourceDigest` and pass it as `expectedSourceDigest` to `render_edit`
along with the saved revision. Check the returned `sourceDigest`. The
optional pinned path uses private copies with a 512 MiB aggregate input
limit, counting repeated entries. On `SOURCE_MISMATCH` review the source
changes before retrying. The MP4 has its own separate `sha256`.

For a follow-up that restores the opening, use `set_scene_range` with
the original scene ID and the desired cumulative source seconds. For
example, after shortening a three-second recording to [0.5, 3), use
`{"op":"set_scene_range","id":"s1","start":0,"end":2.5}` to keep [0, 2.5).
Use the ID from inspection. `trim_scene` only shortens an existing cut.

For [shot and speaker analysis](recording-analysis.md#analyze-through-mcp)
use `identify_edit`, `analyze_edit`, `read_analysis` and `search_transcript`.
Speaker-aware queries recheck both project revision and recording hashes.

For [picture clip audio](agent-edits.md#sound-on-a-picture-clip), inspect the
authored controls and pass `set_scene_audio` to `plan_edit`. Review
`diff.sceneAudioChanged` before using the same operations in `apply_edit`
or `commit_edit`. A mute affects one occurrence. Independent tracks remain
audible.

For [shared history](agent-edits.md#shared-project-history), call `edit_history`
on the original project, then `checkout_edit` with its head generation and
a fresh sibling filename. Plan on that snapshot. Call `commit_edit` on the
original with generation, baseRevision, requestId and either operations or
restoreGeneration. Retry the exact request after a lost response. Check out
the committed generation before rendering.

MCP limits each journal to 256 committed generations and 128 MiB of
published snapshots and receipts by default. Inspect `edit_history.storage`
for usage and limits. A trusted host can configure either cap with
`createCatalog({editRoot, editHistoryLimits: {maxGenerations: 80, maxHistoryBytes: 67108864}})`.
Tool arguments cannot change these settings. At `HISTORY_LIMIT` the
original journal stays readable. Retry a lost receipt with its original
request ID or use `checkout_edit` to continue on a fresh sibling. See
[storage accounting](agent-edits.md#storage-limits) for scope and exclusions.

Use [reframe_edit](vertical-framing.md#agent-integration) to save a portrait revision from sibling framing and analysis files.

Use [search_transcript](recording-analysis.md) with project, baseRevision and query for authorized timestamped phrase lookup. Results include removed passages.

Use [select_excerpts](recording-analysis.md#cli-and-mcp-selection) for
authorized transcript quotes and revision-bound, independent clip requests.
The first call returns quote text. The second resolves selected IDs without
writing projects or media.

Use [audit_edit, audit_edit_export and storyboard_edit](quality-audit.md#sdk-and-agents) to check the revision and its output.
Save the `sha256` returned by `render_edit` with its revision and filename.
Pass that value as `expectedSha256` on both MP4 checks. Treat
`EXPORT_MISMATCH` as a failed review and locate or regenerate the correct file.

Project paths are relative to the configured root. Output names are sibling
filenames and existing files are preserved. For rendering, source files must
resolve inside the same root without symlinks. Use a private, trusted directory
with no concurrent untrusted filesystem writers. By default each export uses
an isolated temporary cache that is removed afterwards. The response includes
`rendered` and `reused` scene IDs alongside backend counts.

For repeated revisions on a trusted POSIX host, provision a separate empty
directory owned by the process user with mode 0700. Set `KAVIO_EDIT_CACHE`
to its absolute path or pass `createCatalog({editRoot, editCache})`. Neither
directory may contain the other. The host chooses the cache. Tool arguments
cannot change it. Use one directory per authorized workspace and never share
it between tenants. The cache holds rendered video, PCM and mixed audio.
The SDK validates scene keys and checksums and serializes access with its
writer lock. After each render attempt the server prunes recognized entries
to 512 MiB by last use. Active work, partial files and unrecognized files can
exceed this amount. Use a volume quota and delete the directory once all
writers stop when its retention period ends. SDK owners can inspect or prune
with `manageCache(path, {maxBytes, apply})`. Omit `apply` for a dry run.

Limits per request include 128 KiB of arguments, 8 MiB project JSON, 2,000
scenes, 100,000 words, 100 operations and 100 words per page (64 KiB).
Planning and rendering accept up to 64 sources and 216,000 output frames.
Rendering accepts MP4, MOV, WebM and MKV files up to 512 MiB each, limits
the output to 112 billion pixels across all frames and checks the final MP4
against 512 MiB before publication. Temporary disk usage can exceed that size.

## Bind a read-only planner to one revision

An application using the package directly can keep filesystem paths and
revision strings out of model arguments. Bind the latest inspected snapshot
in trusted host code. The resulting definition exposes only `operations`
and works with the OpenAI, Anthropic and Gemini catalog adapters.

```js
import { createEditPlanner, toOpenAITools } from "@kitsra/kavio-mcp";

const planner = createEditPlanner({
  editRoot, project, baseRevision: inspection.revision,
  sceneIds: inspection.scenes.map(scene => scene.id)
});
const tools = toOpenAITools([planner]);
// Give the provider only authorized scene metadata and the request.
// After checking that exactly one plan_edit call was returned, validate it.
const preview = await planner.handler(predictedArguments);
```

Optional `sceneIds` lists 1–100 distinct IDs, each up to 128 characters.
Use only IDs authorized for disclosure. Provider schemas expose these choices
and the handler checks explicit operation IDs against a private copy. This
helps prevent invented IDs. It does not restrict which scenes a range edit
can affect. Review the whole diff. Omit this option when planning against
a larger catalog or addressing newly created scenes in the same batch.

The planner never saves or renders a result. It rejects extra arguments,
including project, output and revision overrides. A stale snapshot requires
a new inspection and a new binding. Review the proposed diff and timing
before passing the same operations and original revision to `apply_edit`.
Treat a valid plan as a proposal. It can still select the wrong interval.
See the [local prediction benchmark](../benchmarks/agent-editing/README.md#local-tool-prediction).

## Tools

### `validate_composition`

Validates a Kavio composition document.

Input:

```json
{ "document": { "...": "Kavio composition JSON" } }
```

Returns `{ ok: true, errors: [] }` on success, or path-keyed validation errors
on failure. This is the primary repair-loop tool.

### `inspect_composition`

Returns a compact summary of a valid composition:

- schema version
- width, height, fps, frame count, and seconds
- prop count
- asset, layer, audio, and export counts
- layer and asset type breakdowns
- mask counts, asset-backed mask references, procedural mask seeds, and mask
  resolutions
- transition-series track, clip, and overlap-window summaries
- export names

Use this after generation to help an agent reason about document shape without
reading the entire JSON again.

### `migrate_composition`

Checks whether a composition can be migrated to the current schema version.
Schema `0.1` currently has no historical migration paths, so current-version
documents return `{ changed: false }`.

### `resolve_props`

Resolves `{{prop}}` placeholders using supplied prop values.

Input:

```json
{
  "document": { "...": "Kavio composition JSON" },
  "props": { "headline": "Launch today" }
}
```

Use this before planning or rendering a templated composition when the agent has
a single row of prop values.

### `list_export_presets`

Returns the standard social export presets shared with `@kitsra/kavio-builder`, such as
Reels, TikTok, Shorts, square feed, and landscape feed presets.

### `convert_otio`

Supply `project` and `urls` to export or `timeline` and `catalog` to import. Conversion runs in memory and returns loss diagnostics. See [OpenTimelineIO boundaries](otio.md).

### `plan_render`

Expands `template x rows x presets` without rendering. Each job includes a
machine-readable `renderMode` (`ffmpeg-direct`, `native` or `browser-overlay`), an
actionable `reason`, and FFmpeg arguments for that selected path. Eligibility
is evaluated after props and export overrides are applied, so jobs from the
same template may select different paths. The tool is pure and does not require
Chromium or FFmpeg binaries.

Input:

```json
{
  "document": { "...": "Kavio composition JSON" },
  "rows": [
    { "id": "a", "props": { "headline": "A" } },
    { "id": "b", "props": { "headline": "B" } }
  ],
  "presets": ["reels"]
}
```

Use this for review, debugging, and agent planning before allowing a real render.
Use the returned `renderMode` explicitly when rendering. FFmpeg-direct skips
browser capture; browser-overlay remains the fallback for unsupported layers,
layout, effects, masks, transitions, or motion.

### `render`

Renders a composition through browser frame capture and FFmpeg.

Input:

```json
{
  "document": { "...": "Kavio composition JSON" },
  "rows": [{ "id": "a", "props": { "headline": "A" } }],
  "presets": ["reels"],
  "outDir": "agent-run-001"
}
```

`outDir` is resolved inside the fixed local `renders/` directory. Absolute paths
and `..` escapes are rejected. If `outDir` is omitted, output goes directly under
`renders/`.

Rendering requires the render optional packages and binaries:

- `playwright`
- Playwright Chromium
- `ffmpeg-static` or a system `ffmpeg`

If a binary is unavailable, the tool returns a structured `BINARY_MISSING`
error. Install render binaries explicitly:

```bash
corepack pnpm run install:render-binaries
```

## Resources

The server exposes these resources:

- `kavio://schema/0.1.json`: canonical Kavio JSON Schema.
- `kavio://presets.json`: standard export presets.
- `kavio://examples/basic.json`: minimal valid composition example.
- `kavio://enums.json`: allowed enum values for layer types, asset types,
  export formats, easing names, effect names, mask source names, prop types, and
  related fields.
- `kavio://motion-support.json`: current transition/effect/mask support states
  by render target, plus the motion performance budgets used during planning.

Agents should read the schema and enum resources before authoring new document
shapes, and use the basic example as a compact structural reference.

## Prompts

### `revise_recording`

Provide `project`, a root-relative edit JSON path, and `brief`, the requested
revision. The prompt walks the host through readiness, inspection, planning,
stale revision recovery and verification of a new export. A preview-only
brief stops at the plan. For an export, pass the optional `sourceDigest`
from a previously approved `identify_edit` result. The prompt tells the
host to check the recording list before editing and use the same value as
`expectedSourceDigest` on `render_edit`. The prompt itself performs no file
operations. The caller must pass the digest to enforce it during rendering.

### `author_kavio_video`

Generates a Kavio composition from a natural-language brief. The prompt directs
the model to use the schema, enum reference, and basic example, then validate and
repair until the document passes.

Arguments:

- `brief` (required)
- `width`
- `height`
- `durationSeconds`

### `repair_kavio_json`

Repairs a composition using the structured errors returned by
`validate_composition`. The prompt asks the model to change only the listed
paths, which keeps repair loops focused.

Arguments:

- `document` (required)
- `errors` (required)

### `adapt_for_platform`

Adapts a composition to a named platform export preset. The prompt encourages
per-export `layerOverrides` when possible so shared layer definitions stay
stable.

Arguments:

- `document` (required)
- `platform` (required)

## Provider Tool Adapters

For agent runtimes that do not speak MCP directly, emit provider-specific tool
schema files from the same catalog:

```bash
node packages/mcp/dist/bin.js emit-adapters --out ./tools
```

This writes:

- `anthropic.tools.json`
- `openai.tools.json`
- `gemini.tools.json`

The adapters are generated from the same tool definitions used by the MCP
server. The [host qualification](editor-release.md#host-discovery-and-follow-up-checks)
compares the packed catalog with the tools visible in Codex and Claude Code.
Keep the root input schema an object. In a local Claude Code 2.1.295 run,
top-level `oneOf` hid three tools. The subtitle, OTIO and proxy tools now use
conditional schemas to keep their alternatives exclusive. Gemini declarations
omit these conditions. The handlers still validate the selected argument pair.

## Portable Skill And Plugin

Use MCP when the host can run an MCP server. Use the portable skill/plugin
bundle when the host prefers local instructions or vendor-native plugin
manifests.

At a glance:

| Target | Local source | Install shape |
| --- | --- | --- |
| Generic skill | `skills/kavio-ai/SKILL.md` | Emit from npm with `kavio-mcp emit-skill`. |
| Codex | `plugins/kavio-ai/.codex-plugin/plugin.json` | Install through the repo marketplace. |
| Claude Code | `plugins/kavio-ai/.claude-plugin/plugin.json` | Load the plugin directory or marketplace entry. |
| Gemini CLI | `plugins/kavio-ai/gemini-extension.json` | Install the bundle as the extension root. |
| Antigravity | `plugins/kavio-ai/plugin.json` | Install the bundle as the plugin root. |

Emit only the vendor-neutral skill from the published package:

```bash
pnpm dlx @kitsra/kavio-mcp emit-skill --out ./skills
# or: pnpx @kitsra/kavio-mcp emit-skill --out ./skills
```

This writes `./skills/kavio-ai/SKILL.md`. Point the target AI vendor or agent
runtime at that folder according to its skill-loading conventions.

From a source checkout, the complete bundle lives at `plugins/kavio-ai`. All
vendor manifests point at the same shared `skills/` directory.

Local checkout installs:

```bash
# Claude Code
claude --plugin-dir ./plugins/kavio-ai

# Gemini CLI
gemini extensions install ./plugins/kavio-ai

# Antigravity
agy plugin install ./plugins/kavio-ai

# Codex repo marketplace
codex plugin marketplace add .
```

Inside Claude Code, the local marketplace flow is:

```text
/plugin marketplace add .
/plugin install kavio-ai@kavio-local
```

For npm-backed Claude marketplace distribution, point the marketplace plugin
entry at the published Kavio package:

```json
{
  "name": "kavio-ai",
  "displayName": "Kavio",
  "description": "Edit recordings locally, revise transcript cuts, verify video exports and author Kavio templates.",
  "category": "design",
  "source": {
    "source": "npm",
    "package": "@kitsra/kavio-mcp",
    "version": "0.1.0"
  }
}
```

For one-command remote Gemini or Antigravity installs, publish
`plugins/kavio-ai` as the root of a release archive or dedicated plugin repo.
Those hosts expect `gemini-extension.json` or `plugin.json` at the install root.

The published `@kitsra/kavio-mcp` package mirrors this layout by shipping
`plugins/kavio-ai` with the Claude, Codex, Gemini CLI, and Antigravity manifests
plus the same `skills/kavio-ai/SKILL.md` file.

The skill's local loop mirrors the MCP workflow with CLI commands:

1. Read `docs/schema.md`, `packages/schema/schema/kavio-0.1.schema.json`, and
   `examples/basic-json/composition.json`.
2. Draft or repair a Kavio composition JSON document.
3. Run `node packages/cli/dist/index.js --json validate <file>`.
4. Fix only the reported validation paths.
5. Run `node packages/cli/dist/index.js --json inspect <file>`.
6. Preview or render only when the user asks for visual review or output files.

## Recommended Agent Loop

1. Read `kavio://schema/0.1.json`, `kavio://enums.json`, and
   `kavio://examples/basic.json`.
2. Draft a composition JSON document.
3. Call `validate_composition`.
4. If validation fails, use `repair_kavio_json` and fix only the reported paths.
5. Call `inspect_composition` to confirm dimensions, duration, layers, and
   exports.
6. Call `plan_render` for a no-side-effect render review.
7. Call `render` only after the plan looks correct and local render binaries are
   available.

## Safety Notes

- Treat tool input as untrusted JSON. The MCP render handler constrains
  `outDir` to the local `renders/` directory.
- Prefer `plan_render` during authoring and review. It is deterministic and does
  not touch browser or FFmpeg binaries.
- Do not rely on package lifecycle scripts to install render binaries in CI or
  publishing flows. Install them through explicit reviewed commands.
- Keep dependency installs on the configured Corepack pnpm path so the local
  package-age gate remains active.

## Troubleshooting

`BINARY_MISSING` from `render`:

Run `corepack pnpm run install:render-binaries`, or install a system `ffmpeg`
and Playwright Chromium in the environment where the MCP server runs.

`outDir must stay inside the renders directory`:

Use a relative subdirectory such as `"agent-run-001"`. Do not pass absolute
paths or paths containing `..`.

Adapter JSON is stale:

Rebuild and re-emit adapters:

```bash
corepack pnpm run build
node packages/mcp/dist/bin.js emit-adapters --out ./tools
```

Validation repair keeps changing unrelated fields:

Use the `repair_kavio_json` prompt and pass the exact `errors` array returned by
`validate_composition`.

Both `plan_render` and `render` accept `encoder` set to `software` or `videotoolbox`. Explicit hardware requests require a compatible macOS MP4 or MOV preset. The plan checks platform and codec, and execution opens the device. Composition inspection includes `nativeRender` with preflight status and a failing path when applicable. File access, device availability and font coverage require runtime checks.

`create_video_proxy` accepts an absolute local `source`, a simple `filename` ending in .mp4 and optional `maxEdge`. It creates a new file under renders. Relative source paths, network URLs and path separators in the filename are rejected. To create [adaptive editing copies](preview.md#generate-adaptive-editing-copies), supply a simple `directory` name and optional `maxEdges` in place of the single-file options. The result includes a variant manifest.

The render tool accepts `html`, `htmlAssets` and [`htmlBlocks`](html-blocks.md) for [static browser imports](rendering.md#static-html-and-native-video), or `renderMode: "native"` with `decoder: "videotoolbox"` for supported macOS H.264 inputs and [eligible HEVC device surfaces](../native/metal/zero-copy.md). On macOS, VideoToolbox accepts subject crop and [buffered reverse playback](render-backend-capabilities.md#reverse-video). Reverse requires the standalone decoder. Selecting zero-copy video input explicitly rejects reverse before rendering. The separate `create_video_proxy` tool produces a smaller MP4 without replacing the original.

## Inspection and frame edits

Use `inspect_html` with a document, local HTML path and optional sample frames. Use `inspect_video_frame` with an absolute local source path and zero-based frame, optionally requesting a histogram. Use `inspect_audio_loudness` with an absolute local source for integrated loudness, range, true peak, duration and silence status. The MCP response omits local binary diagnostics.

The edit tools accept the [shared edit operations](agent-edits.md), including source insert, overwrite, extract and frame trims. Planning checks the expanded revision against project, frame and transcript budgets before compiling it.

### Per-export backend inspection

`inspect_composition` includes `renderBackends` for the default props. Each
resolved preset reports its dimensions, direct and native support, and automatic
routing reason. Use `plan_render` with actual props for a specific job. Native
PNG still plans include a half-open `frameWindow` and raw RGB pipe arguments.
PNG sequence plans target a numbered directory. A browser PNG with footage
includes FFmpeg assembly arguments, while pure browser graphics need no encoder.

See [resuming a native CPU export](native-checkpoints.md) for opt-in range reuse, limits and cache storage.
