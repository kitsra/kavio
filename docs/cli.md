# CLI Reference

The Kavio CLI lives in `@kitsra/kavio-cli`. In this repository, run it from the built
workspace:

```bash
corepack pnpm run build
node packages/cli/dist/index.js --help
```

When published, the binary name is expected to be `kavio`.

## Local editing

Run [kavio doctor](editor-release.md) before ingest or export to identify missing local prerequisites.

Use [audit, audit-media and storyboard](quality-audit.md) to check layout, stream timing and decoded frames.

Use [edit-inspect and edit-apply](agent-edits.md) to preview a batch of operations and save a new edit revision.

See [Edit a local recording](local-editor.md) for multi-source edits, offline speech, transcript and waveform cuts, keyframed motion layers, live captions, cached rendering and cache pruning. Run `kavio edit --help` for flags.

## Commands

```text
kavio --help
kavio [--json] validate <file>
kavio [--json] inspect <file>
kavio [--json] migrate <file>
kavio [--json] preview <file>
kavio [--json] presets [preset-id]
kavio [--json] render <file> [render options]
```

`render` supports opaque `mp4`, `webm`, and `mov` exports. It requires the
optional Playwright Chromium browser and FFmpeg binary for real video output.
Install render binaries explicitly when you want local renders:

```bash
corepack pnpm run install:render-binaries
```

## validate

Validates a Kavio JSON composition.

```bash
node packages/cli/dist/index.js validate examples/basic-json/composition.json
```

Exit behavior:

- `0` when the file is valid.
- Non-zero when the file cannot be read, cannot be parsed, or fails validation.

JSON output:

```bash
node packages/cli/dist/index.js --json validate examples/basic-json/composition.json
```

The JSON response includes `ok`, `file`, `version`, and a structured `errors`
array.

## inspect

Prints a composition summary.

```bash
node packages/cli/dist/index.js inspect examples/basic-json/composition.json
```

The summary includes:

- Composition dimensions, FPS, duration in frames, and duration in seconds.
- Prop count.
- Asset count and asset-type breakdown.
- Layer count and layer-type breakdown.
- Mask count, asset-backed mask references, procedural mask seeds, and
  declared mask resolutions.
- Track count, clip count, and concrete transition overlap windows.
- Audio count.
- Export preset count and names.

Use `--json` for machine-readable summaries in CI and repair loops.

## presets

Lists social media export presets, or prints one copy/pasteable export preset
object for raw JSON editing.

```bash
node packages/cli/dist/index.js presets
node packages/cli/dist/index.js presets instagram-reels
node packages/cli/dist/index.js --json presets youtube-shorts
```

Paste a single-preset response into a composition's `exports` array, then render
by name:

```bash
node packages/cli/dist/index.js render composition.json --export youtube-shorts-9x16
```

## migrate

Writes a latest-schema JSON document to stdout.

```bash
node packages/cli/dist/index.js migrate examples/basic-json/composition.json
```

Schema `0.1` currently has only a no-op `0.1 -> 0.1` migration path. Unsupported
versions fail clearly instead of guessing.

## preview

Starts a local browser preview server for a valid composition.

```bash
node packages/cli/dist/index.js preview examples/basic-json/composition.json
```

The command prints:

- The local preview URL.
- The composition file path.
- Whether the built browser renderer was loaded.

The preview server keeps running until stopped with `Ctrl+C`.

## render

Renders a composition through browser frame capture and FFmpeg:

```bash
node packages/cli/dist/index.js render examples/basic-json/composition.json
```

Useful options:

- `--export <name>` renders one named export preset.
- `--all-exports` renders every export preset, which is also the default when
  `--export` is omitted.
- `--batch <file.json>` renders prop rows times selected presets.
- `--props <file.json>` renders one prop set.
- `--out <dir>` changes the output directory.
- `--concurrency <n>` renders multiple jobs in parallel.
- `--capture-parallelism <n>` sets the positive integer number of concurrent
  browser capture pages within each job. It defaults to `min(4, cores - 1)`.
