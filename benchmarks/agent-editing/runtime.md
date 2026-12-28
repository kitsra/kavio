# Recording runtime profile

Run the built checkout on a quiet POSIX host with Node, ps, FFmpeg (libx264,
libvpx-vp9 and AAC), ffprobe and the renderer's Chromium installation.

```sh
node benchmarks/agent-editing/runtime.mjs
node benchmarks/agent-editing/runtime.mjs --browser-overlay
node benchmarks/agent-editing/compare-runtime.mjs
```

The comparison launches three trials per mode in alternating pair order.
Each trial generates fresh media in a private temporary directory and deletes
it on exit. Allow 1 GiB of temporary disk space. The cold run has an empty
Kavio scene cache. OS file caches remain available. No transcription, network
access or native renderer is needed. A failing assertion stops the comparison.

## Workload and checks

- The long source contains 1,798 seconds of repeated black H.264 footage and
  two seconds of frame-coded luma at the end. This stresses seek and hashing
  of a 404 MB input cheaply. It does not simulate decoding 30 minutes of action.
- The second source uses VP9 and a PCM test tone. The third is the picture
  stream of the repository's 30 fps landscape motion showcase. All are 1080p.
- Three one-second excerpts at 25 fps exercise a deep seek, codec changes,
  rate conversion and an audio transition. An unchanged export must reuse
  all three scenes and have the same file hash. A revision trims five frames
  from the middle scene. Only that scene may be regenerated.
- Independent decodes of the unlooped tail, VP9 source and showcase provide
  32 × 18 luma references. Each decoded output frame must have a mean absolute
  error below 2.5 levels. The tone must start and stop within 10 ms of the
  expected boundaries. Frame counts and stream durations are verified separately.
- Wall time includes Node startup and the complete named CLI command. Fixture
  generation, verification and human review are excluded. Peak KiB is the
  highest sampled sum of resident memory for the CLI and its descendants.
  Sampling every 100 ms can miss shorter peaks and count shared pages more
  than once. Null means no sample. This is a relative diagnostic.

## Local result

[Six trials on Apple M1 Max](../results/agent-runtime-m1-max-2026-12-27.json)
with Node 25.2.1 and FFmpeg 8.1.1 produced these medians.

| Operation | Forced browser | Automatic | Browser peak MiB | Automatic peak MiB |
|---|---:|---:|---:|---:|
| Cold export | 1,969 ms | 1,383 ms | 900 | 568 |
| Repeat export | 584 ms | 567 ms | 168 | 168 |
| Revised export | 1,241 ms | 890 ms | 701 | 370 |

Including the edit application, the median follow-up took 1,320 ms with the
browser forced and 968 ms with automatic selection. This fixture has no
overlays. Captions and motion still use Chromium. These timings apply to
the three-second workload only.

## Permissioned pilot profile

Pass an authorized local 1920 × 1080 MP4, MOV, Matroska or WebM recording
of at least two seconds as the final argument to either script. Use an
absolute path. Keep the path private, including process listings and shell
history. The runner compares the source digest before and after the trial.
Its standard JSON contains hardware, codec, file size, duration, quality and
timing metadata. It omits file paths and media hashes.

The runner samples one second at the beginning, midpoint and end. The
middle scene loses its first five frames in the revision. The
[independent reference decoder](runtime-reference.mjs) seeks before each
excerpt and uses integer presentation timestamps to select the latest
picture active at each output tick. It compares all 75 cold, 75 repeated
and 70 revised frames at 32 × 18 luma resolution. Each frame must have
mean absolute error below 2.5 levels. A missing preceding picture fails
verification. Extremely sparse video or an unusual stream origin may
require a separately reviewed reference.

For each cut it decodes stereo at 48 kHz, compares both channels against
the source windows and allows up to one trailing AAC packet. It measures
the RMS error of 20 ms window levels and the error of the waveform itself.
Thresholds per channel are 15% relative envelope error and 35% relative
waveform error, with respective noise floors of 16 and 32 signed 16-bit
levels. These diagnostic thresholds can flag resampling or codec differences.
They cannot establish intelligibility or editorial acceptance. Assess
framing, names, word boundaries and joins by watching and listening.

## Retain and review individual attempts

By default the working directory is removed. To opt in to retaining media,
use a dedicated private cohort directory on authorized storage. Choose a
new child directory for every attempt, including retries. The six-run
comparison does not retain media.

```sh
mkdir -m 700 "$COHORT"
node benchmarks/agent-editing/runtime.mjs --review-dir "$COHORT/try-1" "$RECORDING"
node benchmarks/agent-editing/runtime.mjs --browser-overlay --review-dir "$COHORT/try-2" "$RECORDING"
```

A verified attempt retains `cold.mp4` and `revision.mp4`. The private
`attempt.json` records their hashes, source digest, source start times,
sample checks, CLI time and sampled peak memory. A failed trial records its
stage and includes the failed CLI command's elapsed time. It keeps no
exports. An interruption may leave an incomplete directory. Reconcile such
attempts before reporting results. The scorer refuses incomplete records.

Review each pair against the authorized original. In each `review.json`,
leave the ID unchanged. Replace `pending` with `accepted` if a human
accepts the revised cut or `rejected` otherwise. Leave `failed` unchanged.
Supply the same three-letter currency throughout the cohort. Enter actual
integer millionths of that currency in every charge field. For example,
a machine rate of 1.50 per hour is 1500000 in `machineMicrosPerHour`.
Use measured storage, provider, transfer and review labor totals for each
attempt. Use zero only when a charge is known to be zero.

```sh
node benchmarks/agent-editing/runtime-review.mjs "$COHORT"
```

The [scorer](runtime-review.mjs) checks the retained MP4s and counts
all attempts. Operating cost includes each trial's summed CLI time at
its machine rate plus storage, provider and transfer charges. It excludes
fixture creation, reference decoding, idle time and human labor. Labor
is shown separately. The per-accepted rate uses the unrounded operating
total and is null when no revisions were accepted. Keep the cohort intact.
These local records assume trusted operators. They do not prove that
every trial was submitted or replace billing records. Delete retained
files according to the agreed retention policy.

## Reproduce the long synthetic check

```sh
node benchmarks/agent-editing/runtime-fixture.mjs tmp/pilot-source
node benchmarks/agent-editing/compare-runtime.mjs "$PWD/tmp/pilot-source/pilot.mp4"
KAVIO_EDITOR_E2E=1 node --test benchmarks/agent-editing/runtime-review.test.mjs
```

The [fixture](runtime-fixture.mjs) uses repeating two-second ramps with
different luma ranges and gated stereo tones across the three ten-minute
sections. It exercises deep seeks, source checks and cache reuse. It
does not measure editorial success or costs on real interviews.

The [28 December measurements](../results/pilot-profile-arm64-2026-12-28.json)
cover 18 exports on an Apple M1 Max and three more in a Linux ARM64 guest.
Every reduced luma frame matched the reference on the ramp fixture.
On the Mac, median apply and export took 705 ms with automatic selection
and 996 ms with browser rendering. Revised export peak RSS medians were
348 MiB and 680 MiB respectively. These are short cuts of a compressible
input, measured during local development. The mixed-codec workload above
uses different sources and should be compared separately.
