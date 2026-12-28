# Compatibility policy and 1.0 release gates

The recording project, compiled composition, plugin contract and npm package
use independent versions. Read the document type before selecting a reader.

| Surface | Current contract | Upgrade and rollback |
|---|---|---|
| Recording project | Numeric 1 or 2. Source times in seconds, scenes in playback order. | Use `migrateEdit` from `@kitsra/kavio-render/editor`. Save a sibling next to the original. |
| Composition | String `"0.1"` and [published schema source](../packages/schema/schema/kavio-0.1.schema.json). | CLI migrate validates that version. No 1.0 writer is enabled. Keep the original with its pinned renderer. |
| Effects | [API 1](../examples/effect-plugins/README.md) with an exact preset ID and revision. | Archive expanded composition JSON. Reapply from the clean original to change a preset. |
| Interchange | [Single video track and plain subtitle cues](editor-interchange.md). | Preserve source material and check reported losses before accepting a new edit. |

Recording migration deep-copies valid v2 input. For v1 it moves the source
path, duration and audio flag into a single recording at offset zero, assigns
source index zero to every scene and preserves the project duration. It keeps
word times, markers, scene IDs and repeated uses of the same recording.
Reinspect the returned snapshot to obtain its revision before applying
operations. Existing revision-bound requests must fail after conversion.
Never rewrite an existing history journal. Reopen the original to roll back.
Run `node --test packages/cli/test/editor-migrate.test.mjs` for the
compiled-playback fixture, idempotence and rejection cases.

## Proposed composition 1.0 acceptance

1. Freeze a named JSON schema, TypeScript definitions, runtime validator
   and fixture corpus together. Pin defaults, timing and rounding, color
   interpretation, audio offsets, effect ordering and relative asset rules.
2. Keep the 0.1 reader available. Require a validated, explicit conversion
   from every supported version. Reject future versions and any ambiguous
   conversion. Report dropped fields with paths. Write a new file only.
3. Exercise valid and invalid fixtures through the CLI, SDK and MCP. Compare
   frame selection, decoded boundary pixels and audio samples before and
   after conversion on every supported backend. Include templates, masks,
   captions, transitions, nested timing and mixed audio. Document any tolerances.
4. Require a major version for changed defaults, removed fields or changed
   playback semantics. Additive fields need a documented older-reader policy.
   Publish migration notes and retain the prior package set for rollback.
   Promote only after the release matrix and independent reader checks pass.

## Local candidate qualification

The [ninth candidate](../experiments/composition-1/kavio-1.0-rc.9.schema.json)
freezes the 0.1 field set under the provisional version `1.0-rc.9`.
The [first candidate](../experiments/composition-1/kavio-1.0-rc.1.schema.json)
predates track-local volume envelopes. The [second](../experiments/composition-1/kavio-1.0-rc.2.schema.json)
adds envelopes. The [third](../experiments/composition-1/kavio-1.0-rc.3.schema.json)
adds layer blend modes, rectangle gradients, stereo pan and subtitle assets.
The first eight still match their historical schema fingerprints.

The [fourth](../experiments/composition-1/kavio-1.0-rc.4.schema.json) adds document-level `audioMix`. Use `sum` to preserve authored
levels when tracks overlap. Leave headroom for the combined signal.
Omission and explicit `normalized` select the same playback behavior.
The converter reads all nine candidates and 0.1. It refuses to erase
either explicit choice on downgrade to candidates one through three.
A `LOSSY_DOWNGRADE` error lists `/audioMix` alongside every other
unrepresentable field. Retain the source and use a compatible reader.
Tests exercise both directions at the 512-key mix limit and reject 513 keys.

The [fifth](../experiments/composition-1/kavio-1.0-rc.5.schema.json) adds circle layers, text and caption paragraph direction,
and registered font fallback lists. A circle needs positive equal pixel
dimensions and derives its radius. JSON Schema checks positive dimensions
and forbids a separate radius. The runtime compares width with height.
Older candidates reject these fields with their layer paths. A registered
literal family containing a comma retains its original meaning. Quoted
lists and newly parsed fallback stacks require the fifth reader.

The [sixth](../experiments/composition-1/kavio-1.0-rc.6.schema.json) adds `style.gradient` for text and captions. This includes
`exports[].layerOverrides`. Each gradient replaces the whole paint, so
a radial override cannot inherit a linear angle. Overrides retain unrelated
style fields. The runtime validates stops, font registration and direction
inside presets as well as on layers. Use a text or caption layer for a
style override. Downgrades to candidates one through five report each
affected layer and preset path. The earlier guard for font lists and
direction also covers presets.

