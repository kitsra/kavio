# Edit local recordings

The local editor takes one or more recordings and creates a transcript, waveform, editable sequence and standard Kavio composition. All edits refer to the original files. Keep them in place.

Run `node bin/kavio.js edit-review path/to/edit.json --serve` to print a private local URL for [live scopes](scopes.md), audio meters and mixing. Keep the process running and use Ctrl+C to stop it. Only open trusted projects. The server binds to 127.0.0.1 and serves the review plus the declared recordings through random session URLs. It supports browser seeking and rejects replaced recordings. Anyone with local access and the URL can read those recordings. The project still references the original paths when downloaded. Save your changes before leaving because browser recovery storage is scoped to the session port. Use `--out review.html` beside the edit file for portable static review instead. Browser file-origin restrictions may limit pixel access and Web Audio in that mode.

## Review with editing copies

Generate a smaller copy once, then select it when opening the review.

```sh
node bin/kavio.js proxy interview.mp4 --out preview.webm --max-edge 960
node bin/kavio.js edit-review interview-edit/edit.json --serve --proxy 0=preview.webm
```

Source numbers in `--proxy` start at zero. Repeat the flag for other
recordings. Relative proxy paths use the command's working directory.
The response lists `proxySourceIndices`. The program monitor indicates
when it uses a proxy. The media bin, source monitor, audio audition,
meters and scopes read the selected copy. Unmapped recordings use their
originals. The transcript, waveform, saved revision and export remain
bound to the originals. Check final color and audio on an original export.

Before opening the server, Kavio compares source and proxy display aspect,
duration, audio presence, A/V offset and the sorted video packet presentation
timestamps. Each picture must match within 10 ms and counts must agree.
WebM container duration may include up to 50 ms of audio padding. Both files
must have one video stream and at most one audio stream. The check reads
packet metadata without decoding and accepts up to one million video packets
and 16 MiB of timestamp text per file. Use a copy made from the correct
recording. Timing checks cannot establish content identity.

For programmatic changes, see [inspect and revise an edit project](agent-edits.md).

For portrait exports, see [speaker framing and manual corrections](vertical-framing.md).

## First cut

Run these commands from the built workspace with FFmpeg and ffprobe on PATH. The incremental renderer uses FFmpeg directly for eligible video-only scenes. Captions and motion layers require the existing Playwright Chromium installation. For playback, choose footage the browser can decode, such as H.264/AAC MP4.

```sh
node bin/kavio.js edit interview.mp4 --out interview-edit --language en --silence 0.65 --padding 0.12
node bin/kavio.js edit-render interview-edit/edit.json --out first.mp4
```

Open `interview-edit/review.html` in a browser. Click a word to seek and select it. **Remove selected words** splits the affected source intervals. Drag the waveform handles or enter in/out times, split at the playhead, move scenes earlier or later, and use **Undo** to reverse an operation. Use **Redo** to restore an undone operation. `Ctrl`/`Cmd` + `Z` undoes, while `Ctrl`/`Cmd` + `Shift` + `Z` and `Ctrl` + `Y` redo. These shortcuts leave text, number, color, and select fields under normal browser editing control. **Play cut** starts at the beginning of the edited sequence. Preview uses the original video and browser seeks, so check joins and burned-in captions in the MP4.

The editor holds the most recent 100 edits in memory. **Enable local recovery** is an explicit opt-in that stores the current revision plus up to 20 undo states in browser local storage. A later opening offers **Restore local recovery**, which requires another click before it changes the edit. Choose **Clear local recovery** to remove those saved states. Recovery is browser-local and is not a substitute for **Download revision**.

**Join with next** reverses a simple split. It is enabled only when the active scene and the following scene are contiguous portions of the same recording and have matching non-animation scene attributes. It preserves the first scene’s ID and all removed-word ranges. Scenes containing motion layers are deliberately not joinable because joining would change the layer timeline and could remove an animation restart. Use **Undo** or **Redo** to inspect the result before downloading a revision.

**Download revision** saves JSON. Keep it alongside the original edit list so the relative source and scene cache still resolve. Use a fresh output filename for each command.

```sh
node bin/kavio.js edit-review interview-edit/revision.json --out interview-edit/review-v2.html
node bin/kavio.js edit-render interview-edit/revision.json --out second.mp4
node bin/kavio.js captions interview-edit/revision.json --out interview-edit/composition-v2.json
node bin/kavio.js validate interview-edit/composition-v2.json
```

The generated `composition.json` is a snapshot for the standard Kavio renderer. It uses absolute source paths. Changes in that snapshot do not update the edit list. The HTML embeds the transcript and the edit file includes removed portions. Treat both as private working files.