- `--codec h264|hevc|av1|vp9|prores` overrides the codec on each selected export
  for this render. The CLI also accepts `h265` for `hevc`. Use `--export` to target
  one compatible preset when a document contains multiple formats.
- `--encoder software|videotoolbox` defaults to software. On macOS, select
  [VideoToolbox](hardware-encoding.md) for hardware H.264 or HEVC. The encoder
  flag also works with `edit-render`.
- `--render-mode <mode>` accepts `auto`, `browser-overlay`, `ffmpeg-direct`, or `native`.
  `auto` checks FFmpeg-direct first, then native if KAVIO_NATIVE_BINARY is set,
  then browser-overlay.
  See [render modes](rendering.md#render-modes) for supported image sequences,
  transitions and shapes. The experimental [native renderer](../native/README.md)
  requires a separate executable.
- `--compositor cpu|metal|prefer-metal` selects the compositor for `--render-mode native`. CPU is the default. Metal is required with `metal`. Only `prefer-metal` allows CPU fallback. See [Metal setup and fallback](../native/metal/README.md).
- `--decoder videotoolbox` requires native rendering and the [macOS helper](../native/apple/README.md).
  The default software decoder supports a wider range of inputs.
- `--html title.html` replaces browser visuals with a [static HTML composition](rendering.md#static-html-and-native-video).
  Use `--html-assets files.json` for a map of local assets.
- `kavio proxy original.mov --out preview.webm --input-color srgb-bt601` labels a known [untagged SDR source](preview.md#color-interpretation-for-untagged-sdr-footage) on the proxy only.
- `kavio proxy original.mov --out variants --edges 320,640,960 --format webm` creates VP8 editing copies and a local manifest.
- `kavio proxy original.mp4 --out preview.mp4 --max-edge 960` creates a [preview copy](preview.md#editing-proxies).
  Existing files are never replaced.

For an MP4 preset named `clip`, the following commands request software AV1
and hardware H.265 respectively. Each writes to its own directory.

```sh
kavio render composition.json --export clip --codec av1 --out renders/av1
kavio render composition.json --export clip --codec hevc --encoder videotoolbox --out renders/hevc
```

JSON render outputs include the resolved `renderMode`; text output prints it
beside each completed output path.

PNG sequences write a new directory of numbered frames. A PNG still selects
the zero-based preset `frame` (default 0). Both support browser capture with
alpha or experimental opaque native rendering with CPU or Metal. Browser
exports containing footage use FFmpeg for composition. GIF and transparent
WebM/MOV use the browser path. See [image export](rendering.md#png-sequences).

`--json inspect` includes `summary.renderBackends.presets` with FFmpeg-direct
and native eligibility plus the automatic route for each resolved preset.
Check `renderBackends.errors` if default props cannot be resolved.

## JSON Mode

Place `--json` before the command:

```bash
node packages/cli/dist/index.js --json inspect examples/basic-json/composition.json
```

JSON mode is intended for CI, AI repair loops, and editor integrations.

## Errors

CLI errors use the same shape as schema errors:

```json
{
  "code": "CLI_FILE_READ_FAILED",
  "severity": "error",
  "message": "Failed to read file: ...",
  "path": "/absolute/path",
  "stage": "io",
  "hint": "Check that the path exists and is readable.",
  "retryable": false
}
```

Use [video scopes](scopes.md) to inspect one frame of a local export.

## Local inspection

```sh
kavio inspect project.json --html title.html --export landscape --json
kavio audit project.json --export landscape --inset 24 --json
kavio scopes clip.mp4 --frame 30 --out scopes.html --json
kavio loudness clip.mp4 --json
```

See [HTML sampling](rendering.md#html-inspection), [export layout audits](quality-audit.md), [video scopes](scopes.md) and [audio measurements](audio-analysis.md). These commands read local inputs and leave the source files untouched.

See [resuming a native CPU export](native-checkpoints.md) for opt-in range reuse, limits and cache storage.