The [seventh](../experiments/composition-1/kavio-1.0-rc.7.schema.json) adds `mask.source.mode: "luminance"` for image assets.
Luminance multiplies RGB brightness by alpha. Omitting the mode still
uses alpha alone. Downgrading a luminance mask to candidates one through
six raises `LOSSY_DOWNGRADE` at `/layers/{index}/mask/source/mode`.
Switching silently to alpha could reveal an area hidden by opaque black.
The playback test compares black, translucent white, red, green, blue
and transparent white on both sides of the conversion.

The [eighth](../experiments/composition-1/kavio-1.0-rc.8.schema.json) enables `invert: true` on image asset masks. Earlier schemas
allowed the boolean on a mask, but earlier runtimes rejected it on images.
The converter rejects that combination in an earlier source document and
reports the layer's `/mask/invert` on downgrade. For a luminance asset
going to candidates one through six it reports both unsupported paths.
Inverted shapes remain valid. Image inversion complements the coverage
after combining brightness and alpha, before applying mask opacity.

The ninth adds `hold` easing. An outgoing key retains its value until
the next key takes effect. Downgrade to candidates one through eight
reports the affected easing paths, including nested tween timing.
The ten-frame test holds the panel at x = 0 for frames 0 through 3,
steps to x = 16 on frame 4 and moves linearly to x = 96 on frame 9.
The original and restored compositions must agree on every decoded pixel.

The opt-in converter validates both representations and runs the current
runtime validator. It changes only the version. Stable renderers continue
to accept 0.1. Convert a candidate back to 0.1 before rendering.

```sh
node_modules/.bin/tsc -b
node_modules/.bin/tsc -p experiments/composition-1
KAVIO_MIGRATION_E2E=1 node --test --test-concurrency=2 \
  benchmarks/agent-editing/subtitle-interchange.test.mjs experiments/composition-1/*.test.mjs
node experiments/composition-1/migrate.mjs examples/basic-json/composition.json 1.0-rc.9
```

The workspace test uses the MCP SDK's existing Ajv installation. The
[TypeScript contract](../experiments/composition-1/contract.mts) requires
an explicit downgrade before the stable reader can accept a candidate.
The [fingerprints](../experiments/composition-1/rc.9.sha256.json) cover
the runtime validator and source types, all ten schemas, converter, type
declarations, playback fixtures, the fallback font bytes and corpus. Run
`node experiments/composition-1/freeze.mjs` to print the current digests.
Review a mismatch and the playback impact before revising a baseline.
These digests detect drift inside a checkout. They carry no release signature.

### Local playback matrix

The [corpus](../experiments/composition-1/corpus.mjs) contains two valid
schema fixtures and ten example documents. Check the original files with
the CLI, SDK and MCP first. The playback run supplies a generated ten-second
clip for templates and picture-in-picture, a generated PNG for the placeholder
matte, local logo and screenshot paths for the promo and text for quote cards.
Bind those inputs before conversion. Run both the original and the serialized
round trip through the same backend. Compare SHA-256 of every decoded RGBA
frame and the timestamps with zero tolerance.

| Path | Expected coverage per direction |
|---|---|
| Browser overlay | All 20 declared presets, 3,465 frames. Also render a PNG poster and compare against frame 29 of the fixed-frame sequence. |
| Native CPU | Both supported views, the 120-frame transition gallery and 180-frame retained text demo. |
| Metal | The 180-frame text demo. The gallery must explicitly reject the unsupported transition effects on both inputs. |
| FFmpeg direct | Each of the 20 declared presets needs another backend. Check direct eligibility explicitly and exercise a compatible timed video below. |

The separate VP9/Opus case renders on FFmpeg direct, browser overlay,
native CPU and Metal. It maps millisecond presentation timestamps to
24 fps, checks the visible source frame and primary tone on all 24 frames
and measures the second tone in both channels over the middle 25 ms of
each frame. Pan the cue fully right and require left-channel magnitude
below 0.001. The right signal starts
at frame 6 and ramps linearly from full gain at frame 9 to zero at frame 15.
Require absolute gain error below 0.08 relative to frames 6–8, including
silence outside the cue. Compare the entire
decoded video and audio stream hashes within each backend. Expected
cross-backend differences in font rasterization and codecs are outside
this conversion check.

The [mix test](../experiments/composition-1/playback.test.mjs) measures
both channels over the middle 25 ms of every frame at 24 fps. In sum mode,
the 480 Hz bed must stay at left/right amplitudes 0.08 and 0.04 while
the 960 Hz cue plays at 0.025 and 0.05 on frames 6 through 17. Check
raw PCM within 0.000001 and reject a deliberately muted frame 8.
After AAC decoding allow 0.005 absolute error on the active tone at startup
and 0.001 elsewhere. Require identical decoded PCM across each round trip,
including omission versus explicit normalization, and distinct results
between the two modes.