## Motion layers and live preview

Open a freshly generated review page and select a scene. Add **Title**, **Lower third**, **Accent bar** or **Panel**. Each preset creates an editable entrance. The tracks show the visible span and keyframe marks. Higher numbered layers draw on top. Captions stay above the graphics.

1. Scrub the waveform or use its left and right arrow keys to step one output frame. **Start here** moves the animation origin to the playhead. **End here** clips its duration.
2. Select a track. Set X and Y as percentages of the canvas, scale as a multiplier, angle in degrees and opacity from zero to one. Choose the easing for the interval that follows this key. Click **Set keyframe**.
3. Click a frame button to revisit a key. Hide, reorder or remove layers and use **Undo** to restore an edit. **Download revision** saves the changes.

The review page samples the same motion curves and caption groups as export. Browser seeks, fonts and controls can affect playback and appearance. Check the exported MP4 for final timing. Splitting a scene preserves the original motion clock and creates independent copies. A scene can hold up to 32 motion layers. In JSON, each entry in `scene.motion` has source-clock `start` and `end` times in seconds and integer keyframes relative to its start.

For hardware H.264 on a supported Mac, run the following command.

```sh
node bin/kavio.js edit-render interview-edit/revision.json --out hardware.mp4 --encoder videotoolbox
```

Software remains the default. The scene cache separates the two encoders. Hardware encoding still uses the browser for video overlays and captions. See [hardware requirements](hardware-encoding.md) and [native performance measurements](../native/BENCHMARKS.md).

## Multiple recordings

Pass videos in the desired initial order. The first file sets the output canvas. Kavio fits the others inside it, converts them to the project frame rate and fills missing soundtracks with silence during incremental export.

```sh
node bin/kavio.js edit camera-a.mp4 camera-b.mp4 --out interview --language en
node bin/kavio.js edit-render interview/edit.json --out interview.mp4
```

With existing transcripts, repeat `--words` once per input in the same order. Supply an empty JSON array for a recording without words. Alternatively use `--no-speech` for the whole project.

Version 1 edit files remain supported. Version 2 uses a `sources` array with relative paths, durations and cumulative offsets. Waveform and transcript times run continuously in original input order. For example, 3 seconds into a second file that follows a 60-second recording appears at 63 seconds. Each scene keeps its `sourceIndex` and original time range when moved. Trims stop at file boundaries. Use the source buttons for navigation and the scene strip for output order. Each recording is analyzed separately.

## Speech and silence

