# Independent audio clips

The local editor can place up to 32 independent audio clips from an existing marked source range onto the output timeline. A clip stores recording-local `offsetFrames`, output-local `startFrame`, and `durationFrames`, so it can span picture cuts and overlap other audio clips without changing source media.

Use **Add marked audio** to place the current source marks at the program playhead. Drag a clip to reposition it, drag either edge to trim, and use the selected-clip controls for gain, mute, or deletion. Every change is one undoable editor action and is retained in recovery and downloaded revision JSON.

**Duplicate at playhead** and **Paste at playhead** preserve source range, gain, mute, pan, and fades while assigning a fresh clip ID. Copying is local to the editor session. Paste refuses a placement that exceeds the program timeline and explains why. With focus on an audio clip lane, `Delete` or `Backspace` removes the selected clip; typing fields retain their native keys.

Preview uses native local audio elements synchronized to output frames, retaining file-origin playback. Source-monitor solo pauses independent clip preview. **Solo audio clip** is an editor-only audition: it mutes program and other independent clips without changing JSON, export, or the clip's saved mute setting; it closes when the selected clip is deleted, selection changes, or the program/source-monitor changes. The editor refuses out-of-source/out-of-program additions and visibly reports clips made invalid by a later picture trim rather than silently clamping or deleting them. Final validation, mixing, fades, and pan compilation are handled by the shared render model.

When served locally over HTTP(S), a clip with pan or fade controls uses a Web Audio gain and equal-power stereo-panner chain for frame-synchronized preview. Fade values are local frames. File-origin pages deliberately retain native playback because browsers may silence media routed through Web Audio; the editor keeps the values for export and reports that preview limitation.

## Programmatic editing

Read the current revision with `edit-inspect` or MCP `inspect_edit`. Supply
the revision as `baseRevision` with an operations array containing this entry.

```json
{
  "op": "set_audio_clips",
  "clips": [
    {
      "id": "bed",
      "sourceIndex": 0,
      "offsetFrames": 30,
      "startFrame": 15,
      "durationFrames": 60,
      "volume": 0.4,
      "pan": -0.25,
      "fadeInFrames": 6,
      "fadeOutFrames": 12
    }
  ]
}
```

This replaces the entire clip list. Use `[]` to clear it. The selected
recording must have audio. Each fade must fit its clip. Clips keep their
program positions across picture edits. Move or trim them in the same edit
request if the resulting picture sequence would be too short.

The final [additive mix](schema.md#audio-mix-gain) includes the cut
soundtrack once, then adds independent clips. Join smoothing affects only
the cut soundtrack. Optional loudness processing runs after summing. The
soundtrack cache tracks ordered PCM checksums, recording contents, mix
settings, frame rate and clip parameters. Changes to independent clips
reuse unaffected pictures and scene PCM.
