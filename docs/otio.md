# OpenTimelineIO interchange

Exchange one video track of hard cuts and up to 32 independent Kavio audio tracks with a matching integer frame rate. Kavio keeps the input project and media unchanged. Each CLI destination must be a new file.

```sh
kavio otio-export edit.json --urls urls.json --out cut.otio
kavio otio-import cut.otio --catalog recordings.json --out restored.json
```

For export, supply a JSON array of unique public media references in project source order, for example `["media/take.mov"]`. Kavio uses those strings in the timeline. It does not derive them from private source paths. Scene names and the URLs you choose remain visible to recipients.

For import, provide a recording catalog such as the following. Choose source paths relative to the restored project's directory. The converter reads no media and never follows timeline URLs.

```json
{
  "width": 1920,
  "height": 1080,
  "fps": 30,
  "recordings": [
    {"url": "media/take.mov", "source": "take.mov", "duration": 12, "audio": true}
  ]
}
```

The SDK exports `exportOtio(project, urls)` and `importOtio(timeline, catalog)` from `@kitsra/kavio-render/editor`. MCP `convert_otio` accepts either pair as JSON and returns the converted data in memory. MCP input and output are limited to 4 MiB each. Use the CLI for larger projects.

Always read `losses`. The conversion carries cut order, names and recording-local source ranges. Each [independent audio clip](editor-audio-clips.md) gets its own audio track with a recording-local source range. A leading gap sets its program start. Overlapping audio keeps separate tracks.

Import accepts those tagged tracks and rejects untagged foreign audio to prevent accidentally doubling a recording’s embedded sound. Markers, text, captions, transcript decisions, framing and graphics do not round-trip. Import rejects video gaps, transitions, effects, unknown references, unsupported rates and fractional source frames. Verification covers Kavio round trips. Compatibility with a particular external editor still requires an application-level test.

## Review audio before sharing

**Another editor may play muted speech at full volume.** When audio must stay private, share a reviewed rendered file and withhold the source recordings. An edit list cannot redact source media.

| Export warning | What travels with the edit |
| --- | --- |
| `embedded_audio_only` | Picture sound remains in the referenced recording. Import uses the catalog's audio flag. |
| `clip_mix_metadata_only` | Picture gain, pan, mute and frame-local automation live in `Clip.2.metadata.kavio.clipAudio`. |
| `independent_mix_metadata_only` | Independent volume, pan, mute and fades live in the audio track's Kavio metadata. |

The version 1 picture tag records the public URL, source start frame, frame count, frame rate and all four control slots. A null slot means the control was absent. Explicit zero and false survive. Reordering whole clips keeps each mix attached to its clip, even for two uses of the same recording.

Import rejects incomplete control sets and changed source references, trims or rates on tagged clips. The timeline's `metadata.kavio.clipAudioCount` detects a change in the number of tags. If an editor strips all metadata, a plain picture edit can still import without any of its mix decisions. Compare against the original project and listen before approving a relink or external edit.
