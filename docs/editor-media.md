# Project media bin

The local review editor’s **Project media** bin shows only recordings already
declared in the project JSON. Selecting a bin item previews that recording and
sets it as the source-range target; it does not modify the edit, copy media, or
add a browser-selected file path to the project.

Set the source **in** and **length** in the existing source/sequence editor,
then use one of the explicit edits:

- Drag a bin item onto the waveform to insert that range at the dropped output
  frame.
- **Insert selected range** inserts at the selected sequence frame.
- **Append selected range** appends after the current output.
- `Alt+I` and `Alt+A` provide the corresponding keyboard actions outside text
  and number fields.

Each action uses the same guarded `insert_source` path as the source editor:
whole-frame bounds, source duration, removed-speech protections, animated-scene
boundaries, undo/redo, recovery, and downloaded revision JSON all remain
authoritative. The original `sources` array and its local path mapping are
preserved for export. Browser file drops are deliberately not imported because
a browser `File` object cannot safely become a stable local path in portable
revision JSON.

Cards sample a small thumbnail only when a local recording enters view, is
focused, or is hovered. Sampling uses one muted local decoder and a bounded
24-canvas cache. The long and short edges fit within 160 × 90 pixels while preserving aspect ratio. The sampler skips remote URLs and advances after errors or a five-second timeout. Thumbnails do
not alter source ranges, program playback, or export media.