- Offline speech uses an existing Faster Whisper Python environment and local CTranslate2 model. Set `KAVIO_WHISPER_PYTHON` to an interpreter path and `KAVIO_WHISPER_MODEL` to a model directory, or pass `--python` and `--model`. On macOS the fallback looks for VoiceStudio's existing Python and a locally cached deepdml large-v3-turbo-ct2 snapshot. No downloads or installation occur. Omit `--language` for language detection.
- Before opening a recording, run `node bin/kavio.js doctor --require transcribe --json` with the same environment variables. The [inference check](editor-release.md#diagnose-the-host) uses a generated silent sample. If it fails, check model compatibility or supply a transcript.
- Run `node bin/kavio.js transcribe interview.mp4 --out words.json` to keep reusable timings. Supply `--words words.json` to edit without inference. Add [`--bind-source`](recording-analysis.md#reuse-a-transcript) to catch swapped or replaced media on ingest. The default JSON is an ordered array such as `[{"word":"Hello","start":0.2,"end":0.6}]` in source seconds. Check names and numbers against the recording.
- Use `--no-speech` for waveform-only editing and `--no-captions` to retain the transcript without burning it in. `--remove 3,7` cuts the fourth and eighth source words. Caption text can be corrected in the edit file.
- Silence trimming is opt-in. The editor measures mono peaks every 20 ms, protects timed words, and shortens contiguous windows at or below −40 dBFS. `--silence` sets the minimum pause in seconds. `--padding` retains speech handles (default 0.12 seconds). A fully silent take is preserved. Quiet room sound, music and speech recognition errors warrant manual review.
- Output defaults to 30 fps. Use `--fps` for an integer rate from 1 to 120. Scene starts and durations round to frames.
- Removing the last spoken word keeps any footage before and after it. A cut that removes the entire recording leaves no exportable scene.
- The waveform, automatic transcript and export follow the video timeline, including any silence before a delayed soundtrack. Imported word timestamps should already use that timeline.
- Repeated cuts share one video asset and, when present, one audio asset per source file. Each cut stores its own `offsetFrames` on its video layer and audio track.

## Incremental rendering

`edit-render` compiles each retained scene to a Kavio composition. It caches the encoded picture and 48 kHz stereo PCM in `.kavio-scenes/` next to the edit file. Cache identity covers source bytes, scene-local content, compiled rendering modules and FFmpeg version. Reordering scenes reuses their media. A changed caption or trim invalidates its scene. Split a long take into scenes for finer reuse. Checksums guard against partial or damaged entries. Audio is encoded once at the final join. The renderer verifies video frame count and audio/video lengths before creating the destination.

Uncached scenes share one lazily started Chromium process. Each scene and capture worker uses a fresh browser context. A fully cached job skips Chromium. Use `--refresh` after changing local fonts or Chromium. Standard `kavio render` remains independent.

### Inspect and prune the cache

```sh
node bin/kavio.js edit-cache interview/edit.json
node bin/kavio.js edit-cache interview/edit.json --max-mb 512
node bin/kavio.js edit-cache interview/edit.json --max-mb 512 --apply
```

The first command reports complete entries and their size. The second previews least-recently-used eviction to a 512 MiB limit. Only the last command removes entries. A limit of zero selects all complete entries. Unknown files, symlinks and incomplete entries are excluded. Pruning never changes exported videos or original recordings.

A project-level lock serializes rendering and cache management through the final join. Different edit directories can run concurrently. A waiter times out after two minutes. If a process was killed and left `.kavio-scenes/.writer.lock`, verify the recorded PID and confirm no writer is active before removing the stale lock.

## Verification

Run the following after building the workspace. The opt-in tests use installed Chromium and FFmpeg with libx264 and libvpx-vp9. They create temporary fixtures and need no Whisper model.

```sh
KAVIO_EDITOR_E2E=1 node --test packages/cli/test/editor-*.test.mjs
```

## Implementation audit

This review covered the CLI, speech timing, browser review, composition generation and scene rendering paths. The measurements below cover generated material on one machine.

| Finding | Action |
| --- | --- |
| The schema and render assembler require an audio-typed asset for soundtrack tracks. | The compiler now declares a separate audio asset referencing the same file. The schema guide reflects that constraint. |
| A gap between transcript words can contain audible material. | Use audio peaks for silence decisions and protect timed words. Inspect low-volume passages before publishing. |
| Encoding separate AAC streams introduces priming at joins. | Cache PCM samples, then encode audio once. Check track lengths and exact video frame count on export. |
| A rendered file can survive a failed or partial write. | Stage new renders and verify cache checksums. The media test damages a cached scene and verifies that only that scene is repaired. |
| Browser launch costs repeat across short scenes. | The editor reuses one Chromium process across scenes and closes it in a finally block. |
| A prune operation could otherwise remove files during an active join. | A project lock protects concurrent jobs. Tests run two separate CLI processes writing different outputs from one cold cache. |
| Caption generation used to scan all words for every scene. | Build one interval tree per edit render, retaining overlapping words and supporting out-of-order queries. The speech test compares 250 lookups against a linear scan over 20,000 words. |

## Two-minute benchmark

Run `node scripts/benchmark-editor.mjs tmp/benchmark-new` from the built workspace with a fresh destination. The script generates two 60-second inputs (640×360 at 24 fps with a tone and 480×360 at 30 fps without audio), 360 synthetic timed words and 24 five-second scenes. It times the render function including the final join, excluding fixture generation, speech recognition and post-run comparisons. Results and MP4s stay in the destination.

| Case | Rendered | Reused | Wall time |
| --- | ---: | ---: | ---: |
| Separate browser launches | 24 | 0 | 48.525 s |
| Shared Chromium, forced refresh | 24 | 0 | 40.077 s |
| No change | 0 | 24 | 1.590 s |
| Change one word | 1 | 23 | 3.296 s |

Each export had 2,880 frames at 640×360 and 24 fps with 120 seconds of audio and video. The first three files had identical SHA-256 digests. The changed-caption export had a distinct digest. These are individual runs, not an estimate of performance for other codecs, resolutions or hardware.

### Review filler words

**Select fillers** adds likely English hesitations such as “um”, “uh” and “erm” to the current selection. It skips previously removed words and words that only partially overlap a retained scene. Check the selection, click individual words to adjust it or use **Clear selection**. Only **Remove selected words** changes the cut. Undo restores those source ranges. A repeated source range shares the same transcript decision across its uses.
Both `--remove` and **Remove selected words** cut whole frames on each
recording's clock. A short word can share a frame with its neighbor.
Listen to the join and check independent audio tracks before exporting.
[See how word boundaries round](agent-edits.md#shared-project-history).

## Source marks and trims

Open **Source and sequence edits**. Seek to the first frame of the recording you want and choose **Mark in**. Seek to the first frame you want to exclude and choose **Mark out**. Select a destination scene and choose **Use sequence playhead**. You can also type zero-based frame numbers. **Insert** shifts later scenes, **Overwrite** replaces the same number of frames and **Extract** closes a gap using only sequence start and length. One undo restores the entire edit.

Use the trim menu to adjust one frame, or hold Shift for five. Roll changes the cut to the next scene. Slip changes which part of the recording plays. Slide moves a scene between its neighbors. Ripple changes the selected edge and sequence length. [Operation rules](agent-edits.md) also apply to automation. [Markers](editor-markers.md) stay with the original recording.

The final MP4 join uses FFmpeg's `setts` video bitstream filter to remove a nonzero first presentation timestamp carried over from cached scene containers. It shifts PTS and DTS by the same amount, preserving decode order without re-encoding the picture. The 30 fps overwrite test verifies every frame timestamp and the sound and color on each side of both cuts.

### Preview both sides of a cut

Select the scene before a cut and open **Two-up trim monitor**. The left
picture is the last source frame kept from the selected scene. The right
picture is the first frame kept from the next scene. Each label names the
recording, its local frame and the corresponding program timecode.

Use **Preview −1** or **Preview +1**, hold Shift for five frames, or enter
a signed frame count. Check both pictures before choosing **Apply roll**.
The program length stays fixed. **Cancel preview** discards the adjustment
and **Undo** restores both sides of an applied roll in one step. The monitor
shows source pictures, including editing proxies when configured. It does
not composite titles or play the audio mix. For a read-only inspection from
an agent, use [the roll preview API](agent-edits.md#preview-a-roll-edit).

## Soundtrack cache

For sequences of at least 15 seconds, Kavio encodes the joined 48 kHz PCM once and stores the AAC soundtrack in the project scene cache. A visual change can reuse it when the ordered PCM checksums, join durations, encoder settings and FFmpeg version still match. Each hit verifies the encoded file's checksum. A changed cut or damaged file triggers a fresh encode. Short sequences continue to encode audio during the final join. `--refresh` bypasses reuse. The cache report and pruning budget include these soundtrack files.

The render summary includes `soundtrackReused` when the cache is used. It is independent of the rendered and reused scene lists.

## Scene backend selection

The default `--scene-renderer auto` selects FFmpeg-direct independently for
each eligible video-only scene. A caption, motion layer or unsupported feature
uses browser-overlay. Native rendering is never selected by this editor option.
The JSON backends counts include cache hits. Changing the resolved backend
invalidates only affected scenes. Use `--scene-renderer browser-overlay` to
compare against the previous behavior. The final SDK argument accepts the
same choice. The MCP render_edit result also includes backend counts.

For cuts without overlays, `kavio doctor --require render-video --json` checks
the video workflow without making Chromium a prerequisite. Use the full
render workflow for captions and motion. The offline review page snaps scene
selection and cut playback to the same recording-local in point as export.
Waveform scrubbing and marker navigation still use the original timestamps.
See the [runtime profile](../benchmarks/agent-editing/runtime.md) for measured
workloads and reproducible checks.

## Loudness and joins

To master an export without changing the saved timeline, use optional
soundtrack settings. For example, to aim for −16 LUFS and soften the last
and first five milliseconds around each internal scene boundary, run

```sh
kavio edit-render interview-edit/edit.json --out mastered.mp4 --target-lufs -16 --join-fade-ms 5 --json
kavio loudness mastered.mp4 --json
```

Omit both flags to preserve the normal soundtrack path. The CLI accepts
−30 to −12 LUFS and integer fades from 0 to 50 ms. The same options are
targetLufs and joinFadeMs on MCP render_edit and in the final options
argument of the SDK renderEdit function.

The renderer assembles stereo 48 kHz PCM and applies short linear ramps
around each join. It leaves the opening and closing edges alone and caps a
ramp at half the shorter adjacent scene. This can reduce clicks but also
soften consonants. Listen at each join. No samples overlap or move in time.
A private staging WAV requires about 11 MiB per minute. The completed AAC
cache key includes the settings, source audio digests and scene lengths.
Changing only the loudness target can reuse the picture renders.

With a target, the renderer measures integrated loudness and true peak,
then applies one constant gain. It limits boosts to 18 dB and reserves
2 dB of true-peak headroom before AAC encoding. It does not compress voice
dynamics or increase unmeasurable audio. The final mix report contains
decoded integratedLufs, truePeakDbtp, silent, targetMet and reviewRequired.
A target counts as met within 1 LU. A miss, unmeasurable target or peak above
−1 dBTP calls for review. Delivery specifications vary, so choose the target
for the intended destination. Check the actual encoded MP4, since the offline
review page plays the original audio.
