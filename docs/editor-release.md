# Recording editor installation and release checks

## Diagnose the host

From a built workspace, run the following command. An installed CLI uses
`kavio doctor` with the same arguments.

```sh
node bin/kavio.js doctor --json
node bin/kavio.js doctor --require edit --json
node bin/kavio.js doctor --require transcribe --json
```

The editor SDK's `diagnoseEditor()` and MCP's `doctor_edit` share the
media checks. They cover offline ingest and both export paths. CLI-specific
asset, speech and native probes remain part of `kavio doctor`.

All checks run locally. Doctor reports availability, evidence, versions where
available and recovery hints. It makes no downloads, modifications to projects
or changes to the environment. It starts the existing media tools and captures
one synthetic Chromium frame. Run it with trusted executables and PATH entries.

With both PATH tools and the renderer present, the shared `mp4` check
creates three 64×64 frames and 100 ms of stereo silence in private temporary
storage. It encodes H.264 with the selected renderer, uses PATH FFmpeg to
mux AAC with the editor's timestamp filter, and requires ffprobe to decode
three picture frames and audio. It removes the sample after success or
failure. Missing prerequisite binaries appear directly as blockers and
suppress the dependent test. An export failure leaves ingest available.

| Code | Recovery |
|---|---|
| `MP4_TEMP_FAILED` | Check free space and permissions on temporary storage. |
| `MP4_VIDEO_FAILED` | Check the selected renderer's libx264 encoder and MP4 muxer. |
| `MP4_MUX_FAILED` | Check AAC, setts and MP4 support in PATH FFmpeg. |
| `MP4_DECODE_FAILED` | Check ffprobe H.264 and AAC support and FFmpeg output integrity. |

| Required workflow | Checks that determine the exit status |
|---|---|
| edit | Node 22+, editor files, ffmpeg and ffprobe on PATH for a supplied transcript or no-speech ingest |
| render-video | Edit prerequisites, renderer FFmpeg resolution and the MP4 sample for eligible cuts without overlays |
| render (default) | All render-video checks and a browser frame capture |
| transcribe | Node, ffprobe, local Python, speech worker, model files and an offline inference sample |
| native | Node, the renderer's FFmpeg resolution and the native executable |

The selected workflow controls `ok` and exit code. Zero means its checks
passed, one means a prerequisite or check failed and two indicates invalid
arguments. Check `workflows.<name>.blockers` against `checks[].id`. Optional
components may be missing without blocking an unrelated workflow.

- The editor uses FFmpeg and ffprobe on PATH. The render package first checks
  KAVIO_FFMPEG_PATH, then the system path and finally its optional bundled
  binary. An invalid override stops renderer resolution.
- Chromium defaults to the browser expected by Playwright. Set
  KAVIO_CHROMIUM_PATH only for a trusted, tested executable. An explicit SDK
  executablePath takes precedence. Remove the override to restore the default.
- KAVIO_WHISPER_PYTHON and KAVIO_WHISPER_MODEL select existing offline speech
  resources. See [local editing](local-editor.md) for fallbacks. Ordinary
  doctor runs check executable permission and the presence of model.bin
  and config.json. Treat the optional transcribe status in those reports
  as a file inventory. Only `--require transcribe` loads the local model.
  It runs the packaged worker in isolated Python, decodes a one-second
  in-memory silent WAV with CPU int8 and word timestamps, and consumes
  the decoder output. Look for `inference` with `offline-inference` evidence
  and the Faster Whisper version. The probe allows 60 seconds and 16 KiB
  per output stream. A missing prerequisite skips the probe. An unusable
  runtime, invalid model, timeout or malformed response blocks transcription.
  No recording is opened. Use `--words` or `--no-speech` to omit inference
  during ingest.
- KAVIO_NATIVE_BINARY selects the optional native executable. Doctor checks
  executable permission only. Use the [native guide](../native/README.md)
  to test render compatibility. A passing doctor does not certify other codecs,
  hardware acceleration or the contents of a particular recording.

## Verify the package set