A [separate semantic test](../experiments/composition-1/semantics.test.mjs)
checks both horizontal edges of a moving rectangle on every frame of a
two-segment sequence. Its first segment staggers a tween by two frames.
Brightness precedes contrast even when listed second. The expected gray
value is 114 with four levels of codec tolerance. The reverse order would
produce 82. The original and restored images must still match exactly.

The paint fixture checks a horizontal linear gradient multiplied over
mid-gray and a centered radial gradient using screen blending. At six pixel
centers require less than three levels of RGB error against the formulas,
plus exact original and restored RGB equality within each backend. The
subtitle fixture resolves a relative WebVTT asset with an explicit root.
Its cue must be visible only on frames 1 and 2 of four. Require identical
decoded grayscale frames across conversion.

The layout PNG includes a white circle and a right-to-left label.
Its U+01C4 glyph needs a fallback beyond Inter. Use the repository's
Noto Serif font and check all four dark circle corners, white center and
visible label ink. Compare the full decoded image before and after the
round trip within each backend. See the [direction tests](../packages/render/test/native-direction.test.mjs)
for separate checks of text and caption layout.

Build the native renderer and matching Metal helper before testing on
macOS ARM64. The local matrix passed on 28 December 2026, including the
expected Metal rejection. Other shipping platforms, independent reader
review and the 1.0 release decision remain open. Preserve the prior stable packages and source documents for
rollback.


### Linux portable qualification

