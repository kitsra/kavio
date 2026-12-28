# Clip audio controls

The local transcript/timeline editor provides **Clip gain** and **Mute clip** for the selected cut. Gain is a reversible, scene-local linear multiplier from `0` to `1`; mute takes precedence without discarding the gain value. Controls are unavailable when the selected source has no audio stream.

Each edit is a single undo/redo history entry and is retained in downloaded revisions and local recovery. **Gain key** adds or updates a local-frame key at the playhead; **Delete gain key** removes the key at that exact frame. Keys are sorted, linear, limited to 64 per clip and 512 per project. They are multipliers for the static clip gain, so setting a static gain of `0.5` and a gain key of `0.5` produces `0.25`. During normal program preview the selected cut uses the current static gain, mute, and interpolated key value. Source-monitor solo continues to own program muting while active, then restores the previous program state.

At export, Kavio compiles static gain into the canonical audio track `volume` and local keys into its `volumeEnvelope`. The incremental renderer uses the shared FFmpeg envelope filter while making each scene's cached PCM, so changing only gain, mute, or a key invalidates and rebuilds that scene rather than reusing stale audio. Existing projects default to gain `1`, unmuted, with no keys.

## Stereo pan

**Pan** is a scene-local, reversible equal-power stereo pan from `-1` (left) through `0` (center) to `1` (right). Center is omitted from revision JSON for backward-compatible defaults. The program monitor uses a Web Audio `StereoPannerNode` with an explicit two-channel input when the browser supports it; source-monitor solo still owns program muting. Export compiles non-centered values to the canonical audio-track `pan` field.

Standalone file previews keep native media playback. Pan decisions are saved for export. Use same-origin HTTP playback to audition pan and view the [stereo meters](editor-meters.md).