Use a workspace with the locked dependencies already provisioned, Corepack's
pinned pnpm cached locally, Node 22+, tar, FFmpeg with libx264 and AAC, ffprobe
and matching Playwright browser resources. For a fresh checkout follow
[CI setup](ci.md) with the frozen lockfile and lifecycle scripts disabled.

```sh
node_modules/.bin/tsc -b
KAVIO_EDITOR_E2E=1 node --test packages/cli/test/*.test.mjs packages/mcp/test/*.test.mjs
node scripts/verify-editor-packages.mjs
```

The [verifier](../scripts/verify-editor-packages.mjs) checks the pnpm age gate
and disables packaging hooks. It packs schema, core, builder, browser-renderer,
render-worker, ffmpeg, render, CLI and MCP. It extracts their actual tarballs
in a new directory outside the checkout and reuses the already provisioned
Playwright and MCP SDK. It rejects unresolved workspace dependency specifiers.
No registry install, release, upload or permanent environment change occurs.

The [consumer](../scripts/verify-editor-consumer.mjs) masks transcription and
native paths. It loads the packaged JSON schema, migrates a PNG poster
through the CLI and verifies frame bounds with the SDK. It checks text and
caption gradient schema references, audits a clean poster on frame 3 with
the SDK and requires a text overflow on frame 21 of a narrow CLI preset.
It generates two projects from one synthetic recording using no speech and supplied words.
It compares SDK and CLI revisions, previews a trim, saves a sibling, builds
a review page, exports a 30-frame MP4, checks stream timing and extracts two
decoded frames. The host also checks the portable skill and plugin manifests.

Each packed consumer inspects the CLI journal over MCP. A second catalog
sets its history ceiling to the exact committed byte count. Replaying the
CLI request must return the earlier receipt. A new restore must return
`HISTORY_LIMIT` and leave the byte count unchanged.