Use the [local image and Chromium variables](editor-release.md#verify-the-package-set)
with `node scripts/verify-composition-linux.mjs` after building the workspace.
The runner resolves a trusted local image to its ID, stages the needed
runtime modules and fixtures in a temporary directory, then streams them
to an unprivileged container with no network or host mounts.

On 28 December 2026, Linux ARM64 with Node 24.15.0, Chromium 141.0.7390.37
and FFmpeg 8.1.2 passed 44 checks with zero failures on the second candidate. The image ID was
`sha256:bc526499c6f17854227e39032c94939e823d52d13015fafcc8c77824e6611f17`.
All 20 presets passed the browser comparison, as did the additional poster,
nested timing, effect ordering, timestamp and audio checks. FFmpeg direct
passed the timestamp and audio case. The four CPU cases for the two native
examples, timestamp fixture and nested animation were explicitly skipped.
A [follow-up run](../benchmarks/results/composition-rc2-arm64-2026-12-28.json)
verified the revised mix budget, downgrade diagnostics and independent
subtitle checks. The quick run passed 32 checks and skipped two CPU cases.
Its counts overlap with the preset run. Repeat the full matrix on a single
consolidated commit before promotion. Metal is macOS-only. Existing system tools and a prepared image do not
establish clean-machine installation.

The [third candidate ledger](../benchmarks/results/composition-rc3-arm64-2026-12-28.json)
records 58 full macOS passes and 57 portable Linux passes with five CPU
skips. These runs included the new paint case. After stereo pan and
external subtitles landed, the focused checks passed 37 on macOS and 38
on Linux, with four native Linux cases skipped. The focused run omits
preset renders. Its counts overlap with the full run.

The [fourth candidate ledger](../benchmarks/results/composition-rc4-arm64-2026-12-28.json)
records both the initial AAC startup failures and the full reruns. The
first decoded 480 Hz window measured about 0.0837 on each system against
an authored 0.08. The revised test checks the raw mix independently and
isolates the startup allowance to the active tone on frame zero.
The full reruns passed 80 macOS and 66 Linux checks, including nine
subtitle interchange checks each. All 20 browser presets and the poster
matched on both systems. Linux skipped seven native CPU cases. The
macOS run covered FFmpeg direct, browser overlay, native CPU and Metal.

The [fifth candidate ledger](../benchmarks/results/composition-rc5-arm64-2026-12-28.json)
records 85 macOS passes and 69 Linux passes. Both ARM64 runs matched
the 20 browser presets and the poster. Linux skipped eight native CPU
checks, including the layout fixture. In a preliminary macOS test the
native backends rejected an undeclared system fallback. Supplying the
local Noto Serif asset resolved the error on CPU and Metal. The portable
runner stages the same font bytes for Chromium.

The [sixth candidate ledger](../benchmarks/results/composition-rc6-arm64-2026-12-28.json)
records both complete preset playback runs and the reader reruns separately.
All 20 presets and the additional poster matched on both platforms. Each
initial command failed 12 assertions that expected the CLI error to mention
candidate five. The CLI correctly rejected six. The corrected checks require
the unsupported-version code, version field and current candidate in the
message. The macOS rerun passed 79 checks including editor audits. The Linux
quick rerun passed 50 and skipped seven native checks. Neither rerun repeated
the unchanged long preset corpus.

The [seventh candidate ledger](../benchmarks/results/composition-rc7-arm64-2026-12-28.json)
records 28 December 2026 ARM64 results. The first snapshot caught two
schema mismatches and two render failures from a native build that did
not recognize image masks. After adding candidate seven and selecting
the updated native binary, all 570 integrated checks passed. The separate
macOS preset run passed 26 checks. The Linux portable run passed 75 and
skipped 10 native checks. Both browser runs compared every frame and
timestamp in all 20 declared presets before and after conversion. The
additional six-swatch fixture passed on both browsers and macOS native CPU.
Independent review and the Linux native run remain open.

The [eighth candidate ledger](../benchmarks/results/composition-rc8-arm64-2026-12-28.json)
covers the complete preset corpus on macOS and portable Linux ARM64,
including inverted image masks in the additional six-swatch fixture.
The macOS private snapshot passed 608 checks. Linux passed 76 and skipped
10 native checks. A subsequent macOS snapshot with journal quotas passed
585 checks excluding the long preset corpus. These counts overlap.

The [ninth candidate ledger](../benchmarks/results/composition-rc9-arm64-2026-12-28.json)
records 591 integrated macOS passes and 26 separate preset checks on ARM64.
Portable Linux passed 79 checks and skipped 11 native cases. The outgoing
hold kept the tile at x = 0 for frames 0 through 3, jumped to 16 on frame
4 and reached 96 on frame 9 in both browsers and on macOS CPU and Metal.
All eight prior candidates rejected the incompatible timing. On each OS
the 20 browser presets retained their decoded frames and timestamps after
conversion. The extra poster matched frame 29. Linux native playback and
independent review remain open.

### Linux native CPU qualification

Use a reviewed Linux build of [the native renderer](../native/README.md#build)
that matches the local image's architecture and runtime libraries. Supply the
digest from the approved build record. The example uses shell variables
pointing to the build and its independently recorded digest.

```sh
export KAVIO_TEST_LINUX_IMAGE="$REVIEWED_LINUX_IMAGE_ID"
export KAVIO_TEST_LINUX_NATIVE="$LINUX_BUILD_PATH"
export KAVIO_TEST_LINUX_NATIVE_SHA256="$LINUX_BUILD_SHA256"
node scripts/verify-composition-linux.mjs --quick
node scripts/verify-composition-linux.mjs --qualify
```

In ordinary and quick runs, omitting both native settings produces explicit
portable skips. Supplying either requires both and checks the file type, digest, ELF
header and architecture, and stages the checked bytes in guest scratch.
A missing loader, invalid executable or failed CPU comparison fails the run.
Header checks alone cannot prove provenance or that the build works.

The quick run checks the frozen contract, readers, subtitles, audio and nested timing.
It omits all preset renders. For release evidence, use `--qualify` with the
reviewed local image ID (`sha256:` and 64 lowercase hex characters) and
the browser path from the portable instructions. The command refuses tags
and missing native inputs.

The [second test reporter](../scripts/linux-composition-report.mjs) checks each
test against the [candidate nine matrix](../scripts/composition-rc9-matrix.json).
Node reports the shared helper as the location of each nested render. The
reporter pairs each child with the active parent test and its file. Two CPU
checks under the same parent cannot stand in for two different fixtures.
A missing preset, a duplicate, a changed backend, a TODO or an unexpected
skip invalidates the run. Review changes to the expected names with the
candidate and its frozen fixtures.

| Linux run | Tests | Required passes | Allowed CPU skips |
| --- | ---: | ---: | ---: |
| Portable quick | 66 | 57 | 9 |
| Portable full | 90 | 79 | 11 |
| Native quick | 66 | 66 | 0 |
| Native full | 90 | 90 | 0 |

Only `--qualify` requires the immutable image ID and native build at entry.
Retain its image ID, renderer digest, complete named output and final JSON.
The full native run covers 20 browser presets and a poster, both native
presets, two playback and seven semantic CPU checks. Portable mode allows
only the identified CPU cases to skip for the missing binary. The quick
run excludes the entire preset suite. Neither qualifies a release.

On a provisioned Mac with matching native and Metal helpers, run the same
matrix with Metal enabled. The transition gallery must explicitly reject
unsupported Metal transitions. The other ten Metal cases render normally.
Run from the built workspace with the quick flag unset.

```sh
unset KAVIO_MIGRATION_QUICK
KAVIO_MIGRATION_E2E=1 node --test --test-concurrency=2 \
  --test-reporter=spec --test-reporter-destination=stdout \
  --test-reporter=./scripts/linux-composition-report.mjs \
  --test-reporter-destination=composition-report.json \
  benchmarks/agent-editing/subtitle-interchange.test.mjs experiments/composition-1/*.test.mjs
```

This check does not install a toolchain or fetch an image.