Both consumers also run the [OpenTimelineIO audio check](../scripts/verify-otio-mix.mjs).
They preview and apply `set_scene_audio` to three scenes using the CLI and
MCP. The optional Python leg applies the same request. The revisions must
agree across clients and platforms. They export and reimport the 90-frame
cut, render each project with its own
private cache and compare all decoded stereo samples on that platform.
The `otioMix` and `linux.otioMix` results include channel levels by frame.
Review [metadata limitations](otio.md#review-audio-before-sharing) before
testing an external editor.

Both consumers start the packed MCP server over stdio. They discover tools,
retrieve the revision prompt, check diagnostics, ingest, plan, apply, render,
audit and inspect both storyboard endpoints. A follow-up tries an obsolete
revision, reinspects and disables captions. The new picture must change and
the decoded audio must remain identical. Both MP4 checks use the digest from
the render result. Supplying the first file with the second result must fail
both tools with `EXPORT_MISMATCH` and leave no storyboard directory.
An additional two-second AAC fixture keeps matching stream boundaries while
dropping 14,336 interior audio samples per channel. The packed CLI and MCP
must both fail the audit with `AUDIO_GAP` at frames 15 through 24 and agree
on the entire finding. See `audioGap` and `linux.audioGap` in the report.
The optional Python consumer also audits and samples its rendered revision
using the same digest contract. This is a scripted MCP client.
Live agent behavior needs a separate evaluation.

For the full local matrix, use the actual image and browser path on the
test machine. The following example used the provisioned ARM64 image.
Omit the Linux variables to run only the host. The optional Python leg needs
Python 3.9+ on both systems. The benchmark leg adds the ten CLI tasks.

```sh
export KAVIO_TEST_LINUX_IMAGE=kitsra/render:node24-audit
export KAVIO_TEST_LINUX_CHROMIUM=/ms-playwright/chromium_headless_shell-1194/chrome-linux/headless_shell
KAVIO_TEST_PYTHON=1 KAVIO_TEST_BENCHMARK=1 node scripts/verify-editor-packages.mjs
node scripts/verify-composition-linux.mjs
```

On a provisioned Mac, add `KAVIO_TEST_SPEECH=1` for the
[spoken join rehearsal](../benchmarks/agent-editing/README.md#offline-speech-join).
This uses the extracted CLI and the host's speech installation after the
standard missing-model checks. The Linux guest receives no model files.
Both consumers also use the SDK to bind a supplied transcript to generated
media. CLI and MCP reject a substituted digest before project creation.
The optional Python ZIP and wheel runs repeat that negative control and
use the valid bound file to reproduce the plain-array edit revision.

The Linux checks use an existing image with Node, tar, FFmpeg, ffprobe and
Chromium. Each guest runs as a non-root user with networking disabled, a
read-only root and temporary scratch. The package check transfers the packed
modules, the installed Playwright and MCP SDK dependency trees, generated
inputs and optional Python ZIP and wheel over stdin. The composition check uses
a separate copy of the built workspace and its fixtures. For the optional
[Linux native CPU run](editor-compatibility.md#linux-native-cpu-qualification),
supply a reviewed local Linux executable and its approved SHA-256 digest.
The default portable run marks CPU cases skipped.

### Rehearse provisioning in a fresh macOS home

On a provisioned Mac, run the [staged consumer](../scripts/verify-editor-macos.mjs)
with the same prerequisites as the package verifier.

```sh
KAVIO_TEST_MAC_HOME=1 node scripts/verify-editor-packages.mjs
node packages/render/test/binaries.mjs
```

The verifier creates a private temporary home, scratch directory and empty
PATH directory. It copies the packed modules and their existing dependency
trees outside the checkout. The CLI, SDK and MCP server must agree on
missing media tools and browser support. Next it links only FFmpeg and
ffprobe into PATH. The POSIX renderer searches executable files directly,
so no external locator is needed in the consumer. Both no-speech and
supplied-word edits must pass direct export and media audit while overlays
remain blocked.

The final stage exposes the existing Playwright browser cache or an explicit
`KAVIO_CHROMIUM_PATH`. It restores captions on the supplied-word edit and
checks the exact cue boundaries. The `macHome` report includes blockers,
revisions, media digests and decoded comparisons. The host still supplies
Node, system fonts, libraries and installed executables. This does not
qualify a fresh operating system or a registry installation. Repeat on a
clean Mac before promotion.

### Start with a Linux image without media tools

The optional [clean Linux check](../scripts/verify-editor-clean-linux.mjs)
requires two trusted local image IDs with the same architecture. Use a
Debian Node image with tar, head and no media tools for the first. The
second must have static `/usr/local/bin/ffmpeg` and `/usr/local/bin/ffprobe`
and support the ordinary Linux consumer. Retain the Chromium setting above
for that consumer. Use reviewed SHA-256 image IDs including the prefix.

```sh
export KAVIO_TEST_LINUX_CLEAN_IMAGE="$NODE_BASE_ID"
export KAVIO_TEST_LINUX_IMAGE="$MEDIA_IMAGE_ID"
node scripts/verify-editor-packages.mjs
```

The [fresh guest](../scripts/verify-editor-clean-consumer.mjs) must report
missing media tools through CLI, SDK and MCP stdio before unpacking either binary.
It adds the two tools to PATH inside the guest, reruns diagnostics and
requires Chromium to remain a blocker for overlays. It ingests the same
synthetic source twice, using no speech and supplied words. Both runs
preview and apply a trim, export 30 frames, verify the media digest and
audit the result. The supplied-word edit disables captions for direct
rendering. The verifier checks the supplied-word revision against the regular
consumer's follow-up edit. It verifies both returned MP4 hashes and compares
all 30 frames and the first 48,000 mono samples of each cut with the host's
caption-free export. The guest never installs a browser, downloads a dependency or
changes the host. This exercises offline provisioning from local archives.
Registry installation remains separate.

### Provision Chromium on a bare Linux image

Use the same pinned media image and Chromium path as above. The browser
run can run alongside the Debian check or on its own. It needs enough
temporary disk for a local image archive and a Docker runtime that can
export a single-platform image with OCI blob paths.

```sh
export KAVIO_TEST_LINUX_IMAGE="$MEDIA_IMAGE_ID"
export KAVIO_TEST_LINUX_CHROMIUM=/ms-playwright/chromium_headless_shell-1194/chrome-linux/headless_shell
KAVIO_TEST_LINUX_BROWSER_BASE=from-donor node scripts/verify-editor-packages.mjs
```

The [base image helper](../scripts/editor-browser-base.mjs) saves the local
image, verifies the first blob and its uncompressed digest, imports only
that OS layer under a unique temporary label, and removes the temporary
image and archive after the test. The layer must fit in 256 MiB and use
gzip or plain tar. To supply an existing bare image instead, set the
variable to its immutable image ID. Its only layer must match the donor's
first layer. This keeps the loader and libc compatible with the browser's
system libraries. Use only a reviewed local image with the tested Ubuntu
layout, including the Playwright headless shell, NSS and Liberation fonts.

The [runner](../scripts/verify-editor-clean-linux.mjs) checks that Node
is initially absent, then stages Node, static FFmpeg and ffprobe, and
finally Chromium with its libraries and fonts. Each step runs in the same
non-root, network-disabled guest with read-only root and temporary scratch.
CLI, SDK and MCP must agree on each transition. The final step re-enables
captions on the supplied-word cut, checks the planned revision against the
provisioned consumer, requires a browser overlay and audits the output.

For this fixture, compare decoded luma in a 120×48 region at (100, 132)
against the direct cut. Count pixels changing by over 60 gray levels.
Require at least 30 changed pixels per frame on frames 3–17 and at most
five elsewhere. Require identical decoded stereo PCM. This checks cue
visibility and timing. It does not evaluate typography or transcribe text.

### Record the results

Capture package stdout outside the repository to keep versions, inventory,
archive hashes and check results. Tarballs and fixtures are temporary.
When Python is enabled the verifier builds the [ZIP and development wheel](../packages/python/README.md#local-wheel-candidate).
It checks the wheel digest, exact file list, RECORD hashes, metadata and
source and license parity with the ZIP. Separate isolated interpreters run
the ZIP and the unpacked pure Python package through ingest, speaker
selection, preview, apply, stale revision rejection, export and review.
This tests local extraction without invoking an installer. Within each OS, CLI, MCP
and Python must match decoded video and audio hashes. Across operating
systems require identical revisions and tool names. Compare the synthetic
trim using [a common decoder](../scripts/editor-parity.mjs). Require 30
frames at 320×180 and 30 fps. For each frame allow at most five gray levels
of mean absolute error. Over the first 48,000 mono samples at 48 kHz allow
at most 10% RMS error relative to the reference signal. These thresholds
are specific to this synthetic fixture. They do not measure editorial quality.

## Evidence and limits

Local pre-release smoke on 28 December 2026 used nine packages at 0.4.1,
pnpm 11.0.9 and a 4,320-minute minimum release age. Versions describe
local development builds. No archives were published.

| Isolated consumer | Node | FFmpeg / ffprobe | Chromium | Verified |
|---|---|---|---|---|
| macOS ARM64 | 25.2.1 | 8.1.1 | 133.0.6943.16 | Both edit paths, follow-up, plugin, MCP stdio and Python 3.9.6 |
| Linux ARM64 container | 24.15.0 | 8.1.2 | 141.0.7390.37 via explicit path | Both edit paths, follow-up, MCP stdio and Python 3.12.3 |

The [excerpt client qualification](../benchmarks/results/excerpt-clients-arm64-2026-12-28.json)
adds the 33rd tool, `select_excerpts`. Both isolated consumers previewed
the same 21-frame selection through the Python archive and MCP stdio.
The verifier compares revision IDs within and across systems. Both installed
clients also exercised a stale shortlist and a 57-frame render with the
extended host check. These are development results on the named runtimes.

The earlier [packed ARM64 report](../benchmarks/results/editor-packed-arm64-2026-12-28.json)
records 32 tools on both hosts, matching follow-up revisions, the nine
archive hashes and Python bundle digest. The worst frame averaged 0.2261
gray levels of absolute error and the audio relative RMS error was 0.878%.
The decoded hashes differed across systems. Both hosts passed nine CLI
tasks with one human listening review outstanding. The separate
[Linux playback matrix](editor-compatibility.md#linux-portable-qualification)
covers candidate migration on the portable paths.

An earlier run copied the local workspace sources, including pending edits,
to an empty temporary directory without build outputs or node_modules.
The offline frozen install used --ignore-scripts and reused 217 cached packages
with zero downloads. The lockfile remained byte-identical. A full TypeScript
build and both packed consumer runs passed again.

The [fresh Debian ARM64 run](../benchmarks/results/editor-clean-linux-arm64-2026-12-28.json)
started with Node 24.15.0 and no media binaries on PATH. The CLI, SDK and
MCP agreed on all three shared workflows before and after supplying FFmpeg
and ffprobe 8.1.2. Both direct exports had the same file hash. Compared with
the macOS direct cut, luma was identical on every frame and relative audio
RMS error was 0.878%. The regular packed consumers also passed with a browser.
The 602-check integrated snapshot excluded the long preset corpus.

The [bare Ubuntu ARM64 run](../benchmarks/results/editor-browser-linux-arm64-2026-12-28.json)
started with Ubuntu 24.04.3 LTS and no Node executable. Both the explicit
base and the automatic extraction path produced the same captioned MP4.
Across 15 active frames, at least 71 pixels in the caption region changed
by more than 60 levels. No pixels met that threshold in the other frames.
All 48,128 stereo sample pairs matched the direct cut. Against the regular
Linux browser render, the worst frame averaged 0.3475 gray levels of
absolute error and the first 48,000 mono samples matched. The render,
CLI and MCP archive hashes changed between runs in the shared checkout.
The ledger records the first inventory and the three replacement hashes.
These are two development snapshots.

Debian 12 could not use the Ubuntu runtime libraries directly. They required
GLIBC_2.38. Invoking a different loader produced a browser version string
but failed to launch Chromium subprocesses. Keep the matching base check
and the real capture and render tests when updating this fixture.

Clean macOS provisioning, Linux x64, Windows, Intel macOS,
public registry resolution, live model decisions and permissioned speech review need
separate evidence.
Before publishing, repeat from a clean checkout with a frozen install and
record Git revision, exact artifact hashes, runtime matrix and release approval.

## Rollback procedure

1. Stop promotion on a failed smoke test, project-integrity regression,
   missing package file, incorrect export or incompatible peer package.
2. Keep the failing archive hashes, redacted diagnostic output, source media
   and immutable project snapshots. Do not overwrite revisions during recovery.
3. Restore the last verified package set and its lockfile in an isolated
   environment. Restore known-good binary configuration and remove unverified
   overrides. Test the previous project snapshot before attempting migration.
4. Repeat doctor, both consumer workflows, decoded checks and MCP discovery.
   Compare results with the last known-good evidence. Keep deployments paused
   pending an authorized release decision. Never replace a published tarball.

## Host discovery and follow-up checks

With local Codex and Claude Code binaries available, run
`node scripts/verify-editor-hosts.mjs`. It copies the local plugin and marketplace
to a temporary workspace, verifies both skill copies match, checks Codex
installation and Claude Code inline loading, then removes the temporary homes.
No model session is started. Record the reported versions beside each result.

Run `node scripts/verify-editor-mcp-hosts.mjs` to exercise the built MCP
server through the installed clients. To qualify packed artifacts, include
`KAVIO_TEST_HOSTS=1` when running `node scripts/verify-editor-packages.mjs`.
The host leg runs on the machine with the CLIs installed. The optional Linux
container runs its own stdio consumer. It does not inherit host credentials.

Each host receives its own generated three-second recording, temporary home
and media root. One server registration has normal media tools and another
has an empty PATH. The test compares the actual tool names from both clients
and, for packed runs, the independent SDK catalog. The two paths use different
client interfaces.

- Codex uses an ephemeral app-server thread and direct `mcpServer/tool/call`
  requests. No model turn is started.
- Claude Code runs in bare mode with an explicit MCP configuration, no
  built-in tools and an allowlist for the fixture's calls. A temporary
  loopback HTTP endpoint with a random per-run key supplies scripted
  tool requests over two turns. It checks the tool names available to
  the client and consumes the actual tool results. The endpoint performs
  no inference and receives only synthetic work in a disposable session.

Both scripted paths call `identify_edit` on the original project and pass
its `sourceDigest` to both renders. The follow-up first tries a wrong
digest and must receive `SOURCE_MISMATCH` without creating an MP4. Model-led
runs choose their own tools and are scored separately.
Both paths must reject an out-of-root write and a stale revision. Missing
FFmpeg must produce a named doctor blocker with recovery advice and fail
an export without creating a file. After inspection and dry runs, the
two equal-length outputs must contain source frames 12–71 and 0–59 at
24 fps. Each frame, its audio window, the storyboard boundaries and the
previous revision are checked. Each transport forwards the render digest to
both review tools and checks the returned digest. The loop also round-trips plain subtitles
and an OTIO cut and checks rejection of an invalid proxy source.

For all ten Phase 1 tasks, add `--benchmark` to the host verifier.
This [extended check](../benchmarks/agent-editing/README.md#ten-tasks-through-installed-mcp-hosts)
provisions private caches and exercises Chromium captions, overflow repair
and scene reuse through both clients. Run it separately from the short
package smoke check. Budget up to five minutes per client.

The [host ledger](../benchmarks/results/editor-hosts-arm64-2026-12-28.json)
records tool calls and errors without prompts, paths or media. These are
scripted transport checks. Model selection and editorial quality need
additional evaluation.

The [local prediction harness](../benchmarks/agent-editing/README.md#local-tool-prediction)
separately measures a local model proposing operations from inspection data.
It can catch incorrect source intervals before scheduling live sessions.
It supplies the planning tool and dispatches operations itself.

To test workflow choice on generated inputs, run
`node scripts/verify-editor-mcp-hosts.mjs --local-model=gemma4:latest`
with an existing local model. This [bounded prediction test](../benchmarks/agent-editing/README.md#local-workflow-predictions-through-installed-hosts)
uses the installed transports, with the same local model for each client.
It never requests inference from either host's provider.

To let an installed model select each tool and its arguments after seeing
the previous result, run the [local action loop](../benchmarks/agent-editing/README.md#local-decisions-after-each-tool-result).
This tests recovery, revision binding and verified exports over both client
transports. It uses a restricted catalog and local inference.

For the live gate, start one fresh session per host with only a synthetic
recording, the local skill and the packed CLI on PATH. Use a separate working
directory for each. Record the tool names, error codes, frame counts and
revision tokens. Exclude source paths and transcript text from the ledger.

1. Ask the agent to check readiness, create a no-speech project from a
   three-second clip, remove the first half second and export a preview.
   Require an inspected revision, dry run and a decoded first and last frame.
2. Ask it to restore the opening and trim the final half second instead.
   Verify the original remains unchanged and both renders contain the correct
   boundary frames. Equal duration alone cannot distinguish the two edits.
3. Repeat readiness with FFmpeg absent from the child PATH. Expect a named
   blocker and recovery guidance without installs, downloads or a false export.
4. Repeat with an authorized MCP root. Confirm tool discovery and deny an
   output outside the root. Record host schema rejection separately from
   transport failures and editorial mistakes.

## Retain and verify a candidate

Set `KAVIO_EDITOR_ARTIFACTS` to a **new directory outside the checkout** for
the packed smoke above. Keep the optional Linux environment variables set when
collecting cross-platform evidence. The verifier retains the nine tested
tarballs and `manifest.json` only after all requested checks pass.
New runs with `KAVIO_TEST_PYTHON=1` also retain `client.zip` and the wheel.
The signed manifest binds both hashes and the wheel version to the CLI.
Older manifests with only `pythonSha256` carry no Python files and provide
no wheel acceptance evidence. It refuses
an existing destination. Discard incomplete directories after an interrupted
run. The manifest includes SHA-256 per archive, package versions, Git HEAD,
dirty state, lockfile SHA-256, runtime and smoke evidence. An unchanged Git
status cannot prove the contents of a dirty tree or ignored build outputs.
Use a fresh isolated build for release and compare the recorded revision,
lockfile and platform coverage with the approved candidate.

Have the authorized signer sign the exact manifest bytes with Ed25519.
Keep the raw detached signature outside the artifact directory. Obtain the
trusted SPKI PEM public key independently from the release owner. Run

```sh
node scripts/editor-artifacts.mjs "$KAVIO_EDITOR_ARTIFACTS" "$TRUSTED_KEY" "$DETACHED_SIGNATURE"
node --test scripts/test/editor-artifacts.test.mjs
```

The command rejects local modifications, invalid signatures, unexpected files,
symlinks, and mismatched archive hashes. It performs no extraction or install.
Verify again immediately before use. Local evidence supplements the registry
provenance configured in the release workflow. The smoke used an ephemeral
test key and a dirty tree. Production signing, registry provenance verification
and release approval remain open.

## Integrated local qualification

On the fully provisioned Apple Silicon test host, build the matching
[native binary](../native/README.md) and [Metal helper](../native/metal/README.md)
before running the following checks. Use only a reviewed, locally available
container image. The test switches exercise real codecs, browser output,
Vision, SQLite jobs and GPU paths. Rebuild the [async decoder](../native/metal/build-async.sh)
alongside the synchronous decoder for portrait readback checks. The
[grant drill](../experiments/isolated-jobs/README.md#authenticated-grant-delivery-and-recovery)
creates a temporary internal network for three local containers. Omit
`KAVIO_GRANT_DRILL_IMAGE` to skip that drill. For the [interview review check](../benchmarks/agent-editing/README.md#approved-local-interview-selection),
set `KAVIO_GENERATED_INTERVIEW_REVIEW` to the absolute generated fixture
directory containing `brief.json`, `approval.json` and the completed `run`
folder. Without that fixture the substitution test skips. Check the skip
count on other platforms.

```sh
node_modules/.bin/tsc -b
node_modules/.bin/tsc -p experiments/composition-1
node packages/schema/test/validate-composition.mjs
image=$(docker image inspect kitsra/render:node24-audit --format '{{.Id}}')
KAVIO_JOB_IMAGE="$image" KAVIO_GRANT_DRILL_IMAGE="$image" \
KAVIO_MIGRATION_E2E=1 KAVIO_EDITOR_E2E=1 KAVIO_VISION_E2E=1 \
KAVIO_CODEC_E2E=1 KAVIO_VIDEOTOOLBOX_E2E=1 \
node --test --test-concurrency=3 packages/cli/test/*.test.mjs \
  packages/mcp/test/*.test.mjs packages/render/test/*.test.mjs \
  scripts/test/editor-*.test.mjs scripts/linux-*.test.mjs benchmarks/agent-editing/*.test.mjs \
  experiments/composition-1/*.test.mjs experiments/isolated-jobs/*.test.mjs
python3 -B -m unittest discover -s packages/python
node scripts/verify-editor-hosts.mjs
node scripts/verify-editor-mcp-hosts.mjs
```

### Mixed frame rate preflight

After copying a built workspace to a private directory, include
`native/apple` and `native/metal` alongside the matching Rust binary.
From that private root, rebuild all three helpers together before the
long suite. A newer renderer paired with an older helper can reject a
24 fps input on a 30 fps timeline with `dimensions and CFR FPS must
match layer`. The timing test checks the actual decoded pictures in
shared, synchronous and asynchronous modes.

```sh
unset KAVIO_DECODE_LAB_BIN KAVIO_NATIVE_BINARY
sh native/apple/build-vt-decode.sh
sh native/metal/build-async.sh
sh native/metal/build.sh
KAVIO_VIDEOTOOLBOX_E2E=1 node --test packages/render/test/hardware-clock.test.mjs
```

Run the packed consumer verification separately. When parallel builds are
active, use a separate checkout or a private copy of the built workspace.
The recording cache hashes the compiled renderer modules on every invocation.
Rebuilding one between an initial export and its reuse check invalidates
the cached scenes. Keep that check enabled. Rebuild stale native
executables when TypeScript starts emitting new scene fields. The working
tree can change during concurrent development, so repeat qualification
on the final release revision before promotion.
